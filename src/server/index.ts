import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ErrorCode,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  McpError,
  ReadResourceRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { PreferencesStore } from '../state/preferences.js';
import { SessionWatcher } from '../telemetry/watcher.js';
import type { HudPreferences } from '../types.js';
import { type BarServerHandle, startBarHttpServer } from './http-bar.js';

export const APP_RESOURCE_URI = 'ui://vault-hud/app.html';
export const APP_RESOURCE_MIME = 'text/html;profile=mcp-app';

export interface CliConfig {
  dataDir: string;
  brainDir: string;
  port: number;
  barOnly: boolean;
  idleTimeoutSec: number;
}

export function parseCliArgs(argv: readonly string[]): CliConfig {
  let dataDir = path.join(os.homedir(), '.gemini', 'antigravity', 'plugin_data', 'vault-hud');
  let brainDir = path.join(os.homedir(), '.gemini', 'antigravity', 'brain');
  let port = 47821;
  let barOnly = false;
  let idleTimeoutSecExplicit: number | null = null;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg) continue;

    if (arg === '--bar-only') {
      barOnly = true;
      continue;
    }

    if (arg.startsWith('--data_dir=') || arg.startsWith('--data-dir=')) {
      const val = arg.slice(arg.indexOf('=') + 1).trim();
      if (val.length > 0) dataDir = path.resolve(val);
      continue;
    }
    if ((arg === '--data_dir' || arg === '--data-dir') && argv[i + 1]) {
      dataDir = path.resolve(argv[++i]!);
      continue;
    }

    if (arg.startsWith('--brain_dir=') || arg.startsWith('--brain-dir=')) {
      const val = arg.slice(arg.indexOf('=') + 1).trim();
      if (val.length > 0) brainDir = path.resolve(val);
      continue;
    }
    if ((arg === '--brain_dir' || arg === '--brain-dir') && argv[i + 1]) {
      brainDir = path.resolve(argv[++i]!);
      continue;
    }

    if (arg.startsWith('--port=')) {
      const parsed = Number.parseInt(arg.slice('--port='.length), 10);
      if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 65535) {
        port = parsed;
      }
      continue;
    }
    if (arg === '--port' && argv[i + 1]) {
      const parsed = Number.parseInt(argv[++i]!, 10);
      if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 65535) {
        port = parsed;
      }
      continue;
    }

    if (arg.startsWith('--idle-timeout-sec=') || arg.startsWith('--idle_timeout_sec=')) {
      const parsed = Number.parseInt(arg.slice(arg.indexOf('=') + 1), 10);
      if (Number.isFinite(parsed) && parsed >= 0) {
        idleTimeoutSecExplicit = parsed;
      }
      continue;
    }
    if ((arg === '--idle-timeout-sec' || arg === '--idle_timeout_sec') && argv[i + 1]) {
      const parsed = Number.parseInt(argv[++i]!, 10);
      if (Number.isFinite(parsed) && parsed >= 0) {
        idleTimeoutSecExplicit = parsed;
      }
      continue;
    }
  }

  const idleTimeoutSec =
    idleTimeoutSecExplicit !== null ? idleTimeoutSecExplicit : barOnly ? 120 : 0;

  return { dataDir, brainDir, port, barOnly, idleTimeoutSec };
}

export function resolveProjectPaths(metaUrl: string = import.meta.url): {
  projectRoot: string;
  distDir: string;
  panelHtmlPath: string;
  barHtmlPath: string;
  launchScriptPath: string;
} {
  const moduleDir = path.dirname(fileURLToPath(metaUrl));
  const isDist =
    path.basename(moduleDir).toLowerCase() === 'dist' ||
    fs.existsSync(path.join(moduleDir, 'panel.html'));

  const projectRoot = isDist
    ? path.resolve(moduleDir, '..')
    : path.resolve(moduleDir, '..', '..');
  const distDir = isDist ? moduleDir : path.join(projectRoot, 'dist');

  const panelHtmlPath = process.env.VAULT_HUD_PANEL_HTML
    ? path.resolve(process.env.VAULT_HUD_PANEL_HTML)
    : path.join(distDir, 'panel.html');

  const barHtmlPath = process.env.VAULT_HUD_BAR_HTML
    ? path.resolve(process.env.VAULT_HUD_BAR_HTML)
    : path.join(distDir, 'bar.html');

  const launchScriptPath = path.join(projectRoot, 'scripts', 'launch-bar.ps1');

  return {
    projectRoot,
    distDir,
    panelHtmlPath,
    barHtmlPath,
    launchScriptPath,
  };
}

