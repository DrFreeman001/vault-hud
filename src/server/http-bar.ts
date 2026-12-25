import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import type { PreferencesStore } from '../state/preferences.js';
import type { SessionWatcher } from '../telemetry/watcher.js';
import type { HudPreferences, SessionInfo, TelemetrySnapshot } from '../types.js';

export interface BarServerOptions {
  preferredPort?: number; // default 47821
  watcher: SessionWatcher;
  prefs: PreferencesStore;
  barHtml: string;
  panelHtml: string;
  dataDir: string;
  onLaunchBar?: () => Promise<{ ok: boolean; message: string }>;
  idleShutdownMs?: number;
  disconnectGraceMs?: number;
  onIdleTimeout?: () => void;
}

export interface BarServerHandle {
  port: number;
  url: string;
  barUrl: string;
  paneUrl: string;
  close: () => Promise<void>;
}

interface SnapshotPayload {
  snapshot: TelemetrySnapshot;
  preferences: HudPreferences;
  sessions: SessionInfo[];
}

const DEFAULT_PORT = 47821;
const MAX_BODY_BYTES = 16 * 1024;
const SSE_PING_INTERVAL_MS = 15_000;
const DEFAULT_DISCONNECT_GRACE_MS = 15_000;

export function isAllowedHostHeader(
  hostHeader: string | undefined,
  boundPort: number,
): boolean {
  if (!hostHeader) return false;
  const normalized = hostHeader.trim().toLowerCase();
  return (
    normalized === `127.0.0.1:${boundPort}` ||
    normalized === `localhost:${boundPort}` ||
    normalized === `[::1]:${boundPort}`
  );
}

export function isAllowedOriginAndFetchSite(
  req: http.IncomingMessage,
  boundPort: number,
): { ok: boolean; reason?: string } {
  const sfs = req.headers['sec-fetch-site'];
  if (typeof sfs === 'string' && sfs.trim().toLowerCase() === 'cross-site') {
    return { ok: false, reason: 'Cross-site request blocked' };
  }

  const origin = req.headers.origin;
  if (typeof origin === 'string' && origin.trim().length > 0) {
    const normalizedOrigin = origin.trim().toLowerCase().replace(/\/+$/, '');
    const allowedOrigins = [
      `http://127.0.0.1:${boundPort}`,
      `http://localhost:${boundPort}`,
      `http://[::1]:${boundPort}`,
    ];
    if (!allowedOrigins.includes(normalizedOrigin)) {
      return { ok: false, reason: 'Forbidden origin' };
    }
  }

  return { ok: true };
}

function sendJson(res: http.ServerResponse, status: number, data: unknown): void {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

function sendHtml(res: http.ServerResponse, status: number, html: string): void {
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
  });
  res.end(html);
}

async function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    req.on('data', (chunk: Buffer | string) => {
      if (settled) return;
      const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
      totalBytes += buf.length;
      if (totalBytes > MAX_BODY_BYTES) {
        req.destroy();
        fail(Object.assign(new Error('Payload too large'), { statusCode: 413 }));
        return;
      }
      chunks.push(buf);
    });

    req.on('end', () => {
      if (settled) return;
      settled = true;
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (raw.length === 0) {
        resolve({});
        return;
      }
      try {
        const parsed: unknown = JSON.parse(raw);
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
          reject(Object.assign(new Error('JSON body must be an object'), { statusCode: 400 }));
          return;
        }
        resolve(parsed as Record<string, unknown>);
      } catch {
        reject(Object.assign(new Error('Invalid JSON'), { statusCode: 400 }));
      }
    });

    req.on('error', (err) => {
      fail(err);
    });
  });
}

function listenOnPort(server: http.Server, port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const onError = (err: NodeJS.ErrnoException) => {
      server.off('listening', onListening);
      reject(err);
    };
    const onListening = () => {
      server.off('error', onError);
      const addr = server.address() as AddressInfo | null;
      if (!addr) {
        reject(new Error('Server address unavailable after listen'));
        return;
      }
      resolve(addr.port);
    };

    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, '127.0.0.1');
  });
}

