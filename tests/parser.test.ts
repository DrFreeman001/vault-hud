import { describe, expect, it } from 'vitest';
import {
  formatModelBadge,
  getContextLimit,
  MODEL_CONTEXT_LIMITS,
  parseTranscriptContent,
} from '../src/telemetry/parser.js';

describe('formatModelBadge & getContextLimit', () => {
  it('formats known Gemini 4 and Claude effort model IDs into compact HUD badges', () => {
    expect(formatModelBadge('gemini-4-neon-medium')).toBe('NEON · MED');
    expect(formatModelBadge('gemini-4-neon-high')).toBe('NEON · HIGH');
    expect(formatModelBadge('gemini-4-neon-xhigh')).toBe('NEON · XHIGH');
    expect(formatModelBadge('gemini-4-carbon-low')).toBe('CARBON · LOW');
    expect(formatModelBadge('gemini-4-hydrogen-medium')).toBe('HYDROGEN · MED');
    expect(formatModelBadge('Claude Opus 5.5 (High)')).toBe('OPUS 5.5 · HIGH');
    expect(formatModelBadge('claude-sonnet-4-6-medium')).toBe('SONNET 4.6 · MED');
  });

  it('falls back gracefully on unknown or empty model strings', () => {
    expect(formatModelBadge('')).toBe('UNKNOWN');
    expect(formatModelBadge('   ')).toBe('UNKNOWN');
    expect(formatModelBadge('claude-3.7-sonnet')).toBe('CLAUDE 3.7 SONNET');
  });

  it('resolves model context window limits with substring matching and 1M fallback', () => {
    expect(MODEL_CONTEXT_LIMITS['gemini-4-neon']).toBe(1_000_000);
    expect(MODEL_CONTEXT_LIMITS['claude']).toBe(200_000);
    expect(getContextLimit('gemini-4-neon-high')).toBe(1_000_000);
    expect(getContextLimit('claude-sonnet-4')).toBe(200_000);
    expect(getContextLimit('unknown-experimental-model')).toBe(1_000_000);
  });
});

