import type {
  ActivityState,
  CacheState,
  TelemetrySnapshot,
  ToolStat,
  TurnMetrics,
} from '../types.js';

export const CACHE_TTL_SEC = 300;
export const CACHE_COOLING_THRESHOLD_SEC = 180;
export const MAX_TURN_DURATION_SEC = 180;
export const MIN_TURN_DURATION_SEC = 0.25;
export const ACTIVITY_ACTIVE_WINDOW_SEC = 60;
export const MAX_OSCILLOSCOPE_TURNS = 30;

export const MODEL_CONTEXT_LIMITS: Record<string, number> = {
  'gemini-4-neon': 1_000_000,
  'gemini-4-carbon': 1_000_000,
  'gemini-4-hydrogen': 1_000_000,
  'gemini-4-helium': 1_000_000,
  'gemini-2.5-pro': 1_000_000,
  'gemini-2.5-flash': 1_000_000,
  claude: 200_000,
};

const DEFAULT_CONTEXT_LIMIT = 1_000_000;

const KNOWN_FAMILIES = ['neon', 'carbon', 'hydrogen', 'helium', 'orchestrator'] as const;
const CLAUDE_FAMILIES = ['opus', 'sonnet', 'haiku'] as const;

const EFFORT_LABELS: Record<string, string> = {
  xhigh: 'XHIGH',
  high: 'HIGH',
  medium: 'MED',
  med: 'MED',
  low: 'LOW',
};

export interface TranscriptMeta {
  modelBadge: string;
  turns: number;
  hasUserInput: boolean;
  isSubagentSystemTranscript: boolean;
  spawnedSubagentIds: string[];
}

export function getContextLimit(modelId: string): number {
  const normalized = (modelId || '').trim().toLowerCase();
  if (!normalized) {
    return DEFAULT_CONTEXT_LIMIT;
  }
  for (const [pattern, limit] of Object.entries(MODEL_CONTEXT_LIMITS)) {
    if (normalized.includes(pattern.toLowerCase())) {
      return limit;
    }
  }
  return DEFAULT_CONTEXT_LIMIT;
}

