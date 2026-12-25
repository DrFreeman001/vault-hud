import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_PREFERENCES, PreferencesStore } from '../src/state/preferences.js';
import { SessionWatcher } from '../src/telemetry/watcher.js';
import type { HudPreferences } from '../src/types.js';

function writeTranscript(
  brainDir: string,
  sessionId: string,
  lines: Record<string, unknown>[],
  mtimeMs?: number,
): string {
  const logsDir = path.join(brainDir, sessionId, '.system_generated', 'logs');
  fs.mkdirSync(logsDir, { recursive: true });
  const filePath = path.join(logsDir, 'transcript.jsonl');
  const content = lines.map((line) => JSON.stringify(line)).join('\n') + '\n';
  fs.writeFileSync(filePath, content, 'utf8');

  if (mtimeMs !== undefined) {
    const timeSec = mtimeMs / 1000;
    fs.utimesSync(filePath, timeSec, timeSec);
  }
  return filePath;
}

describe('PreferencesStore', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vault-hud-test-'));
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('returns DEFAULT_PREFERENCES when no file exists', () => {
    const store = new PreferencesStore(path.join(tempDir, 'nested-data'));
    expect(store.get()).toEqual(DEFAULT_PREFERENCES);
  });

  it('updates preferences, persists across instances, and triggers onChange', () => {
    const dataDir = path.join(tempDir, 'prefs-data');
    const store = new PreferencesStore(dataDir);
    const onChange = vi.fn();
    const unsubscribe = store.onChange(onChange);

    const updated = store.update({
      theme: 'amber',
      lang: 'en',
      scanlines: false,
      selectedSessionId: 'session-42',
      pinned: false,
    });

    expect(updated).toEqual({
      theme: 'amber',
      lang: 'en',
      scanlines: false,
      selectedSessionId: 'session-42',
      pinned: false,
    });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith(updated);

    unsubscribe();
    store.update({ theme: 'green' });
    expect(onChange).toHaveBeenCalledTimes(1);

    const reloaded = new PreferencesStore(dataDir);
    expect(reloaded.get()).toEqual({
      theme: 'green',
      lang: 'en',
      scanlines: false,
      selectedSessionId: 'session-42',
      pinned: false,
    });
  });

  it('ignores invalid values safely on update and corrupt JSON on startup', () => {
    const dataDir = path.join(tempDir, 'corrupt-data');
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(path.join(dataDir, 'preferences.json'), '{not valid json', 'utf8');

    const store = new PreferencesStore(dataDir);
    expect(store.get()).toEqual(DEFAULT_PREFERENCES);

    const badPatch = {
      theme: 'blue',
      lang: 'de',
      scanlines: 'yes',
      pinned: 123,
      selectedSessionId: 999,
    } as unknown as Partial<HudPreferences>;

    const result = store.update(badPatch);
    expect(result).toEqual(DEFAULT_PREFERENCES);
  });

  it('automatically syncs preference edits written to disk by another PreferencesStore instance', () => {
    const dataDir = path.join(tempDir, 'shared-data');
    const storeA = new PreferencesStore(dataDir);
    const storeB = new PreferencesStore(dataDir);
    const onChangeB = vi.fn();
    storeB.onChange(onChangeB);

    expect(storeB.get().theme).toBe('green');

    storeA.update({ theme: 'amber', lang: 'en' });

    const synced = storeB.get();
    expect(synced.theme).toBe('amber');
    expect(synced.lang).toBe('en');
    expect(onChangeB).toHaveBeenCalledTimes(1);
  });
});

