import fs from 'node:fs';
import path from 'node:path';
import type { SessionInfo, TelemetrySnapshot } from '../types.js';
import { inspectTranscriptMeta, parseTranscriptContent } from './parser.js';

interface DiscoveredSession {
  id: string;
  transcriptPath: string;
  mtimeMs: number;
  size: number;
}

interface CachedTranscriptMeta {
  mtimeMs: number;
  size: number;
  modelBadge: string;
  turns: number;
  isSubagentSystemTranscript: boolean;
  spawnedSubagentIds: string[];
}

interface ActiveRawCache {
  transcriptPath: string;
  mtimeMs: number;
  size: number;
  raw: string;
}

const DISCOVER_MEMO_MS = 100;

export class SessionWatcher {
  private readonly brainDir: string;
  private readonly pollIntervalMs: number;
  private readonly cache = new Map<string, CachedTranscriptMeta>();
  private activeRawCache: ActiveRawCache | null = null;
  private readonly listeners = new Set<() => void>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private lastFingerprint = '';
  private lastDiscoverAtMs = 0;
  private lastDiscovered: DiscoveredSession[] = [];

  constructor(brainDir: string, pollIntervalMs = 1500) {
    this.brainDir = brainDir;
    this.pollIntervalMs = pollIntervalMs;
  }

  listSessions(
    limit = 15,
    options: { includeSubagents?: boolean } = {},
  ): SessionInfo[] {
    if (limit <= 0) {
      return [];
    }

    const discovered = this.discoverSessions();
    const { metaByPath, spawnedIds } = this.collectMetadata(discovered);

    const mapped: SessionInfo[] = discovered.map((entry) => {
      const meta = metaByPath.get(entry.transcriptPath)!;
      const isSubagent =
        spawnedIds.has(entry.id) || meta.isSubagentSystemTranscript;
      return {
        id: entry.id,
        transcriptPath: entry.transcriptPath,
        updatedAtMs: entry.mtimeMs,
        modelBadge: meta.modelBadge,
        turns: meta.turns,
        isSubagent,
      };
    });

    if (options.includeSubagents) {
      return mapped.slice(0, limit);
    }

    const primary = mapped.filter((s) => !s.isSubagent);
    const result = primary.length > 0 ? primary : mapped;
    return result.slice(0, limit);
  }

  getSnapshot(selectedSessionId: string | null, nowMs?: number): TelemetrySnapshot {
    const discovered = this.discoverSessions();
    if (discovered.length === 0) {
      return parseTranscriptContent('', 'none', nowMs);
    }

    const { metaByPath, spawnedIds } = this.collectMetadata(discovered);
    const isSubagent = (entry: DiscoveredSession): boolean => {
      const meta = metaByPath.get(entry.transcriptPath);
      return spawnedIds.has(entry.id) || Boolean(meta?.isSubagentSystemTranscript);
    };

    const primaryFallback =
      discovered.find((entry) => !isSubagent(entry)) ?? discovered[0];

    const target =
      selectedSessionId !== null && selectedSessionId.length > 0
        ? discovered.find((s) => s.id === selectedSessionId) ?? primaryFallback
        : primaryFallback;

    const raw = this.readActiveRaw(target);
    return parseTranscriptContent(raw, target.id, nowMs);
  }

  onUpdate(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  }

