import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { startBarHttpServer, type BarServerHandle } from '../src/server/http-bar.js';
import { PreferencesStore } from '../src/state/preferences.js';
import { SessionWatcher } from '../src/telemetry/watcher.js';

function createTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeMockTranscript(brainDir: string, sessionId: string): void {
  const logsDir = path.join(brainDir, sessionId, '.system_generated', 'logs');
  fs.mkdirSync(logsDir, { recursive: true });
  const lines = [
    JSON.stringify({
      type: 'USER_INPUT',
      created_at: '2026-12-24T10:00:00.000Z',
    }),
    JSON.stringify({
      type: 'PLANNER_RESPONSE',
      created_at: '2026-12-24T10:00:04.000Z',
      model: 'claude-sonnet-4-6',
      input_tokens: 1200,
      cache_read_tokens: 800,
      output_tokens: 200,
      tool_calls: [{ name: 'read_file' }],
    }),
  ];
  fs.writeFileSync(path.join(logsDir, 'transcript.jsonl'), `${lines.join('\n')}\n`, 'utf8');
}

describe('http-bar server', () => {
  const tempDirs: string[] = [];
  const servers: BarServerHandle[] = [];

  afterEach(async () => {
    while (servers.length > 0) {
      const handle = servers.pop();
      if (handle) {
        await handle.close();
      }
    }
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  it('serves bar/pane HTML, snapshot JSON, preferences updates, and writes runtime.json', async () => {
    const dataDir = createTempDir('vault-hud-data-');
    const brainDir = createTempDir('vault-hud-brain-');
    tempDirs.push(dataDir, brainDir);

    writeMockTranscript(brainDir, 'session-alpha');

    const watcher = new SessionWatcher(brainDir, 60_000);
    const prefs = new PreferencesStore(dataDir);
    const barHtml = '<!doctype html><html><body>BAR-HUD</body></html>';
    const panelHtml = '<!doctype html><html><body>PANE-HUD</body></html>';

    const handle = await startBarHttpServer({
      preferredPort: 0,
      watcher,
      prefs,
      barHtml,
      panelHtml,
      dataDir,
      onLaunchBar: async () => ({ ok: true, message: 'launched' }),
    });
    servers.push(handle);

    const barRes = await fetch(handle.barUrl);
    expect(barRes.status).toBe(200);
    expect(await barRes.text()).toBe(barHtml);

    const paneRes = await fetch(handle.paneUrl);
    expect(paneRes.status).toBe(200);
    expect(await paneRes.text()).toBe(panelHtml);

    const snapRes = await fetch(`${handle.url}/api/snapshot`);
    expect(snapRes.status).toBe(200);
    const snapBody = (await snapRes.json()) as {
      snapshot: { sessionId: string; turnCount: number };
      preferences: { theme: string; lang: string };
      sessions: Array<{ id: string }>;
    };
    expect(snapBody.snapshot.sessionId).toBe('session-alpha');
    expect(snapBody.snapshot.turnCount).toBe(1);
    expect(snapBody.preferences.theme).toBe('green');
    expect(snapBody.preferences.lang).toBe('fr');
    expect(snapBody.sessions.map((s) => s.id)).toEqual(['session-alpha']);

    const prefRes = await fetch(`${handle.url}/api/preferences`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ theme: 'amber', lang: 'en' }),
    });
    expect(prefRes.status).toBe(200);
    const prefBody = (await prefRes.json()) as {
      preferences: { theme: string; lang: string };
    };
    expect(prefBody.preferences.theme).toBe('amber');
    expect(prefBody.preferences.lang).toBe('en');

    const persistedStore = new PreferencesStore(dataDir);
    expect(persistedStore.get().theme).toBe('amber');
    expect(persistedStore.get().lang).toBe('en');

    const launchRes = await fetch(`${handle.url}/api/launch-bar`, { method: 'POST' });
    expect(launchRes.status).toBe(200);
    expect(await launchRes.json()).toEqual({ ok: true, message: 'launched' });

    const runtimeRaw = fs.readFileSync(path.join(dataDir, 'runtime.json'), 'utf8');
    const runtime = JSON.parse(runtimeRaw) as {
      port: number;
      url: string;
      barUrl: string;
      paneUrl: string;
      pid: number;
      updatedAt: string;
    };
    expect(runtime.port).toBe(handle.port);
    expect(runtime.url).toBe(handle.url);
    expect(runtime.barUrl).toBe(handle.barUrl);
    expect(runtime.paneUrl).toBe(handle.paneUrl);
    expect(runtime.pid).toBe(process.pid);
    expect(typeof runtime.updatedAt).toBe('string');
  });

  it('falls back to an ephemeral port when preferredPort is already in use', async () => {
    const dataDir1 = createTempDir('vault-hud-data1-');
    const dataDir2 = createTempDir('vault-hud-data2-');
    const brainDir = createTempDir('vault-hud-brain-');
    tempDirs.push(dataDir1, dataDir2, brainDir);

    const watcher = new SessionWatcher(brainDir, 60_000);
    const prefs1 = new PreferencesStore(dataDir1);
    const prefs2 = new PreferencesStore(dataDir2);

    const server1 = await startBarHttpServer({
      preferredPort: 0,
      watcher,
      prefs: prefs1,
      barHtml: 'bar1',
      panelHtml: 'pane1',
      dataDir: dataDir1,
    });
    servers.push(server1);

    const server2 = await startBarHttpServer({
      preferredPort: server1.port,
      watcher,
      prefs: prefs2,
      barHtml: 'bar2',
      panelHtml: 'pane2',
      dataDir: dataDir2,
    });
    servers.push(server2);

    expect(server2.port).toBeGreaterThan(0);
    expect(server2.port).not.toBe(server1.port);

    const health2 = await fetch(`${server2.url}/health`);
    expect(health2.status).toBe(200);
    expect(await health2.json()).toEqual({ ok: true, port: server2.port });
  });

  it('streams initial snapshot and preference updates over SSE /api/events', async () => {
    const dataDir = createTempDir('vault-hud-sse-data-');
    const brainDir = createTempDir('vault-hud-sse-brain-');
    tempDirs.push(dataDir, brainDir);

    const watcher = new SessionWatcher(brainDir, 60_000);
    const prefs = new PreferencesStore(dataDir);

    const handle = await startBarHttpServer({
      preferredPort: 0,
      watcher,
      prefs,
      barHtml: 'bar',
      panelHtml: 'pane',
      dataDir,
    });
    servers.push(handle);

    const controller = new AbortController();
    const sseRes = await fetch(`${handle.url}/api/events`, { signal: controller.signal });
    expect(sseRes.status).toBe(200);
    expect(sseRes.headers.get('content-type')).toContain('text/event-stream');

    const reader = sseRes.body!.getReader();
    const decoder = new TextDecoder();

    const firstChunk = await reader.read();
    const firstText = decoder.decode(firstChunk.value);
    expect(firstText).toContain('event: snapshot');
    expect(firstText).toContain('"theme":"green"');

    prefs.update({ theme: 'amber' });

    const secondChunk = await reader.read();
    const secondText = decoder.decode(secondChunk.value);
    expect(secondText).toContain('event: snapshot');
    expect(secondText).toContain('"theme":"amber"');

    controller.abort();
  });
});