describe('SessionWatcher', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vault-hud-test-'));
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('handles missing brainDir cleanly', () => {
    const missingDir = path.join(tempDir, 'does-not-exist');
    const watcher = new SessionWatcher(missingDir);

    expect(watcher.listSessions()).toEqual([]);

    const snap = watcher.getSnapshot(null, 1_700_000_000_000);
    expect(snap.sessionId).toBe('none');
    expect(snap.turnCount).toBe(0);
  });

  it('discovers mock sessions, picks most recent automatically, and respects explicit selectedSessionId', () => {
    const brainDir = path.join(tempDir, 'brain');
    const baseMs = 1_700_000_000_000;

    writeTranscript(
      brainDir,
      'session-old',
      [
        {
          step_index: 0,
          type: 'PLANNER_RESPONSE',
          created_at: baseMs - 60_000,
          model: 'gemini-4-neon-high',
          input_tokens: 1000,
          cache_read_tokens: 4000,
          output_tokens: 200,
          tool_calls: [],
        },
      ],
      baseMs - 50_000,
    );

    writeTranscript(
      brainDir,
      'session-new',
      [
        {
          step_index: 0,
          type: 'PLANNER_RESPONSE',
          created_at: baseMs - 10_000,
          model: 'gemini-4-carbon-medium',
          input_tokens: 500,
          cache_read_tokens: 1500,
          output_tokens: 100,
          tool_calls: [],
        },
        {
          step_index: 1,
          type: 'PLANNER_RESPONSE',
          created_at: baseMs - 5_000,
          model: 'gemini-4-carbon-medium',
          input_tokens: 600,
          cache_read_tokens: 2400,
          output_tokens: 150,
          tool_calls: [],
        },
      ],
      baseMs,
    );

    const watcher = new SessionWatcher(brainDir);
    const sessions = watcher.listSessions();

    expect(sessions).toHaveLength(2);
    expect(sessions[0].id).toBe('session-new');
    expect(sessions[0].turns).toBe(2);
    expect(sessions[0].modelBadge).toBe('CARBON · MED');
    expect(sessions[1].id).toBe('session-old');
    expect(sessions[1].turns).toBe(1);
    expect(sessions[1].modelBadge).toBe('NEON · HIGH');

    // Auto-select most recent when selectedSessionId is null
    const autoSnap = watcher.getSnapshot(null, baseMs + 1000);
    expect(autoSnap.sessionId).toBe('session-new');
    expect(autoSnap.turnCount).toBe(2);

    // Respect explicit selectedSessionId
    const explicitSnap = watcher.getSnapshot('session-old', baseMs + 1000);
    expect(explicitSnap.sessionId).toBe('session-old');
    expect(explicitSnap.turnCount).toBe(1);
    expect(explicitSnap.modelBadge).toBe('NEON · HIGH');
  });

  it('excludes subagent sessions from AUTO mode and default session list while still allowing explicit inspection', () => {
    const brainDir = path.join(tempDir, 'brain-subagents');
    const baseMs = 1_700_000_000_000;
    const parentId = '9917e08b-c6b3-4324-8c87-d4895629d704';
    const subagentId = 'f96351ae-ded6-4e44-a27b-23f90de9a9ac';

    writeTranscript(
      brainDir,
      parentId,
      [
        {
          step_index: 0,
          source: 'USER_EXPLICIT',
          type: 'USER_INPUT',
          created_at: baseMs - 20_000,
        },
        {
          step_index: 1,
          type: 'PLANNER_RESPONSE',
          created_at: baseMs - 15_000,
          model: 'gemini-4-neon-medium',
          input_tokens: 4000,
          cache_read_tokens: 16000,
          output_tokens: 300,
          tool_calls: [{ name: 'invoke_subagent' }],
        },
        {
          step_index: 2,
          type: 'GENERIC',
          created_at: baseMs - 14_000,
          content: `Created the following subagent:\n{\n  "conversationId": "${subagentId}"\n}`,
        },
      ],
      baseMs - 10_000,
    );

    // Subagent transcript has a NEWER mtimeMs, no USER_INPUT, and a parent sender SYSTEM_MESSAGE
    writeTranscript(
      brainDir,
      subagentId,
      [
        {
          step_index: 0,
          source: 'SYSTEM',
          type: 'SYSTEM_MESSAGE',
          created_at: baseMs - 5_000,
          content: `[Message] timestamp=2026-12-24T11:52:04Z sender=${parentId} priority=MESSAGE_PRIORITY_HIGH content=Do task`,
        },
        {
          step_index: 1,
          type: 'PLANNER_RESPONSE',
          created_at: baseMs - 2_000,
          model: 'gemini-4-carbon-medium',
          input_tokens: 2000,
          cache_read_tokens: 0,
          output_tokens: 100,
          tool_calls: [],
        },
      ],
      baseMs,
    );

    const watcher = new SessionWatcher(brainDir);

    // AUTO mode stays on the parent conversation, NOT the newer subagent
    const autoSnap = watcher.getSnapshot(null, baseMs + 1000);
    expect(autoSnap.sessionId).toBe(parentId);
    expect(autoSnap.modelBadge).toBe('NEON · MED');

    // Default session list filters out the subagent
    const primarySessions = watcher.listSessions();
    expect(primarySessions.map((s) => s.id)).toEqual([parentId]);

    // Explicit selection still allows inspecting the subagent
    const explicitSub = watcher.getSnapshot(subagentId, baseMs + 1000);
    expect(explicitSub.sessionId).toBe(subagentId);
    expect(explicitSub.modelBadge).toBe('CARBON · MED');
  });
});