export async function startBarHttpServer(opts: BarServerOptions): Promise<BarServerHandle> {
  const sseClients = new Set<http.ServerResponse>();

  const buildPayload = (): SnapshotPayload => {
    const preferences = opts.prefs.get();
    const snapshot = opts.watcher.getSnapshot(preferences.selectedSessionId);
    const sessions = opts.watcher.listSessions();
    return { snapshot, preferences, sessions };
  };

  const broadcastSnapshot = () => {
    if (sseClients.size === 0) {
      return;
    }
    const frame = `event: snapshot\ndata: ${JSON.stringify(buildPayload())}\n\n`;
    for (const client of sseClients) {
      if (!client.writableEnded) {
        client.write(frame);
      }
    }
  };

  const unsubWatcher = opts.watcher.onUpdate(() => {
    opts.prefs.reloadIfChanged?.();
    broadcastSnapshot();
  });
  const unsubPrefs = opts.prefs.onChange(() => {
    broadcastSnapshot();
  });

  const pingTimer = setInterval(() => {
    opts.prefs.reloadIfChanged?.();
    for (const client of sseClients) {
      if (!client.writableEnded) {
        client.write(': ping\n\n');
      }
    }
  }, SSE_PING_INTERVAL_MS);
  pingTimer.unref?.();

  let boundPort = 0;
  let lastActivityMs = Date.now();
  let hadSseClient = false;
  let lastSseDisconnectMs: number | null = null;
  let idleFired = false;

  const idleShutdownMs =
    typeof opts.idleShutdownMs === 'number' && opts.idleShutdownMs > 0
      ? opts.idleShutdownMs
      : 0;
  const disconnectGraceMs =
    typeof opts.disconnectGraceMs === 'number' && opts.disconnectGraceMs >= 0
      ? opts.disconnectGraceMs
      : DEFAULT_DISCONNECT_GRACE_MS;

  let idleTimer: ReturnType<typeof setInterval> | null = null;
  if (idleShutdownMs > 0) {
    const checkIntervalMs = Math.min(1000, Math.max(40, Math.floor(idleShutdownMs / 4)));
    idleTimer = setInterval(() => {
      if (idleFired || sseClients.size > 0) return;
      const now = Date.now();
      const shouldStop =
        (hadSseClient &&
          lastSseDisconnectMs !== null &&
          now - lastSseDisconnectMs >= disconnectGraceMs) ||
        (!hadSseClient && now - lastActivityMs >= idleShutdownMs);
      if (shouldStop) {
        idleFired = true;
        opts.onIdleTimeout?.();
      }
    }, checkIntervalMs);
    idleTimer.unref?.();
  }

  const server = http.createServer(async (req, res) => {
    if (!isAllowedHostHeader(req.headers.host, boundPort)) {
      sendJson(res, 403, { error: 'Forbidden host' });
      return;
    }

    lastActivityMs = Date.now();
    const method = (req.method ?? 'GET').toUpperCase();
    const reqUrl = new URL(req.url ?? '/', `http://127.0.0.1:${boundPort}`);
    const pathname = reqUrl.pathname;

    if (pathname.startsWith('/api/')) {
      const originCheck = isAllowedOriginAndFetchSite(req, boundPort);
      if (!originCheck.ok) {
        sendJson(res, 403, { error: originCheck.reason ?? 'Forbidden' });
        return;
      }

      if (method === 'POST') {
        const contentType = (req.headers['content-type'] ?? '').toLowerCase().trim();
        if (!contentType.startsWith('application/json')) {
          sendJson(res, 415, { error: 'Content-Type must be application/json' });
          return;
        }
      }
    }

    if (method === 'GET' && (pathname === '/' || pathname === '/bar')) {
      sendHtml(res, 200, opts.barHtml);
      return;
    }

    if (method === 'GET' && pathname === '/pane') {
      sendHtml(res, 200, opts.panelHtml);
      return;
    }

    if (method === 'GET' && pathname === '/health') {
      sendJson(res, 200, { ok: true, port: boundPort });
      return;
    }

    if (method === 'GET' && pathname === '/api/snapshot') {
      sendJson(res, 200, buildPayload());
      return;
    }

    if (method === 'POST' && pathname === '/api/preferences') {
      try {
        const patch = await readJsonBody(req);
        opts.prefs.update(patch as Partial<HudPreferences>);
        sendJson(res, 200, buildPayload());
      } catch (err) {
        const status =
          typeof err === 'object' &&
          err !== null &&
          'statusCode' in err &&
          typeof (err as { statusCode: unknown }).statusCode === 'number'
            ? (err as { statusCode: number }).statusCode
            : 400;
        const message = err instanceof Error ? err.message : 'Invalid request';
        sendJson(res, status, { error: message });
      }
      return;
    }

    if (method === 'POST' && pathname === '/api/launch-bar') {
      if (!opts.onLaunchBar) {
        sendJson(res, 200, { ok: false, message: 'Bar launcher not configured' });
        return;
      }
      try {
        const result = await opts.onLaunchBar();
        sendJson(res, 200, result);
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Failed to launch bar';
        sendJson(res, 500, { ok: false, message });
      }
      return;
    }

    if (method === 'GET' && pathname === '/api/events') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
        'X-Content-Type-Options': 'nosniff',
      });
      res.flushHeaders?.();
      sseClients.add(res);
      hadSseClient = true;
      lastSseDisconnectMs = null;

      const cleanup = () => {
        if (sseClients.delete(res) && sseClients.size === 0) {
          lastSseDisconnectMs = Date.now();
        }
      };
      req.on('close', cleanup);
      res.on('close', cleanup);

      res.write(`event: snapshot\ndata: ${JSON.stringify(buildPayload())}\n\n`);
      return;
    }

    sendJson(res, 404, { error: 'Not found' });
  });

  const preferredPort = opts.preferredPort ?? DEFAULT_PORT;
  try {
    boundPort = await listenOnPort(server, preferredPort);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    if (code === 'EADDRINUSE' && preferredPort !== 0) {
      boundPort = await listenOnPort(server, 0);
    } else {
      clearInterval(pingTimer);
      if (idleTimer !== null) clearInterval(idleTimer);
      unsubWatcher();
      unsubPrefs();
      throw err;
    }
  }

  const url = `http://127.0.0.1:${boundPort}`;
  const barUrl = `${url}/bar`;
  const paneUrl = `${url}/pane`;
  const runtimeFile = path.join(opts.dataDir, 'runtime.json');

  fs.mkdirSync(opts.dataDir, { recursive: true });
  fs.writeFileSync(
    runtimeFile,
    JSON.stringify(
      {
        port: boundPort,
        url,
        barUrl,
        paneUrl,
        pid: process.pid,
        updatedAt: new Date().toISOString(),
      },
      null,
      2,
    ),
    'utf8',
  );

  let closePromise: Promise<void> | null = null;
  const close = (): Promise<void> => {
    if (closePromise !== null) {
      return closePromise;
    }
    closePromise = new Promise<void>((resolve) => {
      clearInterval(pingTimer);
      if (idleTimer !== null) {
        clearInterval(idleTimer);
        idleTimer = null;
      }
      unsubWatcher();
      unsubPrefs();

      for (const client of sseClients) {
        if (!client.writableEnded) {
          client.end();
        }
      }
      sseClients.clear();

      try {
        if (fs.existsSync(runtimeFile)) {
          const parsed = JSON.parse(fs.readFileSync(runtimeFile, 'utf8')) as { pid?: unknown };
          if (parsed && parsed.pid === process.pid) {
            fs.rmSync(runtimeFile, { force: true });
          }
        }
      } catch {
        // Ignore runtime.json cleanup errors on teardown
      }

      server.close(() => {
        resolve();
      });
      server.closeAllConnections?.();
    });
    return closePromise;
  };

  return {
    port: boundPort,
    url,
    barUrl,
    paneUrl,
    close,
  };
}
