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

function sendJson(res: http.ServerResponse, status: number, data: unknown): void {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function sendHtml(res: http.ServerResponse, status: number, html: string): void {
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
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

  const unsubWatcher = opts.watcher.onUpdate(broadcastSnapshot);
  const unsubPrefs = opts.prefs.onChange(() => {
    broadcastSnapshot();
  });

  const pingTimer = setInterval(() => {
    for (const client of sseClients) {
      if (!client.writableEnded) {
        client.write(': ping\n\n');
      }
    }
  }, SSE_PING_INTERVAL_MS);
  pingTimer.unref?.();

  let boundPort = 0;

  const server = http.createServer(async (req, res) => {
    const method = (req.method ?? 'GET').toUpperCase();
    const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
    const pathname = reqUrl.pathname;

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
      });
      res.flushHeaders?.();
      sseClients.add(res);

      const cleanup = () => {
        sseClients.delete(res);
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
      unsubWatcher();
      unsubPrefs();
      throw err;
    }
  }

  const url = `http://127.0.0.1:${boundPort}`;
  const barUrl = `${url}/bar`;
  const paneUrl = `${url}/pane`;

  fs.mkdirSync(opts.dataDir, { recursive: true });
  fs.writeFileSync(
    path.join(opts.dataDir, 'runtime.json'),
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
      unsubWatcher();
      unsubPrefs();

      for (const client of sseClients) {
        if (!client.writableEnded) {
          client.end();
        }
      }
      sseClients.clear();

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
