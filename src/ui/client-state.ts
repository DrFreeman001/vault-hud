import type {
  CacheState,
  HudPreferences,
  SessionInfo,
  TelemetrySnapshot,
} from '../types.js';
import { createDefaultPrefs, createEmptySnapshot } from './renderer.js';

export interface ClientHudState {
  snapshot: TelemetrySnapshot;
  prefs: HudPreferences;
  sessions: SessionInfo[];
  baseRemainingSec: number;
  baseCacheState: CacheState;
  lastSyncAtMs: number;
  lastSnapshotUpdatedAtMs: number;
  prefsLockUntilMs: number;
}

export function createInitialClientState(): ClientHudState {
  return {
    snapshot: createEmptySnapshot(),
    prefs: createDefaultPrefs(),
    sessions: [],
    baseRemainingSec: 0,
    baseCacheState: 'COLD',
    lastSyncAtMs: Date.now(),
    lastSnapshotUpdatedAtMs: 0,
    prefsLockUntilMs: 0,
  };
}

function isRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null && !Array.isArray(val);
}

function isSnapshotLike(val: unknown): val is TelemetrySnapshot {
  return (
    isRecord(val) &&
    typeof val.cacheState === 'string' &&
    typeof val.cacheRemainingSec === 'number' &&
    typeof val.contextLimit === 'number'
  );
}

function isPrefsLike(val: unknown): val is Partial<HudPreferences> {
  return (
    isRecord(val) &&
    !('cacheState' in val) &&
    (val.theme === 'green' ||
      val.theme === 'amber' ||
      val.lang === 'fr' ||
      val.lang === 'en' ||
      typeof val.scanlines === 'boolean')
  );
}

export function unwrapPayload(raw: unknown): Record<string, unknown> | null {
  if (typeof raw === 'string') {
    try {
      const parsed: unknown = JSON.parse(raw);
      return isRecord(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }

  if (!isRecord(raw)) return null;

  // MCP CallToolResult structuredContent
  if (isRecord(raw.structuredContent)) {
    return raw.structuredContent;
  }

  // MCP CallToolResult text content blocks
  if (Array.isArray(raw.content)) {
    for (const block of raw.content) {
      if (isRecord(block) && block.type === 'text' && typeof block.text === 'string') {
        try {
          const parsed: unknown = JSON.parse(block.text);
          if (isRecord(parsed)) return parsed;
        } catch {
          // Ignore non-JSON text blocks
        }
      }
    }
  }

  return raw;
}

export function computeLiveRemainingSec(state: ClientHudState): number {
  if (state.baseRemainingSec <= 0 || state.baseCacheState === 'COLD') {
    return 0;
  }
  const elapsedSec = Math.max(0, Math.floor((Date.now() - state.lastSyncAtMs) / 1000));
  return Math.max(0, state.baseRemainingSec - elapsedSec);
}

export function tickLocalCountdown(state: ClientHudState): void {
  const rem = computeLiveRemainingSec(state);
  let nextCacheState: CacheState = state.baseCacheState;
  if (rem <= 0) {
    nextCacheState = 'COLD';
  } else if (rem <= 60 && nextCacheState === 'WARM') {
    nextCacheState = 'COOLING';
  }

  state.snapshot = {
    ...state.snapshot,
    cacheRemainingSec: rem,
    cacheState: nextCacheState,
  };
}

export function applyIncomingPayload(
  state: ClientHudState,
  raw: unknown,
  options: { allowLockedPrefs?: boolean } = {},
): boolean {
  const payload = unwrapPayload(raw);
  if (!payload) return false;

  let changed = false;

  // 1. Preferences
  const rawPrefs = isRecord(payload.prefs)
    ? payload.prefs
    : isRecord(payload.preferences)
      ? payload.preferences
      : isPrefsLike(payload)
        ? payload
        : null;

  if (rawPrefs && (options.allowLockedPrefs || Date.now() >= state.prefsLockUntilMs)) {
    if (rawPrefs.theme === 'green' || rawPrefs.theme === 'amber') {
      state.prefs.theme = rawPrefs.theme;
      changed = true;
    }
    if (rawPrefs.lang === 'fr' || rawPrefs.lang === 'en') {
      state.prefs.lang = rawPrefs.lang;
      changed = true;
    }
    if (typeof rawPrefs.scanlines === 'boolean') {
      state.prefs.scanlines = rawPrefs.scanlines;
      changed = true;
    }
    if (
      'selectedSessionId' in rawPrefs &&
      (typeof rawPrefs.selectedSessionId === 'string' || rawPrefs.selectedSessionId === null)
    ) {
      state.prefs.selectedSessionId = rawPrefs.selectedSessionId;
      changed = true;
    }
    if (typeof rawPrefs.pinned === 'boolean') {
      state.prefs.pinned = rawPrefs.pinned;
      changed = true;
    }
  }

  // 2. Sessions list
  if (Array.isArray(payload.sessions)) {
    state.sessions = payload.sessions as SessionInfo[];
    changed = true;
  }

  // 3. Telemetry snapshot
  const incomingSnap = isSnapshotLike(payload.snapshot)
    ? payload.snapshot
    : isSnapshotLike(payload)
      ? payload
      : null;

  if (incomingSnap) {
    const prevSessionId = state.snapshot.sessionId;
    const prevLiveRem = computeLiveRemainingSec(state);
    state.snapshot = { ...incomingSnap };

    const isNewSnapshot =
      incomingSnap.updatedAtMs !== state.lastSnapshotUpdatedAtMs ||
      incomingSnap.sessionId !== prevSessionId ||
      state.lastSnapshotUpdatedAtMs === 0;

    if (isNewSnapshot || incomingSnap.cacheRemainingSec <= prevLiveRem) {
      state.lastSnapshotUpdatedAtMs = incomingSnap.updatedAtMs;
      state.baseRemainingSec = Math.max(0, incomingSnap.cacheRemainingSec);
      state.baseCacheState = incomingSnap.cacheState;
      state.lastSyncAtMs = Date.now();
    }

    tickLocalCountdown(state);
    changed = true;
  }

  return changed;
}