function loadHtmlAsset(filePath: string, fallbackTitle: string): string {
  try {
    return fs.readFileSync(filePath, 'utf8');
  } catch {
    return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${fallbackTitle}</title></head><body><pre>${fallbackTitle} bundle missing at ${filePath}</pre></body></html>`;
  }
}

export function spawnBarLauncher(
  launchScriptPath: string,
  barUrl: string,
  dataDir: string,
): Promise<{ ok: boolean; message: string }> {
  return new Promise((resolve) => {
    if (!fs.existsSync(launchScriptPath)) {
      resolve({
        ok: false,
        message: `Launcher script not found at ${launchScriptPath}`,
      });
      return;
    }

    let settled = false;
    const finish = (result: { ok: boolean; message: string }) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    try {
      const child = spawn(
        'powershell.exe',
        [
          '-NoProfile',
          '-ExecutionPolicy',
          'Bypass',
          '-File',
          launchScriptPath,
          '-Url',
          barUrl,
          '-DataDir',
          dataDir,
        ],
        {
          detached: true,
          stdio: 'ignore',
          windowsHide: true,
        },
      );

      child.on('error', (err) => {
        finish({
          ok: false,
          message: `Failed to spawn PowerShell bar launcher: ${err.message}`,
        });
      });

      child.unref();

      setTimeout(() => {
        finish({
          ok: true,
          message: `Launched VAULT-HUD floating bar (${barUrl})`,
        });
      }, 80).unref?.();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      finish({
        ok: false,
        message: `Failed to launch bar: ${msg}`,
      });
    }
  });
}

export interface CreateMcpServerDeps {
  watcher: SessionWatcher;
  prefs: PreferencesStore;
  getPanelHtml: () => string;
  getBarUrl: () => string;
  onLaunchBar: () => Promise<{ ok: boolean; message: string }>;
}

export function createVaultHudMcpServer(deps: CreateMcpServerDeps): Server {
  const server = new Server(
    {
      name: 'vault-hud',
      version: '1.0.0',
    },
    {
      capabilities: {
        resources: {},
        tools: {},
      },
    },
  );

  const buildStructuredState = () => {
    const preferences = deps.prefs.get();
    const snapshot = deps.watcher.getSnapshot(preferences.selectedSessionId);
    const sessions = deps.watcher.listSessions();
    const barUrl = deps.getBarUrl();
    return {
      snapshot,
      preferences,
      sessions,
      barUrl,
    };
  };

  server.setRequestHandler(ListResourcesRequestSchema, async () => ({
    resources: [
      {
        uri: APP_RESOURCE_URI,
        name: 'VAULT-HUD Telemetry App',
        description:
          'Fallout-inspired retro-futuristic real-time telemetry HUD for Antigravity (EN/FR, Green/Amber CRT).',
        mimeType: APP_RESOURCE_MIME,
        _meta: {
          ui: {
            prefersBorder: false,
          },
        },
      },
    ],
  }));

  server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
    if (request.params.uri !== APP_RESOURCE_URI) {
      throw new McpError(
        ErrorCode.InvalidParams,
        `Unknown resource URI: ${request.params.uri}`,
      );
    }

    return {
      contents: [
        {
          uri: APP_RESOURCE_URI,
          mimeType: APP_RESOURCE_MIME,
          text: deps.getPanelHtml(),
          _meta: {
            ui: {
              prefersBorder: false,
            },
          },
        },
      ],
    };
  });

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [
      {
        name: 'open_vault_hud',
        title: 'Open VAULT-HUD Telemetry',
        description:
          'Opens the VAULT-HUD real-time telemetry panel (prompt cache countdown, context gauge, throughput oscilloscope, tool radar, EN/FR, Green/Amber themes).',
        inputSchema: {
          type: 'object',
          properties: {
            sessionId: {
              type: 'string',
              description:
                'Optional conversation/session ID to inspect (omit for latest active session).',
            },
          },
        },
        _meta: {
          ui: { resourceUri: APP_RESOURCE_URI },
          'com.google.antigravity/ui': {
            entrypoints: [
              { type: 'aux_pane', title: 'VAULT-HUD' },
              { type: 'global', title: 'VAULT-HUD' },
            ],
          },
        },
      },
      {
        name: 'vault_hud_get_snapshot',
        title: 'Get VAULT-HUD Telemetry Snapshot',
        description: 'App-only polling endpoint returning live telemetry snapshot and preferences.',
        inputSchema: {
          type: 'object',
          properties: {},
        },
        _meta: {
          ui: {
            visibility: ['app'],
          },
        },
      },
      {
        name: 'vault_hud_set_preferences',
        title: 'Update VAULT-HUD Preferences',
        description: 'App-only endpoint persisting HUD theme, language, scanlines, or active session.',
        inputSchema: {
          type: 'object',
          properties: {
            theme: { type: 'string', enum: ['green', 'amber'] },
            lang: { type: 'string', enum: ['fr', 'en'] },
            scanlines: { type: 'boolean' },
            selectedSessionId: {
              anyOf: [{ type: 'string' }, { type: 'null' }],
            },
            pinned: { type: 'boolean' },
          },
        },
        _meta: {
          ui: {
            visibility: ['app'],
          },
        },
      },
      {
        name: 'vault_hud_launch_bar',
        title: 'Launch VAULT-HUD Floating Bar',
        description: 'App-only endpoint launching the Windows always-on-top floating telemetry bar.',
        inputSchema: {
          type: 'object',
          properties: {},
        },
        _meta: {
          ui: {
            visibility: ['app'],
          },
        },
      },
    ],
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: rawArgs } = request.params;
    const args =
      typeof rawArgs === 'object' && rawArgs !== null
        ? (rawArgs as Record<string, unknown>)
        : {};

    if (name === 'open_vault_hud') {
      if (typeof args.sessionId === 'string') {
        const trimmed = args.sessionId.trim();
        deps.prefs.update({
          selectedSessionId: trimmed.length > 0 && trimmed !== 'auto' ? trimmed : null,
        });
      }
      const state = buildStructuredState();
      const summary = `VAULT-HUD online // session=${state.snapshot.sessionId} model=${state.snapshot.modelBadge} cache=${state.snapshot.cacheState} (${state.snapshot.cacheRemainingSec}s) context=${state.snapshot.contextPct}% bar=${state.barUrl}`;
      return {
        content: [{ type: 'text', text: summary }],
        structuredContent: state,
      };
    }

    if (name === 'vault_hud_get_snapshot') {
      const state = buildStructuredState();
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: state,
      };
    }

    if (name === 'vault_hud_set_preferences') {
      const patch: Partial<HudPreferences> = {};
      if (args.theme === 'green' || args.theme === 'amber') {
        patch.theme = args.theme;
      }
      if (args.lang === 'fr' || args.lang === 'en') {
        patch.lang = args.lang;
      }
      if (typeof args.scanlines === 'boolean') {
        patch.scanlines = args.scanlines;
      }
      if ('selectedSessionId' in args) {
        if (args.selectedSessionId === null || typeof args.selectedSessionId === 'string') {
          patch.selectedSessionId = args.selectedSessionId;
        }
      }
      if (typeof args.pinned === 'boolean') {
        patch.pinned = args.pinned;
      }
      deps.prefs.update(patch);
      const state = buildStructuredState();
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: state,
      };
    }

    if (name === 'vault_hud_launch_bar') {
      const result = await deps.onLaunchBar();
      return {
        content: [{ type: 'text', text: result.message }],
        structuredContent: result,
      };
    }

    throw new McpError(ErrorCode.MethodNotFound, `Unknown tool: ${name}`);
  });

  return server;
}

