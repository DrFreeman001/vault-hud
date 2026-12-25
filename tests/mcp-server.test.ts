import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, describe, expect, it } from 'vitest';
import {
  APP_RESOURCE_MIME,
  APP_RESOURCE_URI,
  createVaultHudMcpServer,
  parseCliArgs,
  resolveProjectPaths,
} from '../src/server/index.js';
import { PreferencesStore } from '../src/state/preferences.js';
import { SessionWatcher } from '../src/telemetry/watcher.js';

function createTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeMockTranscript(
  brainDir: string,
  sessionId: string,
  model = 'claude-sonnet-4-6',
): void {
  const logsDir = path.join(brainDir, sessionId, '.system_generated', 'logs');
  fs.mkdirSync(logsDir, { recursive: true });
  const lines = [
    JSON.stringify({
      type: 'USER_INPUT',
      created_at: '2026-12-24T10:00:00.000Z',
    }),
    JSON.stringify({
      type: 'PLANNER_RESPONSE',
      created_at: '2026-12-24T10:00:03.000Z',
      model,
      input_tokens: 2400,
      cache_read_tokens: 1800,
      output_tokens: 300,
      tool_calls: [{ name: 'read_file' }],
    }),
  ];
  fs.writeFileSync(
    path.join(logsDir, 'transcript.jsonl'),
    `${lines.join('\n')}\n`,
    'utf8',
  );
}

describe('VAULT-HUD MCP Server & CLI parsing', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  it('parses CLI flags and defaults cleanly', () => {
    const def = parseCliArgs([]);
    expect(def.port).toBe(47821);
    expect(def.barOnly).toBe(false);
    expect(def.idleTimeoutSec).toBe(0);
    expect(def.dataDir).toContain(path.join('plugin_data', 'vault-hud'));
    expect(def.brainDir).toContain('brain');

    const custom = parseCliArgs([
      '--data_dir=C:/tmp/hud-data',
      '--brain_dir=C:/tmp/hud-brain',
      '--port=47899',
      '--bar-only',
    ]);
    expect(custom.dataDir).toBe(path.resolve('C:/tmp/hud-data'));
    expect(custom.brainDir).toBe(path.resolve('C:/tmp/hud-brain'));
    expect(custom.port).toBe(47899);
    expect(custom.barOnly).toBe(true);
    expect(custom.idleTimeoutSec).toBe(120);
  });

  it('resolves project paths from both src/server and dist locations', () => {
    const paths = resolveProjectPaths(import.meta.url);
    expect(path.basename(paths.distDir)).toBe('dist');
    expect(path.basename(paths.launchScriptPath)).toBe('launch-bar.ps1');
  });

  it('serves ui://vault-hud/app.html resource and all 4 MCP tools with expected _meta and structuredContent', async () => {
    const dataDir = createTempDir('vault-hud-mcp-data-');
    const brainDir = createTempDir('vault-hud-mcp-brain-');
    tempDirs.push(dataDir, brainDir);

    writeMockTranscript(brainDir, 'sess-001', 'claude-opus-4-6');
    writeMockTranscript(brainDir, 'sess-002', 'gemini-2.5-pro');

    const watcher = new SessionWatcher(brainDir, 60_000);
    const prefs = new PreferencesStore(dataDir);
    let launchedCount = 0;

    const mcpServer = createVaultHudMcpServer({
      watcher,
      prefs,
      getPanelHtml: () => '<!DOCTYPE html><html><body>VAULT-HUD-PANEL</body></html>',
      getBarUrl: () => 'http://127.0.0.1:47821/bar',
      onLaunchBar: async () => {
        launchedCount++;
        return { ok: true, message: 'Floating bar launched' };
      },
    });

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'test-client', version: '1.0.0' }, { capabilities: {} });

    await Promise.all([
      mcpServer.connect(serverTransport),
      client.connect(clientTransport),
    ]);

    try {
      // 1. Resources
      const resourcesRes = await client.listResources();
      expect(resourcesRes.resources).toHaveLength(1);
      expect(resourcesRes.resources[0]?.uri).toBe(APP_RESOURCE_URI);
      expect(resourcesRes.resources[0]?.mimeType).toBe(APP_RESOURCE_MIME);
      expect(resourcesRes.resources[0]?._meta).toEqual({
        ui: { prefersBorder: false },
      });

      const readRes = await client.readResource({ uri: APP_RESOURCE_URI });
      expect(readRes.contents).toHaveLength(1);
      expect(readRes.contents[0]?.mimeType).toBe(APP_RESOURCE_MIME);
      expect((readRes.contents[0] as { text?: string }).text).toContain('VAULT-HUD-PANEL');

      // 2. Tools list & metadata
      const toolsRes = await client.listTools();
      const toolMap = new Map(toolsRes.tools.map((t) => [t.name, t]));
      expect(toolMap.has('open_vault_hud')).toBe(true);
      expect(toolMap.has('vault_hud_get_snapshot')).toBe(true);
      expect(toolMap.has('vault_hud_set_preferences')).toBe(true);
      expect(toolMap.has('vault_hud_launch_bar')).toBe(true);

      const openMeta = toolMap.get('open_vault_hud')?._meta as Record<string, unknown>;
      expect(openMeta.ui).toEqual({ resourceUri: APP_RESOURCE_URI });
      expect(openMeta['com.google.antigravity/ui']).toEqual({
        entrypoints: [
          { type: 'aux_pane', title: 'VAULT-HUD' },
          { type: 'global', title: 'VAULT-HUD' },
        ],
      });

      for (const appOnlyTool of [
        'vault_hud_get_snapshot',
        'vault_hud_set_preferences',
        'vault_hud_launch_bar',
      ]) {
        expect(toolMap.get(appOnlyTool)?._meta).toEqual({
          ui: { visibility: ['app'] },
        });
      }

      // 3. Call open_vault_hud with explicit sessionId
      const openRes = await client.callTool({
        name: 'open_vault_hud',
        arguments: { sessionId: 'sess-001' },
      });
      const openStruct = openRes.structuredContent as Record<string, unknown>;
      expect(openStruct.barUrl).toBe('http://127.0.0.1:47821/bar');
      expect((openStruct.snapshot as { sessionId: string }).sessionId).toBe('sess-001');
      expect(Array.isArray(openStruct.sessions)).toBe(true);

      // 4. Call vault_hud_set_preferences
      const prefRes = await client.callTool({
        name: 'vault_hud_set_preferences',
        arguments: { theme: 'amber', lang: 'en', scanlines: false },
      });
      const prefStruct = prefRes.structuredContent as {
        preferences: { theme: string; lang: string; scanlines: boolean };
      };
      expect(prefStruct.preferences.theme).toBe('amber');
      expect(prefStruct.preferences.lang).toBe('en');
      expect(prefStruct.preferences.scanlines).toBe(false);

      // 5. Call vault_hud_get_snapshot
      const snapRes = await client.callTool({
        name: 'vault_hud_get_snapshot',
        arguments: {},
      });
      const snapStruct = snapRes.structuredContent as {
        preferences: { theme: string };
        snapshot: { cacheReadTokens: number };
      };
      expect(snapStruct.preferences.theme).toBe('amber');
      expect(snapStruct.snapshot.cacheReadTokens).toBe(1800);

      // 6. Call vault_hud_launch_bar
      const launchRes = await client.callTool({
        name: 'vault_hud_launch_bar',
        arguments: {},
      });
      expect(launchedCount).toBe(1);
      expect(launchRes.structuredContent).toEqual({
        ok: true,
        message: 'Floating bar launched',
      });
    } finally {
      await client.close();
      await mcpServer.close();
    }
  });
});