describe('parseTranscriptContent', () => {
  it('computes multi-turn realistic telemetry (warm cache, hit %, saved tokens, tok/s, top tools, subagents, model vs tool split)', () => {
    const lines = [
      JSON.stringify({
        step_index: 0,
        source: 'USER_EXPLICIT',
        type: 'USER_INPUT',
        status: 'DONE',
        created_at: '2026-12-24T11:10:00Z',
      }),
      JSON.stringify({
        step_index: 1,
        source: 'MODEL',
        type: 'PLANNER_RESPONSE',
        status: 'DONE',
        created_at: '2026-12-24T11:10:05Z',
        model: 'gemini-4-neon-medium',
        input_tokens: 40_000,
        cache_read_tokens: 0,
        output_tokens: 400,
        tool_calls: [
          { name: 'read_file' },
          { name: 'read_file' },
          { name: 'invoke_subagent' },
        ],
      }),
      JSON.stringify({
        step_index: 2,
        source: 'MODEL',
        type: 'GENERIC',
        status: 'DONE',
        created_at: '2026-12-24T11:10:09Z',
        content:
          'Created At: 2026-12-24T11:10:09Z\nCompleted At: 2026-12-24T11:10:11Z\nOutput: ok',
      }),
      JSON.stringify({
        step_index: 3,
        source: 'MODEL',
        type: 'PLANNER_RESPONSE',
        status: 'DONE',
        created_at: '2026-12-24T11:10:12Z',
        model: 'gemini-4-neon-high',
        input_tokens: 5_000,
        cache_read_tokens: 45_000,
        output_tokens: 600,
        tool_calls: [
          { name: 'edit_file' },
          { name: 'run_command' },
          { name: 'read_file' },
          { name: 'write_file' },
          { name: 'invoke_subagent' },
          { name: 'search_web' },
        ],
      }),
      JSON.stringify({
        step_index: 4,
        source: 'MODEL',
        type: 'GENERIC',
        status: 'DONE',
        created_at: '2026-12-24T11:10:18Z',
        content:
          'Created At: 2026-12-24T11:10:18Z\nCompleted At: 2026-12-24T11:10:21Z\nOutput: done',
      }),
    ].join('\n');

    // 45s after last PLANNER_RESPONSE (11:10:12Z -> 11:10:57Z)
    const nowMs = Date.parse('2026-12-24T11:10:57Z');
    const snap = parseTranscriptContent(lines, 'sess-001', nowMs);

    expect(snap.sessionId).toBe('sess-001');
    expect(snap.modelId).toBe('gemini-4-neon-high');
    expect(snap.modelBadge).toBe('NEON · HIGH');
    expect(snap.cacheState).toBe('WARM');
    expect(snap.cacheRemainingSec).toBe(255); // 300 - 45
    expect(snap.cacheReadTokens).toBe(45_000);
    expect(snap.inputTokens).toBe(5_000);
    expect(snap.outputTokens).toBe(600);
    expect(snap.cacheHitPct).toBe(90); // 45k / (5k + 45k)
    expect(snap.tokensSavedSession).toBe(45_000);
    // Session hit rate: 45k / (40k + 5k + 45k) = 45k / 90k = 50%
    expect(snap.sessionCacheHitPct).toBe(50);

    // Context window: 5k + 45k + 600 = 50,600 / 1,000,000 = 5.1%
    expect(snap.contextTokens).toBe(50_600);
    expect(snap.contextLimit).toBe(1_000_000);
    expect(snap.contextPct).toBe(5.1);
    expect(snap.compactAdvised).toBe(false);

    // Turn 1: 400 tok / 4s = 100 tok/s; Turn 2: 600 tok / 6s = 100 tok/s
    expect(snap.turnCount).toBe(2);
    expect(snap.lastTokPerSec).toBe(100);
    expect(snap.avgTokPerSec).toBe(100);

    // Model time = 4s + 6s = 10s; Tool time = 2s + 3s = 5s -> 67% / 33%
    expect(snap.modelTimePct).toBe(67);
    expect(snap.toolTimePct).toBe(33);
    expect(snap.modelTimePct + snap.toolTimePct).toBe(100);

    // Subagents & Top 5 tools
    expect(snap.subagentCount).toBe(2);
    expect(snap.topTools).toHaveLength(5);
    expect(snap.topTools[0]).toEqual({ name: 'read_file', count: 3 });
    expect(snap.topTools[1]).toEqual({ name: 'invoke_subagent', count: 2 });
    expect(snap.activityState).toBe('IDLE');
  });

  it('transitions across WARM (60s), COOLING (210s), and COLD (350s or cache_read_tokens = 0)', () => {
    const plannerTs = '2026-12-24T12:00:00Z';
    const baseMs = Date.parse(plannerTs);

    const cachedTranscript = JSON.stringify({
      step_index: 1,
      source: 'MODEL',
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      created_at: plannerTs,
      model: 'gemini-4-carbon-low',
      input_tokens: 10_000,
      cache_read_tokens: 90_000,
      output_tokens: 250,
      tool_calls: [{ name: 'read_file' }],
    });

    const warmSnap = parseTranscriptContent(cachedTranscript, 's-warm', baseMs + 60_000);
    expect(warmSnap.cacheState).toBe('WARM');
    expect(warmSnap.cacheRemainingSec).toBe(240);
    // 60s is not < 60s, so activityState is IDLE; check 20s for TOOL state too
    const activeToolSnap = parseTranscriptContent(cachedTranscript, 's-tool', baseMs + 20_000);
    expect(activeToolSnap.activityState).toBe('TOOL');

    const coolingSnap = parseTranscriptContent(cachedTranscript, 's-cool', baseMs + 210_000);
    expect(coolingSnap.cacheState).toBe('COOLING');
    expect(coolingSnap.cacheRemainingSec).toBe(90);

    const expiredSnap = parseTranscriptContent(cachedTranscript, 's-cold-ttl', baseMs + 350_000);
    expect(expiredSnap.cacheState).toBe('COLD');
    expect(expiredSnap.cacheRemainingSec).toBe(0);

    const uncachedTranscript = JSON.stringify({
      step_index: 1,
      source: 'MODEL',
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      created_at: plannerTs,
      model: 'gemini-4-hydrogen-medium',
      input_tokens: 760_000,
      cache_read_tokens: 0,
      output_tokens: 500,
      tool_calls: [],
    });

    const zeroCacheSnap = parseTranscriptContent(uncachedTranscript, 's-cold-zero', baseMs + 30_000);
    // A fresh turn with input_tokens > 0 populates the prompt cache -> WARM until TTL expires
    expect(zeroCacheSnap.cacheState).toBe('WARM');
    expect(zeroCacheSnap.cacheRemainingSec).toBe(270);
    expect(zeroCacheSnap.compactAdvised).toBe(true); // 76.1% >= 75%

    const zeroCacheExpired = parseTranscriptContent(
      uncachedTranscript,
      's-cold-zero-expired',
      baseMs + 350_000,
    );
    expect(zeroCacheExpired.cacheState).toBe('COLD');
    expect(zeroCacheExpired.cacheRemainingSec).toBe(0);
  });

  it('does not compute tok/s across a following USER_INPUT pause and merges overlapping parallel GENERIC tool intervals', () => {
    const raw = [
      JSON.stringify({
        step_index: 1,
        type: 'PLANNER_RESPONSE',
        created_at: '2026-12-24T10:00:00Z',
        model: 'gemini-4-neon-medium',
        input_tokens: 1000,
        cache_read_tokens: 5000,
        output_tokens: 400,
        tool_calls: [{ name: 'read_file' }, { name: 'read_file' }, { name: 'read_file' }, { name: 'read_file' }],
      }),
      // 4 parallel tools all running in [10:00:04Z, 10:00:06Z] -> merged wall-clock tool time = 2s (not 8s)
      ...Array.from({ length: 4 }, (_, idx) =>
        JSON.stringify({
          step_index: 2 + idx,
          type: 'GENERIC',
          created_at: '2026-12-24T10:00:04Z',
          content: 'Created At: 2026-12-24T10:00:04Z\nCompleted At: 2026-12-24T10:00:06Z\nOutput: ok',
        }),
      ),
      // Final response followed 12s later by USER_INPUT (human pause) -> tokPerSec must be null
      JSON.stringify({
        step_index: 6,
        type: 'PLANNER_RESPONSE',
        created_at: '2026-12-24T10:00:06Z',
        model: 'gemini-4-neon-medium',
        input_tokens: 500,
        cache_read_tokens: 6000,
        output_tokens: 1200,
        tool_calls: [],
      }),
      JSON.stringify({
        step_index: 7,
        type: 'USER_INPUT',
        created_at: '2026-12-24T10:00:18Z',
      }),
    ].join('\n');

    const snap = parseTranscriptContent(raw, 's-parallel', Date.parse('2026-12-24T10:00:25Z'));
    expect(snap.turns).toHaveLength(2);
    // Turn 1: 400 tok / 4s = 100 tok/s
    expect(snap.turns[0].tokPerSec).toBe(100);
    // Turn 2 (before USER_INPUT): must NOT count 12s human pause as generation time
    expect(snap.turns[1].durationSec).toBeNull();
    expect(snap.turns[1].tokPerSec).toBeNull();
    // Model time = 4s, merged parallel tool time = 2s -> 67% / 33% (would be 33% / 67% if unmerged!)
    expect(snap.modelTimePct).toBe(67);
    expect(snap.toolTimePct).toBe(33);
  });

  it('Review Focus #1: skips blank lines and truncated trailing JSONL lines mid-write without throwing', () => {
    const raw = [
      '',
      JSON.stringify({
        step_index: 0,
        source: 'USER_EXPLICIT',
        type: 'USER_INPUT',
        status: 'DONE',
        created_at: '2026-12-24T13:00:00Z',
      }),
      '   ',
      JSON.stringify({
        step_index: 1,
        source: 'MODEL',
        type: 'PLANNER_RESPONSE',
        status: 'DONE',
        created_at: '2026-12-24T13:00:04Z',
        model: 'gemini-4-neon-xhigh',
        input_tokens: 5_000,
        cache_read_tokens: 20_000,
        output_tokens: 300,
        tool_calls: [],
      }),
      '{"step_index":2,"source":"MODEL","type":"PLANNER_RESPONSE","input_tokens":99999,"trunc',
    ].join('\r\n');

    const nowMs = Date.parse('2026-12-24T13:00:14Z');
    expect(() => parseTranscriptContent(raw, 's-midwrite', nowMs)).not.toThrow();
    const snap = parseTranscriptContent(raw, 's-midwrite', nowMs);

    expect(snap.turnCount).toBe(1);
    expect(snap.modelBadge).toBe('NEON · XHIGH');
    expect(snap.cacheReadTokens).toBe(20_000);
    expect(snap.cacheState).toBe('WARM');
  });

  it('Review Focus #2: zero, negative, sub-250ms, and >180s timestamp deltas never produce NaN, Infinity, or negative tokPerSec', () => {
    const raw = [
      // Turn 1: zero delta (same timestamp as next step) -> null
      JSON.stringify({
        step_index: 1,
        type: 'PLANNER_RESPONSE',
        created_at: '2026-12-24T14:00:10Z',
        model: 'gemini-4-neon-medium',
        input_tokens: 1000,
        cache_read_tokens: 2000,
        output_tokens: 500,
      }),
      // Turn 2: at exact same timestamp (delta = 0 for Turn 1), followed by earlier timestamp (delta = -5s for Turn 2)
      JSON.stringify({
        step_index: 2,
        type: 'PLANNER_RESPONSE',
        created_at: '2026-12-24T14:00:10Z',
        model: 'gemini-4-neon-medium',
        input_tokens: 1000,
        cache_read_tokens: 2000,
        output_tokens: 500,
      }),
      // Step 3: clock skew backwards (-5s)
      JSON.stringify({
        step_index: 3,
        type: 'GENERIC',
        created_at: '2026-12-24T14:00:05Z',
        content: 'skewed step',
      }),
      // Turn 4: sub-250ms delta (0.05s -> clamped to 0.25s -> 100 / 0.25 = 400 tok/s)
      JSON.stringify({
        step_index: 4,
        type: 'PLANNER_RESPONSE',
        created_at: '2026-12-24T14:01:00.000Z',
        model: 'gemini-4-neon-medium',
        input_tokens: 1000,
        cache_read_tokens: 3000,
        output_tokens: 100,
      }),
      JSON.stringify({
        step_index: 5,
        type: 'GENERIC',
        created_at: '2026-12-24T14:01:00.050Z',
        content: 'fast tool',
      }),
      // Turn 6: > 180s gap before next user message -> null
      JSON.stringify({
        step_index: 6,
        type: 'PLANNER_RESPONSE',
        created_at: '2026-12-24T14:01:02Z',
        model: 'gemini-4-neon-medium',
        input_tokens: 1000,
        cache_read_tokens: 4000,
        output_tokens: 200,
      }),
      JSON.stringify({
        step_index: 7,
        type: 'USER_INPUT',
        created_at: '2026-12-24T14:10:00Z',
      }),
    ].join('\n');

    const nowMs = Date.parse('2026-12-24T14:10:15Z');
    const snap = parseTranscriptContent(raw, 's-deltas', nowMs);

    expect(snap.turns).toHaveLength(4);
    // Turn 1 (delta 0) -> null
    expect(snap.turns[0].durationSec).toBeNull();
    expect(snap.turns[0].tokPerSec).toBeNull();
    // Turn 2 (delta -5s) -> null
    expect(snap.turns[1].durationSec).toBeNull();
    expect(snap.turns[1].tokPerSec).toBeNull();
    // Turn 4 (delta 0.05s -> clamped to 0.25s) -> 400 tok/s
    expect(snap.turns[2].durationSec).toBe(0.25);
    expect(snap.turns[2].tokPerSec).toBe(400);
    // Turn 6 (delta 538s > 180s) -> null
    expect(snap.turns[3].durationSec).toBeNull();
    expect(snap.turns[3].tokPerSec).toBeNull();

    for (const turn of snap.turns) {
      if (turn.tokPerSec !== null) {
        expect(Number.isFinite(turn.tokPerSec)).toBe(true);
        expect(turn.tokPerSec).toBeGreaterThan(0);
      }
    }
    expect(snap.lastTokPerSec).toBe(400);
    expect(snap.avgTokPerSec).toBe(400);
    // Last step is USER_INPUT 15s ago (< 60s) -> THINKING
    expect(snap.activityState).toBe('THINKING');
  });

  it('Review Focus #3: empty or brand-new transcript returns a clean COLD snapshot with zero division errors', () => {
    const nowMs = 1_798_112_000_000;
    const snap = parseTranscriptContent('', 's-empty', nowMs);

    expect(snap.sessionId).toBe('s-empty');
    expect(snap.updatedAtMs).toBe(nowMs);
    expect(snap.modelId).toBe('');
    expect(snap.modelBadge).toBe('UNKNOWN');
    expect(snap.activityState).toBe('IDLE');
    expect(snap.cacheState).toBe('COLD');
    expect(snap.cacheRemainingSec).toBe(0);
    expect(snap.cacheReadTokens).toBe(0);
    expect(snap.inputTokens).toBe(0);
    expect(snap.outputTokens).toBe(0);
    expect(snap.cacheHitPct).toBe(0);
    expect(snap.sessionCacheHitPct).toBe(0);
    expect(snap.tokensSavedSession).toBe(0);
    expect(snap.contextTokens).toBe(0);
    expect(snap.contextLimit).toBe(1_000_000);
    expect(snap.contextPct).toBe(0);
    expect(snap.lastTokPerSec).toBeNull();
    expect(snap.avgTokPerSec).toBeNull();
    expect(snap.turnCount).toBe(0);
    expect(snap.sessionDurationSec).toBe(0);
    expect(snap.modelTimePct).toBe(100);
    expect(snap.toolTimePct).toBe(0);
    expect(snap.topTools).toEqual([]);
    expect(snap.subagentCount).toBe(0);
    expect(snap.turns).toEqual([]);
    expect(snap.compactAdvised).toBe(false);
  });

  it('caps oscilloscope turns array to the last 30 turns while preserving total turnCount', () => {
    const baseMs = Date.parse('2026-12-24T15:00:00Z');
    const entries: string[] = [];
    for (let i = 0; i < 35; i++) {
      entries.push(
        JSON.stringify({
          step_index: i * 2,
          type: 'PLANNER_RESPONSE',
          created_at: new Date(baseMs + i * 4000).toISOString(),
          model: 'gemini-4-neon-medium',
          input_tokens: 1000,
          cache_read_tokens: 5000,
          output_tokens: 200,
        }),
      );
      entries.push(
        JSON.stringify({
          step_index: i * 2 + 1,
          type: 'GENERIC',
          created_at: new Date(baseMs + i * 4000 + 2000).toISOString(),
          content: 'tool done',
        }),
      );
    }

    const snap = parseTranscriptContent(entries.join('\n'), 's-many', baseMs + 35 * 4000 + 10_000);
    expect(snap.turnCount).toBe(35);
    expect(snap.turns).toHaveLength(30);
    expect(snap.turns[0].stepIndex).toBe(10); // turn index 5 -> step_index 10
    expect(snap.turns[29].stepIndex).toBe(68); // turn index 34 -> step_index 68
  });
});
