import {
  applyIncomingPayload,
  createInitialClientState,
  tickLocalCountdown,
} from './client-state.js';
import { renderBarView, type UiHandlers } from './renderer.js';

function bootstrapBar(): void {
  const container = document.getElementById('app') ?? document.body;
  const state = createInitialClientState();

  const render = (): void => {
    renderBarView(container, { snapshot: state.snapshot, prefs: state.prefs }, handlers);
  };

  const persistPreferences = async (): Promise<void> => {
    state.prefsLockUntilMs = Date.now() + 1500;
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
    } catch {
      // Ignore transient local HTTP errors while offline
    }
  };

  const handlers: UiHandlers = {
    onToggleTheme: () => {
      state.prefs = {
        ...state.prefs,
        theme: state.prefs.theme === 'green' ? 'amber' : 'green',
      };
      render();
      void persistPreferences();
    },
    onToggleLang: () => {
      state.prefs = {
        ...state.prefs,
        lang: state.prefs.lang === 'en' ? 'fr' : 'en',
      };
      render();
      void persistPreferences();
    },
    onToggleScanlines: () => {
      state.prefs = {
        ...state.prefs,
        scanlines: !state.prefs.scanlines,
      };
      render();
      void persistPreferences();
    },
    onSelectSession: (id: string | null) => {
      state.prefs = {
        ...state.prefs,
        selectedSessionId: id,
      };
      render();
      void persistPreferences();
    },
  };

  const fetchInitialSnapshot = async (): Promise<void> => {
    try {
      const res = await fetch('/api/snapshot', { cache: 'no-store' });
      if (res.ok) {
        const data: unknown = await res.json();
        if (applyIncomingPayload(state, data)) {
          render();
        }
      }
    } catch {
      // Retry passively via SSE stream
    }
  };

  const connectSse = (): void => {
    if (typeof EventSource === 'undefined') return;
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
  };

  // Initial synchronous mount
  render();
  void fetchInitialSnapshot();
  connectSse();

  // Smooth 1-second local countdown tick
  window.setInterval(() => {
    tickLocalCountdown(state);
    render();
  }, 1000);
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bootstrapBar);
} else {
  bootstrapBar();
}