export async function startVaultHudRuntime(
  argv: readonly string[] = process.argv.slice(2),
): Promise<{
  config: CliConfig;
  barServer: BarServerHandle;
  mcpServer: Server | null;
  shutdown: () => Promise<void>;
}> {
  const config = parseCliArgs(argv);
  const paths = resolveProjectPaths(import.meta.url);

  const readPanelHtml = () =>
    loadHtmlAsset(paths.panelHtmlPath, 'VAULT-HUD // TELEMETRY PANEL');
  const readBarHtml = () =>
    loadHtmlAsset(paths.barHtmlPath, 'VAULT-HUD // FLOATING BAR');

  const panelHtml = readPanelHtml();
  const barHtml = readBarHtml();

  const prefs = new PreferencesStore(config.dataDir);
  const watcher = new SessionWatcher(config.brainDir);
  watcher.start();

  let barHandle: BarServerHandle | null = null;
  const getBarUrl = () =>
    barHandle ? barHandle.barUrl : `http://127.0.0.1:${config.port}/bar`;

  const onLaunchBar = () =>
    spawnBarLauncher(paths.launchScriptPath, getBarUrl(), config.dataDir);

  let shutdownRef: (() => Promise<void>) | null = null;

  barHandle = await startBarHttpServer({
    preferredPort: config.port,
    watcher,
    prefs,
    barHtml,
    panelHtml,
    dataDir: config.dataDir,
    onLaunchBar,
    idleShutdownMs: config.barOnly && config.idleTimeoutSec > 0 ? config.idleTimeoutSec * 1000 : 0,
    onIdleTimeout: () => {
      process.stderr.write('[VAULT-HUD] Bar-only server idle timeout reached, shutting down.\n');
      void (shutdownRef ? shutdownRef() : Promise.resolve()).finally(() => {
        process.exit(0);
      });
    },
  });

  let mcpServer: Server | null = null;
  if (!config.barOnly) {
    mcpServer = createVaultHudMcpServer({
      watcher,
      prefs,
      getPanelHtml: () =>
        process.env.VAULT_HUD_PANEL_HTML ? readPanelHtml() : panelHtml,
      getBarUrl,
      onLaunchBar,
    });
    const transport = new StdioServerTransport();
    await mcpServer.connect(transport);
  } else {
    process.stderr.write(
      `[VAULT-HUD] Bar HTTP server listening on ${barHandle.barUrl} (data_dir=${config.dataDir})\n`,
    );
  }

  let shuttingDown = false;
  const shutdown = async (): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    watcher.stop();
    try {
      await mcpServer?.close();
    } catch {
      // Ignore MCP transport close errors during teardown
    }
    try {
      await barHandle?.close();
    } catch {
      // Ignore HTTP server close errors during teardown
    }
  };

  shutdownRef = shutdown;

  return {
    config,
    barServer: barHandle,
    mcpServer,
    shutdown,
  };
}

const isDirectEntry = (() => {
  const entryArg = process.argv[1];
  if (!entryArg) return false;
  try {
    return path.resolve(entryArg) === path.resolve(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();

if (isDirectEntry) {
  startVaultHudRuntime()
    .then(({ config, shutdown }) => {
      const exitCleanly = () => {
        void shutdown().finally(() => {
          process.exit(0);
        });
      };

      process.once('SIGINT', exitCleanly);
      process.once('SIGTERM', exitCleanly);

      if (!config.barOnly) {
        process.stdin.once('end', exitCleanly);
        process.stdin.once('close', exitCleanly);
      }
    })
    .catch((err) => {
      const msg = err instanceof Error ? err.stack ?? err.message : String(err);
      process.stderr.write(`[VAULT-HUD] Fatal startup error: ${msg}\n`);
      process.exit(1);
    });
}
