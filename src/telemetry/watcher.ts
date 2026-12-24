import fs from 'node:fs';
import path from 'node:path';
import type { SessionInfo, TelemetrySnapshot } from '../types.js';
import { parseTranscriptContent } from './parser.js';

interface DiscoveredSession {
  id: string;
  transcriptPath: string;
  mtimeMs: number;
  size: number;
}

interface CachedTranscript {
  mtimeMs: number;
  size: number;
  raw: string;
  modelBadge: string;
  turns: number;
}

export class SessionWatcher {
  private readonly brainDir: string;
  private readonly pollIntervalMs: number;
  private readonly cache = new Map<string, CachedTranscript>();
  private readonly listeners = new Set<() => void>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private lastFingerprint = '';

  constructor(brainDir: string, pollIntervalMs = 1500) {
    this.brainDir = brainDir;
    this.pollIntervalMs = pollIntervalMs;
  }

  listSessions(limit = 15): SessionInfo[] {
    if (limit <= 0) {
      return [];
    }

    const discovered = this.discoverSessions().slice(0, limit);
    return discovered.map((entry) => {
      const cached = this.getOrReadCached(entry);
      return {
        id: entry.id,
        transcriptPath: entry.transcriptPath,
        updatedAtMs: entry.mtimeMs,
        modelBadge: cached.modelBadge,
        turns: cached.turns,
      };
    });
  }

  getSnapshot(selectedSessionId: string | null, nowMs?: number): TelemetrySnapshot {
    const discovered = this.discoverSessions();
    if (discovered.length === 0) {
      return parseTranscriptContent('', 'none', nowMs);
    }

    const target =
      selectedSessionId !== null && selectedSessionId.length > 0
        ? discovered.find((s) => s.id === selectedSessionId) ?? discovered[0]
        : discovered[0];

    const cached = this.getOrReadCached(target);
    return parseTranscriptContent(cached.raw, target.id, nowMs);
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

    this.lastFingerprint = this.buildFingerprint(this.discoverSessions());
    this.timer = setInterval(() => {
      const sessions = this.discoverSessions();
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

  private discoverSessions(): DiscoveredSession[] {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(this.brainDir, { withFileTypes: true });
    } catch {
      return [];
    }

    const sessions: DiscoveredSession[] = [];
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

    sessions.sort((a, b) => b.mtimeMs - a.mtimeMs || a.id.localeCompare(b.id));
    return sessions;
  }

  private getOrReadCached(entry: DiscoveredSession): CachedTranscript {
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

    const snapshot = parseTranscriptContent(raw, entry.id);
    const updated: CachedTranscript = {
      mtimeMs: entry.mtimeMs,
      size: entry.size,
      raw,
      modelBadge: snapshot.modelBadge,
      turns: snapshot.turnCount,
    };
    this.cache.set(entry.transcriptPath, updated);
    return updated;
  }

  private buildFingerprint(sessions: DiscoveredSession[]): string {
    return sessions.map((s) => `${s.id}:${s.mtimeMs}:${s.size}`).join('|');
  }
}