  start(): void {
    if (this.timer !== null) {
      return;
    }

    this.lastFingerprint = this.buildFingerprint(this.discoverSessions(true));
    this.timer = setInterval(() => {
      const sessions = this.discoverSessions(true);
      const fp = this.buildFingerprint(sessions);
      if (fp !== this.lastFingerprint) {
        this.lastFingerprint = fp;
        for (const cb of this.listeners) {
          cb();
        }
      }
    }, this.pollIntervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private discoverSessions(force = false): DiscoveredSession[] {
    const now = Date.now();
    if (!force && this.lastDiscoverAtMs > 0 && now - this.lastDiscoverAtMs < DISCOVER_MEMO_MS) {
      return this.lastDiscovered;
    }

    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(this.brainDir, { withFileTypes: true });
    } catch {
      this.lastDiscovered = [];
      this.lastDiscoverAtMs = now;
      this.cache.clear();
      this.activeRawCache = null;
      return [];
    }

    const sessions: DiscoveredSession[] = [];
    const seenPaths = new Set<string>();

    for (const entry of entries) {
      if (!entry.isDirectory()) {
        continue;
      }

      const transcriptPath = path.join(
        this.brainDir,
        entry.name,
        '.system_generated',
        'logs',
        'transcript.jsonl',
      );

      try {
        const stat = fs.statSync(transcriptPath);
        if (!stat.isFile()) {
          continue;
        }
        seenPaths.add(transcriptPath);
        sessions.push({
          id: entry.name,
          transcriptPath,
          mtimeMs: stat.mtimeMs,
          size: stat.size,
        });
      } catch {
        // Missing or unreadable transcript.jsonl; skip safely.
      }
    }

    // Prune stale cache entries for deleted sessions so memory never leaks
    for (const cachedPath of this.cache.keys()) {
      if (!seenPaths.has(cachedPath)) {
        this.cache.delete(cachedPath);
      }
    }
    if (this.activeRawCache && !seenPaths.has(this.activeRawCache.transcriptPath)) {
      this.activeRawCache = null;
    }

    sessions.sort((a, b) => b.mtimeMs - a.mtimeMs || a.id.localeCompare(b.id));
    this.lastDiscovered = sessions;
    this.lastDiscoverAtMs = now;
    return sessions;
  }

  private collectMetadata(discovered: DiscoveredSession[]): {
    metaByPath: Map<string, CachedTranscriptMeta>;
    spawnedIds: Set<string>;
  } {
    const metaByPath = new Map<string, CachedTranscriptMeta>();
    const spawnedIds = new Set<string>();

    for (const entry of discovered) {
      const meta = this.getOrReadMeta(entry);
      metaByPath.set(entry.transcriptPath, meta);
      for (const childId of meta.spawnedSubagentIds) {
        spawnedIds.add(childId);
      }
    }

    return { metaByPath, spawnedIds };
  }

  private getOrReadMeta(entry: DiscoveredSession): CachedTranscriptMeta {
    const existing = this.cache.get(entry.transcriptPath);
    if (
      existing &&
      existing.mtimeMs === entry.mtimeMs &&
      existing.size === entry.size
    ) {
      return existing;
    }

    let raw = '';
    try {
      raw = fs.readFileSync(entry.transcriptPath, 'utf8');
    } catch {
      raw = '';
    }

    const inspected = inspectTranscriptMeta(raw);
    const updated: CachedTranscriptMeta = {
      mtimeMs: entry.mtimeMs,
      size: entry.size,
      modelBadge: inspected.modelBadge,
      turns: inspected.turns,
      isSubagentSystemTranscript: inspected.isSubagentSystemTranscript,
      spawnedSubagentIds: inspected.spawnedSubagentIds,
    };
    this.cache.set(entry.transcriptPath, updated);
    return updated;
  }

  private readActiveRaw(entry: DiscoveredSession): string {
    if (
      this.activeRawCache &&
      this.activeRawCache.transcriptPath === entry.transcriptPath &&
      this.activeRawCache.mtimeMs === entry.mtimeMs &&
      this.activeRawCache.size === entry.size
    ) {
      return this.activeRawCache.raw;
    }

    let raw = '';
    try {
      raw = fs.readFileSync(entry.transcriptPath, 'utf8');
    } catch {
      raw = '';
    }

    this.activeRawCache = {
      transcriptPath: entry.transcriptPath,
      mtimeMs: entry.mtimeMs,
      size: entry.size,
      raw,
    };
    return raw;
  }

  private buildFingerprint(sessions: DiscoveredSession[]): string {
    return sessions.map((s) => `${s.id}:${s.mtimeMs}:${s.size}`).join('|');
  }
}
