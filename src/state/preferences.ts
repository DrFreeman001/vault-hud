import fs from 'node:fs';
import path from 'node:path';
import type { HudPreferences, LangCode, ThemeMode } from '../types.js';

export const DEFAULT_PREFERENCES: HudPreferences = {
  theme: 'green',
  lang: 'fr',
  scanlines: true,
  selectedSessionId: null,
  pinned: true,
};

const VALID_THEMES: ReadonlySet<ThemeMode> = new Set(['green', 'amber']);
const VALID_LANGS: ReadonlySet<LangCode> = new Set(['fr', 'en']);

function sanitizePreferences(raw: unknown, base: HudPreferences): HudPreferences {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { ...base };
  }

  const obj = raw as Record<string, unknown>;

  const theme: ThemeMode =
    typeof obj.theme === 'string' && VALID_THEMES.has(obj.theme as ThemeMode)
      ? (obj.theme as ThemeMode)
      : base.theme;

  const lang: LangCode =
    typeof obj.lang === 'string' && VALID_LANGS.has(obj.lang as LangCode)
      ? (obj.lang as LangCode)
      : base.lang;

  const scanlines: boolean =
    typeof obj.scanlines === 'boolean' ? obj.scanlines : base.scanlines;

  const pinned: boolean = typeof obj.pinned === 'boolean' ? obj.pinned : base.pinned;

  const selectedSessionId: string | null =
    obj.selectedSessionId === null || typeof obj.selectedSessionId === 'string'
      ? obj.selectedSessionId
      : base.selectedSessionId;

  return {
    theme,
    lang,
    scanlines,
    selectedSessionId,
    pinned,
  };
}

function prefsEqual(a: HudPreferences, b: HudPreferences): boolean {
  return (
    a.theme === b.theme &&
    a.lang === b.lang &&
    a.scanlines === b.scanlines &&
    a.selectedSessionId === b.selectedSessionId &&
    a.pinned === b.pinned
  );
}

export class PreferencesStore {
  private readonly dataDir: string;
  private readonly filePath: string;
  private prefs: HudPreferences;
  private lastRaw: string | null = null;
  private readonly listeners = new Set<(prefs: HudPreferences) => void>();

  constructor(dataDir: string) {
    this.dataDir = dataDir;
    this.filePath = path.join(dataDir, 'preferences.json');
    this.prefs = this.load();
  }

  get(): HudPreferences {
    this.reloadIfChanged();
    return { ...this.prefs };
  }

  reloadIfChanged(): boolean {
    let raw: string;
    try {
      raw = fs.readFileSync(this.filePath, 'utf8');
    } catch {
      return false;
    }

    if (raw === this.lastRaw) {
      return false;
    }

    this.lastRaw = raw;
    try {
      const parsed: unknown = JSON.parse(raw);
      const next = sanitizePreferences(parsed, DEFAULT_PREFERENCES);
      if (!prefsEqual(this.prefs, next)) {
        this.prefs = next;
        for (const cb of this.listeners) {
          cb({ ...next });
        }
        return true;
      }
    } catch {
      // Ignore transient partial/corrupt JSON reads from another process
    }
    return false;
  }

  update(patch: Partial<HudPreferences>): HudPreferences {
    this.reloadIfChanged();
    const next = sanitizePreferences(patch, this.prefs);
    this.prefs = next;
    this.writeAtomically(next);

    for (const cb of this.listeners) {
      cb({ ...next });
    }

    return { ...next };
  }

  onChange(cb: (prefs: HudPreferences) => void): () => void {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  }

  private load(): HudPreferences {
    try {
      const raw = fs.readFileSync(this.filePath, 'utf8');
      this.lastRaw = raw;
      const parsed: unknown = JSON.parse(raw);
      return sanitizePreferences(parsed, DEFAULT_PREFERENCES);
    } catch {
      this.lastRaw = null;
      return { ...DEFAULT_PREFERENCES };
    }
  }

  private writeAtomically(prefs: HudPreferences): void {
    fs.mkdirSync(this.dataDir, { recursive: true });
    const payload = JSON.stringify(prefs, null, 2);
    const tmpPath = `${this.filePath}.tmp`;

    try {
      fs.writeFileSync(tmpPath, payload, 'utf8');
      fs.renameSync(tmpPath, this.filePath);
    } catch {
      try {
        fs.rmSync(tmpPath, { force: true });
      } catch {
        // Ignore cleanup errors on fallback.
      }
      fs.writeFileSync(this.filePath, payload, 'utf8');
    }
    this.lastRaw = payload;
  }
}
