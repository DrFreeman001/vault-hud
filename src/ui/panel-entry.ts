import { App } from '@modelcontextprotocol/ext-apps';
import {
  applyIncomingPayload,
  createInitialClientState,
  tickLocalCountdown,
} from './client-state.js';
import { renderPanelView, type UiHandlers } from './renderer.js';

type TransportMode = 'pending' | 'mcp' | 'http';

function isStandaloneHttpDocument(): boolean {
  if (typeof window === 'undefined') return false;
  const proto = window.location?.protocol;
  const host = window.location?.hostname;
  const isLocalHttp =
    (proto === 'http:' || proto === 'https:') &&
    (host === '127.0.0.1' || host === 'localhost' || host === '[::1]');
  return isLocalHttp && window.parent === window;
}

function bootstrapPanel(): void {
  const container = document.getElementById('app') ?? document.body;
  const state = createInitialClientState();
  let mode: TransportMode = 'pending';
  let mcpApp: App | null = null;
  let pollInFlight = false;

  const render = (): void => {
    renderPanelView(
      container,
      {
        snapshot: state.snapshot,
        prefs: state.prefs,
        sessions: state.sessions,
      },
      handlers,
    );
  };

  const fetchHttpSnapshot = async (): Promise<void> => {
    try {
      const res = await fetch('/api/snapshot', { cache: 'no-store' });
      if (res.ok) {
        const data: unknown = await res.json();
        if (applyIncomingPayload(state, data)) {
          render();
        }
      }
    } catch {
      // Passive fallback
    }
  };

  const pollMcpSnapshot = async (): Promise<void> => {
    if (!mcpApp || mode !== 'mcp' || pollInFlight) return;
    pollInFlight = true;
    try {
      const result = await mcpApp.callServerTool({
        name: 'vault_hud_get_snapshot',
        arguments: {},
      });
      if (!result.isError && applyIncomingPayload(state, result)) {
        render();
      }
    } catch {
      // Ignore transient host bridge errors
    } finally {
      pollInFlight = false;
    }
  };

  const persistPreferences = async (refreshSnapshot = false): Promise<void> => {
    state.prefsLockUntilMs = Date.now() + 1500;
    if (mode === 'mcp' && mcpApp) {
      try {
        const result = await mcpApp.callServerTool({
          name: 'vault_hud_set_preferences',
          arguments: { ...state.prefs },
        });
        if (!result.isError && applyIncomingPayload(state, result, { allowLockedPrefs: true })) {
          render();
        }
        if (refreshSnapshot) {
          await pollMcpSnapshot();
        }
      } catch {
        // Ignore bridge error
      }
      return;
    }

    if (mode === 'http') {
      try {
        const res = await fetch('/api/preferences', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(state.prefs),
        });
        if (res.ok) {
          const data: unknown = await res.json();
          if (applyIncomingPayload(state, data, { allowLockedPrefs: true })) {
            render();
          }
        }
        if (refreshSnapshot) {
          await fetchHttpSnapshot();
        }
      } catch {
        // Ignore HTTP error
      }
    }
  };

  const launchFloatingBar = async (): Promise<void> => {
    if (mode === 'mcp' && mcpApp) {
      try {
        await mcpApp.callServerTool({
          name: 'vault_hud_launch_bar',
          arguments: {},
        });
      } catch {
        // Ignore bridge error
      }
      return;
    }

    try {
      const res = await fetch('/api/launch-bar', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      if (res.ok) {
        const body = (await res.json()) as { ok?: boolean } | null;
        if (!body || body.ok !== false) return;
      }
    } catch {
      // Fallback to popup window if endpoint is not mounted
    }
    window.open(
      '/bar',
      'vault-hud-bar',
      'width=860,height=56,menubar=no,toolbar=no,location=no,status=no',
    );
  };

  const handlers: UiHandlers = {
    onToggleTheme: () => {
      state.prefs = {
        ...state.prefs,
        theme: state.prefs.theme === 'green' ? 'amber' : 'green',
      };
      render();
      void persistPreferences(false);
    },
    onToggleLang: () => {
      state.prefs = {
        ...state.prefs,
        lang: state.prefs.lang === 'en' ? 'fr' : 'en',
      };
      render();
      void persistPreferences(false);
    },
    onToggleScanlines: () => {
      state.prefs = {
        ...state.prefs,
        scanlines: !state.prefs.scanlines,
      };
      render();
      void persistPreferences(false);
    },
    onSelectSession: (id: string | null) => {
      state.prefs = {
        ...state.prefs,
        selectedSessionId: id,
      };
      render();
      void persistPreferences(true);
    },
    onLaunchBar: () => {
      void launchFloatingBar();
    },
  };

  const startStandaloneHttpFallback = (): void => {
    if (mode !== 'pending') return;
    mode = 'http';
    void fetchHttpSnapshot();

    if (typeof EventSource !== 'undefined') {
      const es = new EventSource('/api/events');
      const onSseEvent = (ev: Event): void => {
        const msg = ev as MessageEvent<string>;
        if (typeof msg.data === 'string' && msg.data.length > 0) {
          if (applyIncomingPayload(state, msg.data)) {
            render();
          }
        }
      };

      es.onmessage = onSseEvent;
      for (const evtName of ['snapshot', 'telemetry', 'preferences', 'prefs', 'state', 'update']) {
        es.addEventListener(evtName, onSseEvent);
      }
    }
  };

  const connectMcpWithRetry = async (): Promise<void> => {
    const retryDelaysMs = [500, 1000, 2000, 4000];
    let attempt = 0;

    while (mode === 'pending') {
      const app = new App(
        { name: 'vault-hud', version: '1.0.0' },
        {},
        { autoResize: true, webMcpBridge: false },
      );

      // Register toolresult handler prior to connect() handshake
      app.ontoolresult = (params) => {
        if (!params.isError && applyIncomingPayload(state, params)) {
          render();
        }
      };

      try {
        await app.connect(undefined, { timeout: 10_000 });
        mode = 'mcp';
        mcpApp = app;
        await pollMcpSnapshot();
        window.setInterval(() => {
          void pollMcpSnapshot();
        }, 2000);
        return;
      } catch {
        try {
          await app.close();
        } catch {
          // Ignore teardown errors on unconnected transport
        }
      }

      const delay = retryDelaysMs[Math.min(attempt, retryDelaysMs.length - 1)] ?? 4000;
      attempt += 1;
      await new Promise<void>((resolve) => {
        window.setTimeout(resolve, delay);
      });
    }
  };

  // Mount initial HUD immediately at 0ms
  render();
  if (isStandaloneHttpDocument()) {
    startStandaloneHttpFallback();
  } else {
    void connectMcpWithRetry();
  }

  // Redraw CRT oscilloscope cleanly on side-panel resize
  window.addEventListener('resize', () => {
    render();
  });

  // Smooth 1-second local countdown tick
  window.setInterval(() => {
    tickLocalCountdown(state);
    render();
  }, 1000);
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bootstrapPanel);
} else {
  bootstrapPanel();
}
