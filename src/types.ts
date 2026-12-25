export type ThemeMode = 'green' | 'amber';
export type LangCode = 'fr' | 'en';
export type CacheState = 'WARM' | 'COOLING' | 'COLD';
export type ActivityState = 'IDLE' | 'THINKING' | 'TOOL';

export interface TurnMetrics {
  stepIndex: number;
  timestampMs: number;
  model: string;
  inputTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
  cacheHitPct: number;
  contextTokens: number;
  durationSec: number | null;
  tokPerSec: number | null;
  toolCount: number;
}

export interface ToolStat {
  name: string;
  count: number;
}

export interface SessionInfo {
  id: string;
  transcriptPath: string;
  updatedAtMs: number;
  modelBadge: string;
  turns: number;
  isSubagent?: boolean;
}

export interface TelemetrySnapshot {
  sessionId: string;
  updatedAtMs: number;
  modelId: string;
  modelBadge: string;
  activityState: ActivityState;
  cacheState: CacheState;
  cacheRemainingSec: number;
  cacheReadTokens: number;
  inputTokens: number;
  outputTokens: number;
  cacheHitPct: number;
  sessionCacheHitPct: number;
  tokensSavedSession: number;
  contextTokens: number;
  contextLimit: number;
  contextPct: number;
  lastTokPerSec: number | null;
  avgTokPerSec: number | null;
  turnCount: number;
  sessionDurationSec: number;
  modelTimePct: number;
  toolTimePct: number;
  topTools: ToolStat[];
  subagentCount: number;
  turns: TurnMetrics[];
  compactAdvised: boolean;
}

export interface HudPreferences {
  theme: ThemeMode;
  lang: LangCode;
  scanlines: boolean;
  selectedSessionId: string | null;
  pinned: boolean;
}