export function formatModelBadge(modelId: string): string {
  const trimmed = (modelId || '').trim();
  if (!trimmed) {
    return 'UNKNOWN';
  }

  const tokens = trimmed
    .toLowerCase()
    .split(/[-_\s()/[\]:]+/)
    .filter(Boolean);

  const family = KNOWN_FAMILIES.find((fam) => tokens.includes(fam));
  let effort: string | undefined;
  for (const tok of tokens) {
    if (EFFORT_LABELS[tok]) {
      effort = EFFORT_LABELS[tok];
    }
  }

  if (family && effort) {
    return `${family.toUpperCase()} · ${effort}`;
  }
  if (family) {
    return family.toUpperCase();
  }

  if (effort) {
    const claudeFam = CLAUDE_FAMILIES.find((fam) => tokens.includes(fam));
    if (claudeFam) {
      const famIdx = tokens.indexOf(claudeFam);
      let version = '';
      const nextTok = tokens[famIdx + 1];
      if (nextTok && /^\d+(?:\.\d+)?$/.test(nextTok)) {
        const nextNext = tokens[famIdx + 2];
        if (!nextTok.includes('.') && nextNext && /^\d{1,2}$/.test(nextNext)) {
          version = `${nextTok}.${nextNext}`;
        } else {
          version = nextTok;
        }
      }
      const badge = version
        ? `${claudeFam.toUpperCase()} ${version} · ${effort}`
        : `${claudeFam.toUpperCase()} · ${effort}`;
      return badge.length > 20 ? badge.slice(0, 20).trimEnd() : badge;
    }
  }

  const cleaned = trimmed
    .replace(/[-_/]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase();

  if (!cleaned) {
    return 'UNKNOWN';
  }
  return cleaned.length > 20 ? cleaned.slice(0, 20).trimEnd() : cleaned;
}

interface ParsedRawStep {
  stepIndex: number;
  source: string;
  type: string;
  status: string;
  timestampMs: number | null;
  model: string;
  inputTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
  toolNames: string[];
  rawToolCallCount: number;
  content: string;
}

function parseTimestampMs(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return value;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const parsed = Date.parse(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function safeNonNegativeNumber(value: unknown): number {
  const num = Number(value);
  return Number.isFinite(num) && num > 0 ? num : 0;
}

interface TimeInterval {
  startMs: number;
  endMs: number;
}

function extractGenericContentIntervalMs(content: string): TimeInterval | null {
  if (!content) return null;
  const createdMatch = /Created At:\s*([^\r\n]+)/i.exec(content);
  const completedMatch = /Completed At:\s*([^\r\n]+)/i.exec(content);
  if (!createdMatch || !completedMatch) return null;

  const startMs = parseTimestampMs(createdMatch[1]);
  const endMs = parseTimestampMs(completedMatch[1]);
  if (startMs === null || endMs === null) return null;

  const deltaSec = (endMs - startMs) / 1000;
  if (!Number.isFinite(deltaSec) || deltaSec < 0 || deltaSec > 600) {
    return null;
  }
  return { startMs, endMs };
}

function mergeIntervalsDurationSec(intervals: TimeInterval[]): number {
  if (intervals.length === 0) return 0;
  const sorted = [...intervals].sort((a, b) => a.startMs - b.startMs);
  let curStart = sorted[0].startMs;
  let curEnd = sorted[0].endMs;
  let totalMs = 0;

  for (let i = 1; i < sorted.length; i++) {
    const next = sorted[i];
    if (next.startMs <= curEnd) {
      if (next.endMs > curEnd) {
        curEnd = next.endMs;
      }
    } else {
      totalMs += curEnd - curStart;
      curStart = next.startMs;
      curEnd = next.endMs;
    }
  }
  totalMs += curEnd - curStart;
  return totalMs / 1000;
}

const SUBAGENT_SPAWN_RE =
  /Created the following subagent:\s*\{[\s\S]*?"conversationId"\s*:\s*"([0-9a-fA-F-]{36})"/g;
const SUBAGENT_SYSTEM_MSG_RE =
  /\[Message\]\s+timestamp=[^\r\n]+\bsender=[0-9a-fA-F-]{36}\b/;

export function inspectTranscriptMeta(raw: string): TranscriptMeta {
  let latestModel = '';
  let turns = 0;
  let hasUserInput = false;
  let hasSubagentSystemMsg = false;
  const spawnedSet = new Set<string>();

  if (typeof raw === 'string' && raw.length > 0) {
    const lines = raw.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line) continue;

      let obj: Record<string, unknown>;
      try {
        const parsed: unknown = JSON.parse(line);
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
          continue;
        }
        obj = parsed as Record<string, unknown>;
      } catch {
        continue;
      }

      const type = typeof obj.type === 'string' ? obj.type : '';
      if (type === 'USER_INPUT') {
        hasUserInput = true;
      } else if (type === 'PLANNER_RESPONSE') {
        turns += 1;
        if (typeof obj.model === 'string' && obj.model.trim().length > 0) {
          latestModel = obj.model.trim();
        }
      } else if (type === 'SYSTEM_MESSAGE') {
        const content = typeof obj.content === 'string' ? obj.content : '';
        if (!hasSubagentSystemMsg && SUBAGENT_SYSTEM_MSG_RE.test(content)) {
          hasSubagentSystemMsg = true;
        }
      } else if (type === 'GENERIC') {
        const content = typeof obj.content === 'string' ? obj.content : '';
        if (content.includes('Created the following subagent:')) {
          SUBAGENT_SPAWN_RE.lastIndex = 0;
          let match: RegExpExecArray | null;
          while ((match = SUBAGENT_SPAWN_RE.exec(content)) !== null) {
            if (match[1]) {
              spawnedSet.add(match[1]);
            }
          }
        }
      }
    }
  }

  return {
    modelBadge: formatModelBadge(latestModel),
    turns,
    hasUserInput,
    isSubagentSystemTranscript: !hasUserInput && hasSubagentSystemMsg,
    spawnedSubagentIds: Array.from(spawnedSet),
  };
}

export function parseTranscriptContent(
  raw: string,
  sessionId: string,
  nowMs: number = Date.now(),
): TelemetrySnapshot {
  const steps: ParsedRawStep[] = [];

  if (typeof raw === 'string' && raw.length > 0) {
    const lines = raw.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line) continue;

      let obj: Record<string, unknown>;
      try {
        const parsed: unknown = JSON.parse(line);
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
          continue;
        }
        obj = parsed as Record<string, unknown>;
      } catch {
        // Mid-write truncated or malformed JSONL line: skip safely without throwing.
        continue;
      }

      const rawTools = Array.isArray(obj.tool_calls) ? obj.tool_calls : [];
      const toolNames: string[] = [];
      for (const tc of rawTools) {
        if (tc && typeof tc === 'object' && !Array.isArray(tc)) {
          const name = (tc as Record<string, unknown>).name;
          if (typeof name === 'string' && name.trim().length > 0) {
            toolNames.push(name.trim());
          }
        }
      }

      const stepIndex =
        typeof obj.step_index === 'number' && Number.isFinite(obj.step_index)
          ? obj.step_index
          : steps.length;

      steps.push({
        stepIndex,
        source: typeof obj.source === 'string' ? obj.source : '',
        type: typeof obj.type === 'string' ? obj.type : '',
        status: typeof obj.status === 'string' ? obj.status : '',
        timestampMs: parseTimestampMs(obj.created_at ?? obj.timestamp),
        model: typeof obj.model === 'string' ? obj.model.trim() : '',
        inputTokens: safeNonNegativeNumber(obj.input_tokens),
        cacheReadTokens: safeNonNegativeNumber(obj.cache_read_tokens),
        outputTokens: safeNonNegativeNumber(obj.output_tokens),
        toolNames,
        rawToolCallCount: rawTools.length,
        content: typeof obj.content === 'string' ? obj.content : '',
      });
    }
  }

  let latestModelId = '';
  let totalInputTokens = 0;
  let totalCacheReadTokens = 0;
  let subagentCount = 0;
  const toolCounts = new Map<string, number>();
  const allTurns: TurnMetrics[] = [];

  let totalModelSec = 0;
  let totalToolSec = 0;
  let pendingGenericIntervals: TimeInterval[] = [];

  const flushGenericIntervals = () => {
    if (pendingGenericIntervals.length > 0) {
      totalToolSec += mergeIntervalsDurationSec(pendingGenericIntervals);
      pendingGenericIntervals = [];
    }
  };

  let firstStepMs: number | null = null;
  let lastStepMs: number | null = null;

  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    if (step.timestampMs !== null) {
      if (firstStepMs === null || step.timestampMs < firstStepMs) {
        firstStepMs = step.timestampMs;
      }
      if (lastStepMs === null || step.timestampMs > lastStepMs) {
        lastStepMs = step.timestampMs;
      }
    }

    if (step.type !== 'GENERIC') {
      flushGenericIntervals();
    }

    if (step.type === 'PLANNER_RESPONSE') {
      if (step.model) {
        latestModelId = step.model;
      }

      const { inputTokens, cacheReadTokens, outputTokens } = step;
      const totalPrompt = inputTokens + cacheReadTokens;
      const cacheHitPct =
        totalPrompt > 0 ? Math.round((cacheReadTokens / totalPrompt) * 1000) / 10 : 0;
      const contextTokens = totalPrompt + outputTokens;

      totalInputTokens += inputTokens;
      totalCacheReadTokens += cacheReadTokens;

      for (const toolName of step.toolNames) {
        toolCounts.set(toolName, (toolCounts.get(toolName) ?? 0) + 1);
        if (toolName === 'invoke_subagent') {
          subagentCount += 1;
        }
      }

      let durationSec: number | null = null;
      let tokPerSec: number | null = null;

      const nextStep = i + 1 < steps.length ? steps[i + 1] : undefined;
      if (
        step.timestampMs !== null &&
        nextStep &&
        nextStep.type !== 'USER_INPUT' &&
        nextStep.timestampMs !== null
      ) {
        const rawDeltaSec = (nextStep.timestampMs - step.timestampMs) / 1000;
        if (
          Number.isFinite(rawDeltaSec) &&
          rawDeltaSec > 0 &&
          rawDeltaSec <= MAX_TURN_DURATION_SEC
        ) {
          durationSec =
            rawDeltaSec < MIN_TURN_DURATION_SEC
              ? MIN_TURN_DURATION_SEC
              : Math.round(rawDeltaSec * 1000) / 1000;

          if (outputTokens > 0) {
            tokPerSec = Math.round((outputTokens / durationSec) * 10) / 10;
          }

          totalModelSec += durationSec;
        }
      }

      allTurns.push({
        stepIndex: step.stepIndex,
        timestampMs: step.timestampMs ?? 0,
        model: step.model || latestModelId,
        inputTokens,
        cacheReadTokens,
        outputTokens,
        cacheHitPct,
        contextTokens,
        durationSec,
        tokPerSec,
        toolCount: Math.max(step.toolNames.length, step.rawToolCallCount),
      });
    } else if (step.type === 'GENERIC') {
      const contentInterval = extractGenericContentIntervalMs(step.content);
      if (contentInterval !== null) {
        if (contentInterval.endMs > contentInterval.startMs) {
          pendingGenericIntervals.push(contentInterval);
        }
      } else if (step.timestampMs !== null && i + 1 < steps.length) {
        const nextStep = steps[i + 1];
        if (
          (nextStep.type === 'GENERIC' || nextStep.type === 'PLANNER_RESPONSE') &&
          nextStep.timestampMs !== null
        ) {
          const deltaSec = (nextStep.timestampMs - step.timestampMs) / 1000;
          if (Number.isFinite(deltaSec) && deltaSec > 0 && deltaSec <= MAX_TURN_DURATION_SEC) {
            pendingGenericIntervals.push({
              startMs: step.timestampMs,
              endMs: nextStep.timestampMs,
            });
          }
        }
      }
    }
  }

  flushGenericIntervals();

  const lastTurn = allTurns.length > 0 ? allTurns[allTurns.length - 1] : undefined;
  const lastPlannerMs =
    lastTurn && lastTurn.timestampMs > 0 ? lastTurn.timestampMs : null;
  const lastCacheReadTokens = lastTurn ? lastTurn.cacheReadTokens : 0;
  const lastInputTokens = lastTurn ? lastTurn.inputTokens : 0;
  const lastOutputTokens = lastTurn ? lastTurn.outputTokens : 0;
  const lastCacheHitPct = lastTurn ? lastTurn.cacheHitPct : 0;
  const contextTokens = lastTurn ? lastTurn.contextTokens : 0;

  const contextLimit = getContextLimit(latestModelId);
  const contextPct =
    contextLimit > 0 ? Math.round((contextTokens / contextLimit) * 1000) / 10 : 0;

  const totalSessionPrompt = totalInputTokens + totalCacheReadTokens;
  const sessionCacheHitPct =
    totalSessionPrompt > 0
      ? Math.round((totalCacheReadTokens / totalSessionPrompt) * 1000) / 10
      : 0;

  const hasPromptContext =
    lastPlannerMs !== null && lastInputTokens + lastCacheReadTokens > 0;
  const elapsedSec =
    lastPlannerMs !== null ? Math.max(0, Math.floor((nowMs - lastPlannerMs) / 1000)) : 9999;
  const cacheRemainingSec = hasPromptContext
    ? Math.max(0, CACHE_TTL_SEC - elapsedSec)
    : 0;

  let cacheState: CacheState;
  if (!hasPromptContext || elapsedSec >= CACHE_TTL_SEC) {
    cacheState = 'COLD';
  } else if (elapsedSec >= CACHE_COOLING_THRESHOLD_SEC) {
    cacheState = 'COOLING';
  } else {
    cacheState = 'WARM';
  }

  let activityState: ActivityState = 'IDLE';
  const lastStep = steps.length > 0 ? steps[steps.length - 1] : undefined;
  if (lastStep && lastStep.timestampMs !== null) {
    const stepAgeSec = Math.max(0, (nowMs - lastStep.timestampMs) / 1000);
    if (stepAgeSec < ACTIVITY_ACTIVE_WINDOW_SEC) {
      if (lastStep.type === 'USER_INPUT') {
        activityState = 'THINKING';
      } else if (
        lastStep.type === 'PLANNER_RESPONSE' &&
        Math.max(lastStep.toolNames.length, lastStep.rawToolCallCount) > 0
      ) {
        activityState = 'TOOL';
      }
    }
  }

  const turnsWithThroughput = allTurns.filter((t) => t.tokPerSec !== null);
  const lastTokPerSec =
    turnsWithThroughput.length > 0
      ? turnsWithThroughput[turnsWithThroughput.length - 1].tokPerSec
      : null;
  const avgTokPerSec =
    turnsWithThroughput.length > 0
      ? Math.round(
          (turnsWithThroughput.reduce((acc, t) => acc + (t.tokPerSec ?? 0), 0) /
            turnsWithThroughput.length) *
            10,
        ) / 10
      : null;

  let modelTimePct = 100;
  let toolTimePct = 0;
  if (totalToolSec > 0) {
    const combinedSec = totalModelSec + totalToolSec;
    modelTimePct = Math.round((totalModelSec / combinedSec) * 100);
    toolTimePct = 100 - modelTimePct;
  }

  const topTools: ToolStat[] = Array.from(toolCounts.entries())
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
    .slice(0, 5);

  const sessionDurationSec =
    firstStepMs !== null && lastStepMs !== null && lastStepMs > firstStepMs
      ? Math.round((lastStepMs - firstStepMs) / 1000)
      : 0;

  return {
    sessionId,
    updatedAtMs: lastStepMs ?? nowMs,
    modelId: latestModelId,
    modelBadge: formatModelBadge(latestModelId),
    activityState,
    cacheState,
    cacheRemainingSec,
    cacheReadTokens: lastCacheReadTokens,
    inputTokens: lastInputTokens,
    outputTokens: lastOutputTokens,
    cacheHitPct: lastCacheHitPct,
    sessionCacheHitPct,
    tokensSavedSession: totalCacheReadTokens,
    contextTokens,
    contextLimit,
    contextPct,
    lastTokPerSec,
    avgTokPerSec,
    turnCount: allTurns.length,
    sessionDurationSec,
    modelTimePct,
    toolTimePct,
    topTools,
    subagentCount,
    turns: allTurns.slice(-MAX_OSCILLOSCOPE_TURNS),
    compactAdvised: contextPct >= 75,
  };
}
