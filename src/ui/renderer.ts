import { t } from '../i18n.js';
import type {
  ActivityState,
  CacheState,
  HudPreferences,
  LangCode,
  SessionInfo,
  TelemetrySnapshot,
  TurnMetrics,
} from '../types.js';

export interface UiHandlers {
  onToggleTheme: () => void;
  onToggleLang: () => void;
  onToggleScanlines: () => void;
  onSelectSession: (id: string | null) => void;
  onLaunchBar?: () => void;
}

export function formatTokens(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0';
  if (n >= 999_950) {
    return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  }
  if (n >= 1_000) {
    return `${(n / 1_000).toFixed(1).replace(/\.0$/, '')}k`;
  }
  return `${Math.round(n)}`;
}

export function formatCountdown(sec: number): string {
  const clamped = Math.max(0, Math.floor(Number.isFinite(sec) ? sec : 0));
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function formatDuration(sec: number): string {
  const clamped = Math.max(0, Math.floor(Number.isFinite(sec) ? sec : 0));
  if (clamped < 60) {
    return `${clamped}s`;
  }
  if (clamped < 3600) {
    return `${Math.floor(clamped / 60)}m`;
  }
  const hours = Math.floor(clamped / 3600);
  const mins = Math.floor((clamped % 3600) / 60);
  return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
}

export function createEmptySnapshot(): TelemetrySnapshot {
  return {
    sessionId: '',
    updatedAtMs: Date.now(),
    modelId: '',
    modelBadge: 'STANDBY',
    activityState: 'IDLE',
    cacheState: 'COLD',
    cacheRemainingSec: 0,
    cacheReadTokens: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheHitPct: 0,
    sessionCacheHitPct: 0,
    tokensSavedSession: 0,
    contextTokens: 0,
    contextLimit: 200_000,
    contextPct: 0,
    lastTokPerSec: null,
    avgTokPerSec: null,
    turnCount: 0,
    sessionDurationSec: 0,
    modelTimePct: 0,
    toolTimePct: 0,
    topTools: [],
    subagentCount: 0,
    turns: [],
    compactAdvised: false,
  };
}

export function createDefaultPrefs(): HudPreferences {
  return {
    theme: 'green',
    lang: 'en',
    scanlines: true,
    selectedSessionId: null,
    pinned: true,
  };
}

function clamp(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) return min;
  return Math.min(max, Math.max(min, v));
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function translateCacheState(lang: LangCode, state: CacheState): string {
  if (state === 'WARM') return t(lang, 'warm');
  if (state === 'COOLING') return t(lang, 'cooling');
  return t(lang, 'cold');
}

function translateActivity(lang: LangCode, state: ActivityState): string {
  if (state === 'THINKING') return t(lang, 'thinking');
  if (state === 'TOOL') return t(lang, 'runningTool');
  return t(lang, 'idle');
}

function applyRootAttributes(container: HTMLElement, prefs: HudPreferences): void {
  container.setAttribute('data-theme', prefs.theme);
  container.setAttribute('data-scanlines', String(prefs.scanlines));
  const docEl = container.ownerDocument?.documentElement;
  if (docEl) {
    docEl.setAttribute('data-theme', prefs.theme);
    docEl.setAttribute('data-scanlines', String(prefs.scanlines));
  }
}

function buildSparklineMarkup(turns: TurnMetrics[]): string {
  const recent = turns
    .map((turn) => turn.tokPerSec)
    .filter((v): v is number => v !== null && Number.isFinite(v) && v >= 0)
    .slice(-16);

  const w = 54;
  const h = 18;
  const pad = 2;

  if (recent.length === 0) {
    const mid = (h / 2).toFixed(1);
    return `<line x1="1" y1="${mid}" x2="${w - 1}" y2="${mid}" stroke="var(--border-bezel)" stroke-width="1" stroke-dasharray="2 2" />`;
  }

  const values = recent.length === 1 ? [recent[0], recent[0]] : recent;
  const maxVal = Math.max(10, ...values);
  const stepX = (w - pad * 2) / (values.length - 1);

  const pts = values.map((val, idx) => {
    const x = pad + idx * stepX;
    const norm = clamp(val / maxVal, 0, 1);
    const y = h - pad - norm * (h - pad * 2);
    return { x, y };
  });

  const polyPoints = pts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
  const areaPoints = `${pts[0].x.toFixed(1)},${h - 1} ${polyPoints} ${pts[pts.length - 1].x.toFixed(1)},${h - 1}`;
  const last = pts[pts.length - 1];

  return [
    `<polygon points="${areaPoints}" fill="var(--accent-faint)" />`,
    `<polyline points="${polyPoints}" fill="none" stroke="var(--accent)" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />`,
    `<circle cx="${last.x.toFixed(1)}" cy="${last.y.toFixed(1)}" r="2" fill="var(--accent-bright)" />`,
  ].join('');
}

/* ==========================================================================
   BAR VIEW RENDERER
   ========================================================================== */

interface BarDomRefs {
  root: HTMLElement;
  handlers: UiHandlers;
  scanlines: HTMLElement;
  dot: HTMLElement;
  stateTag: HTMLElement;
  countdown: HTMLElement;
  cacheLbl: HTMLElement;
  cacheVal: HTMLElement;
  cachePct: HTMLElement;
  ctxGaugeWrap: HTMLElement;
  ctxSegs: HTMLElement[];
  ctxPct: HTMLElement;
  tokVal: HTMLElement;
  tokUnit: HTMLElement;
  sparkSvg: SVGSVGElement;
  modelBadge: HTMLElement;
  activityPill: HTMLElement;
  btnTheme: HTMLButtonElement;
  btnLang: HTMLButtonElement;
  btnScan: HTMLButtonElement;
}

const barRefsMap = new WeakMap<HTMLElement, BarDomRefs>();

function mountBarScaffold(container: HTMLElement, handlers: UiHandlers): BarDomRefs {
  container.innerHTML = `
    <div class="bar-shell hud-glass hud-reticle" data-vault-bar="1">
      <div class="scanlines"></div>
      <div class="bar-track">
        <div class="bar-seg">
          <span class="pulse-dot" data-ref="dot"></span>
          <span class="state-tag" data-ref="stateTag"></span>
          <span class="bar-val phosphor" data-ref="countdown"></span>
        </div>
        <span class="bar-div"></span>
        <div class="bar-seg">
          <span class="bar-label" data-ref="cacheLbl"></span>
          <span class="bar-val" data-ref="cacheVal"></span>
          <span class="bar-sub" data-ref="cachePct"></span>
        </div>
        <span class="bar-div"></span>
        <div class="bar-seg" data-ref="ctxGaugeWrap">
          <span class="bar-label">CTX</span>
          <div class="ctx-micro-gauge" data-ref="ctxGauge">
            ${Array.from({ length: 12 }, () => '<span class="ctx-seg"></span>').join('')}
          </div>
          <span class="bar-val" data-ref="ctxPct"></span>
        </div>
        <span class="bar-div"></span>
        <div class="bar-seg">
          <span class="bar-val phosphor" data-ref="tokVal"></span>
          <span class="bar-label" data-ref="tokUnit"></span>
          <svg class="bar-spark" viewBox="0 0 54 18" aria-hidden="true" data-ref="sparkSvg"></svg>
        </div>
        <span class="bar-div"></span>
        <div class="bar-seg">
          <span class="hud-badge" data-ref="modelBadge"></span>
          <span class="activity-pill" data-ref="activityPill"></span>
        </div>
      </div>
      <div class="bar-controls">
        <button type="button" class="hud-btn hud-btn--icon" data-ref="btnTheme" aria-label="Toggle theme">&#9680;</button>
        <button type="button" class="hud-btn" data-ref="btnLang" aria-label="Toggle language"></button>
        <button type="button" class="hud-btn hud-btn--icon" data-ref="btnScan" aria-label="Toggle scanlines">&equiv;</button>
      </div>
    </div>
  `;

  const root = container.querySelector<HTMLElement>('[data-vault-bar="1"]')!;
  const q = <T extends Element>(ref: string): T => root.querySelector<T>(`[data-ref="${ref}"]`)!;
  const ctxSegs = Array.from(root.querySelectorAll<HTMLElement>('.ctx-seg'));

  const refs: BarDomRefs = {
    root,
    handlers,
    scanlines: root.querySelector<HTMLElement>('.scanlines')!,
    dot: q('dot'),
    stateTag: q('stateTag'),
    countdown: q('countdown'),
    cacheLbl: q('cacheLbl'),
    cacheVal: q('cacheVal'),
    cachePct: q('cachePct'),
    ctxGaugeWrap: q('ctxGaugeWrap'),
    ctxSegs,
    ctxPct: q('ctxPct'),
    tokVal: q('tokVal'),
    tokUnit: q('tokUnit'),
    sparkSvg: q<SVGSVGElement>('sparkSvg'),
    modelBadge: q('modelBadge'),
    activityPill: q('activityPill'),
    btnTheme: q<HTMLButtonElement>('btnTheme'),
    btnLang: q<HTMLButtonElement>('btnLang'),
    btnScan: q<HTMLButtonElement>('btnScan'),
  };

  refs.btnTheme.addEventListener('click', () => refs.handlers.onToggleTheme());
  refs.btnLang.addEventListener('click', () => refs.handlers.onToggleLang());
  refs.btnScan.addEventListener('click', () => refs.handlers.onToggleScanlines());

  barRefsMap.set(container, refs);
  return refs;
}

export function renderBarView(
  container: HTMLElement,
  state: { snapshot: TelemetrySnapshot; prefs: HudPreferences },
  handlers: UiHandlers,
): void {
  const { snapshot, prefs } = state;
  applyRootAttributes(container, prefs);

  let refs = barRefsMap.get(container);
  if (!refs || !container.contains(refs.root)) {
    refs = mountBarScaffold(container, handlers);
  } else {
    refs.handlers = handlers;
  }

  refs.scanlines.classList.toggle('is-off', !prefs.scanlines);

  refs.dot.setAttribute('data-state', snapshot.cacheState);
  refs.stateTag.setAttribute('data-state', snapshot.cacheState);
  refs.stateTag.textContent = translateCacheState(prefs.lang, snapshot.cacheState);
  refs.countdown.textContent =
    snapshot.cacheRemainingSec > 0
      ? `~${formatCountdown(snapshot.cacheRemainingSec)}`
      : formatCountdown(0);
  refs.countdown.classList.toggle('phosphor-warn', snapshot.cacheState === 'COOLING');
  refs.countdown.classList.toggle('phosphor-danger', snapshot.cacheState === 'COLD');
  refs.countdown.classList.toggle('phosphor', snapshot.cacheState === 'WARM');

  refs.cacheLbl.textContent = t(prefs.lang, 'cache');
  refs.cacheVal.textContent = formatTokens(snapshot.cacheReadTokens);
  refs.cachePct.textContent = `(${Math.round(clamp(snapshot.cacheHitPct, 0, 100))}%)`;

  const pct = clamp(snapshot.contextPct, 0, 100);
  const litCount = Math.round((pct / 100) * 12);
  const isWarn = pct >= 75 && pct < 90;
  const isCrit = pct >= 90;
  refs.ctxGaugeWrap.title = `${t(prefs.lang, 'contextWindow')}: ${formatTokens(snapshot.contextTokens)} / ${formatTokens(snapshot.contextLimit)}`;

  refs.ctxSegs.forEach((seg, idx) => {
    const active = idx < litCount;
    seg.classList.toggle('is-on', active && !isWarn && !isCrit);
    seg.classList.toggle('is-warn', active && isWarn);
    seg.classList.toggle('is-crit', active && isCrit);
  });

  refs.ctxPct.textContent = `${Math.round(pct)}%`;
  refs.ctxPct.classList.toggle('phosphor-warn', isWarn);
  refs.ctxPct.classList.toggle('phosphor-danger', isCrit);

  const tps = snapshot.lastTokPerSec ?? snapshot.avgTokPerSec;
  refs.tokVal.textContent = tps !== null && Number.isFinite(tps) ? `${Math.round(tps)}` : '--';
  refs.tokUnit.textContent = t(prefs.lang, 'tokPerSec').toLowerCase();
  refs.sparkSvg.innerHTML = buildSparklineMarkup(snapshot.turns);

  refs.modelBadge.textContent = snapshot.modelBadge || '--';
  refs.activityPill.setAttribute('data-activity', snapshot.activityState);
  refs.activityPill.textContent = translateActivity(prefs.lang, snapshot.activityState);

  refs.btnTheme.title = t(prefs.lang, prefs.theme === 'green' ? 'themeGreen' : 'themeAmber');
  refs.btnLang.textContent = prefs.lang.toUpperCase();
  refs.btnScan.classList.toggle('is-active', prefs.scanlines);
  refs.btnScan.title = t(prefs.lang, prefs.scanlines ? 'scanlinesOn' : 'scanlinesOff');
}

/* ==========================================================================
   PANEL VIEW RENDERER & CRT OSCILLOSCOPE CANVAS
   ========================================================================== */

interface PanelDomRefs {
  root: HTMLElement;
  handlers: UiHandlers;
  scanlines: HTMLElement;
  headerDot: HTMLElement;
  headerTitle: HTMLElement;
  livePill: HTMLElement;
  btnTheme: HTMLButtonElement;
  btnLang: HTMLButtonElement;
  btnScan: HTMLButtonElement;
  btnLaunch: HTMLButtonElement;
  // Module 1: Cache Reactor
  m1Title: HTMLElement;
  m1Meta: HTMLElement;
  hitArc: SVGCircleElement;
  ttlArc: SVGCircleElement;
  hitPctVal: HTMLElement;
  hitPctLbl: HTMLElement;
  reactorDot: HTMLElement;
  reactorState: HTMLElement;
  reactorTimer: HTMLElement;
  lblCached: HTMLElement;
  valCached: HTMLElement;
  lblFresh: HTMLElement;
  valFresh: HTMLElement;
  lblSaved: HTMLElement;
  valSaved: HTMLElement;
  // Module 2: Context Window & Session
  m2Title: HTMLElement;
  m2Meta: HTMLElement;
  ctxBarOuter: HTMLElement;
  segCache: HTMLElement;
  segFresh: HTMLElement;
  segOut: HTMLElement;
  legCache: HTMLElement;
  legFresh: HTMLElement;
  legOut: HTMLElement;
  lblModel: HTMLElement;
  valModel: HTMLElement;
  valActivity: HTMLElement;
  lblTurns: HTMLElement;
  valTurns: HTMLElement;
  valDuration: HTMLElement;
  compactBanner: HTMLElement;
  compactText: HTMLElement;
  // Module 3: CRT Oscilloscope
  m3Title: HTMLElement;
  m3Meta: HTMLElement;
  oscCanvas: HTMLCanvasElement;
  oscKeyTok: HTMLElement;
  oscKeyHit: HTMLElement;
  oscAvg: HTMLElement;
  // Module 4: Tool Radar & Sessions
  m4Title: HTMLElement;
  m4Meta: HTMLElement;
  lblModelVsTools: HTMLElement;
  valSplitPct: HTMLElement;
  splitModelBar: HTMLElement;
  splitToolsBar: HTMLElement;
  toolsList: HTMLElement;
  lblSubagents: HTMLElement;
  valSubagents: HTMLElement;
  lblSession: HTMLElement;
  sessionSelect: HTMLSelectElement;
  lastSelectSig: string;
}

const panelRefsMap = new WeakMap<HTMLElement, PanelDomRefs>();

const HIT_RADIUS = 34;
const HIT_CIRC = 2 * Math.PI * HIT_RADIUS;
const TTL_RADIUS = 26;
const TTL_CIRC = 2 * Math.PI * TTL_RADIUS;

function drawOscilloscope(
  canvas: HTMLCanvasElement,
  turns: TurnMetrics[],
  prefs: HudPreferences,
): void {
  let ctx: CanvasRenderingContext2D | null = null;
  try {
    ctx = canvas.getContext('2d');
  } catch {
    ctx = null;
  }
  if (!ctx) return;

  const rect = canvas.getBoundingClientRect();
  const cssW = Math.max(240, Math.floor(rect.width || 280));
  const cssH = Math.max(96, Math.floor(rect.height || 112));
  const dpr = typeof window !== 'undefined' ? Math.min(window.devicePixelRatio || 1, 2) : 1;

  const targetW = Math.floor(cssW * dpr);
  const targetH = Math.floor(cssH * dpr);
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
  }

  ctx.save();
  ctx.scale(dpr, dpr);

  const isAmber = prefs.theme === 'amber';
  const accent = isAmber ? '#ffb84d' : '#39ff88';
  const accentBright = isAmber ? '#ffd996' : '#8cffb8';
  const accentFill = isAmber ? 'rgba(255, 184, 77, 0.13)' : 'rgba(57, 255, 136, 0.13)';
  const warn = isAmber ? '#ff7b29' : '#ffcc4d';
  const gridColor = isAmber ? 'rgba(255, 184, 77, 0.11)' : 'rgba(57, 255, 136, 0.11)';
  const axisTickColor = isAmber ? 'rgba(255, 184, 77, 0.25)' : 'rgba(57, 255, 136, 0.25)';
  const bgColor = isAmber ? '#090603' : '#040907';

  // CRT Backdrop
  ctx.fillStyle = bgColor;
  ctx.fillRect(0, 0, cssW, cssH);

  // CRT Phosphor Grid
  ctx.strokeStyle = gridColor;
  ctx.lineWidth = 1;
  const cols = 8;
  const rows = 4;
  for (let c = 1; c < cols; c++) {
    const x = Math.round((cssW / cols) * c) + 0.5;
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, cssH);
    ctx.stroke();
  }
  for (let r = 1; r < rows; r++) {
    const y = Math.round((cssH / rows) * r) + 0.5;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(cssW, y);
    ctx.stroke();
  }

  // Center reticle crosshair ticks
  ctx.strokeStyle = axisTickColor;
  const midY = Math.round(cssH / 2) + 0.5;
  for (let x = 8; x < cssW; x += 12) {
    ctx.beginPath();
    ctx.moveTo(x, midY - 2);
    ctx.lineTo(x, midY + 2);
    ctx.stroke();
  }

  const recent = turns.slice(-24);
  if (recent.length === 0) {
    ctx.strokeStyle = gridColor;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(10, midY);
    ctx.lineTo(cssW - 10, midY);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.fillStyle = accent;
    ctx.globalAlpha = 0.72;
    ctx.font = '700 10px "JetBrains Mono", Consolas, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(t(prefs.lang, 'noData'), cssW / 2, midY - 10);
    ctx.restore();
    return;
  }

  const padL = 10;
  const padR = 12;
  const padT = 14;
  const padB = 12;
  const plotW = Math.max(20, cssW - padL - padR);
  const plotH = Math.max(20, cssH - padT - padB);

  const series = recent.length === 1 ? [recent[0], recent[0]] : recent;
  const tpsValues = series.map((item) =>
    item.tokPerSec !== null && Number.isFinite(item.tokPerSec) ? Math.max(0, item.tokPerSec) : 0,
  );
  const hitValues = series.map((item) => clamp(item.cacheHitPct, 0, 100));
  const maxTps = Math.max(20, ...tpsValues) * 1.1;

  const xAt = (idx: number): number => padL + (idx / (series.length - 1)) * plotW;
  const yHit = (pct: number): number => padT + (1 - pct / 100) * plotH;
  const yTps = (val: number): number => padT + (1 - clamp(val / maxTps, 0, 1)) * plotH;

  // 1) Dashed amber/warn cacheHitPct curve
  ctx.save();
  ctx.strokeStyle = warn;
  ctx.lineWidth = 1.4;
  ctx.setLineDash([4, 3]);
  ctx.beginPath();
  hitValues.forEach((pct, idx) => {
    const x = xAt(idx);
    const y = yHit(pct);
    if (idx === 0) ctx!.moveTo(x, y);
    else ctx!.lineTo(x, y);
  });
  ctx.stroke();
  ctx.restore();

  // 2) Subtle phosphor area under tokPerSec curve
  ctx.save();
  ctx.fillStyle = accentFill;
  ctx.beginPath();
  ctx.moveTo(xAt(0), padT + plotH);
  tpsValues.forEach((val, idx) => {
    ctx!.lineTo(xAt(idx), yTps(val));
  });
  ctx.lineTo(xAt(tpsValues.length - 1), padT + plotH);
  ctx.closePath();
  ctx.fill();
  ctx.restore();

  // 3) Glowing phosphor tokPerSec curve
  ctx.save();
  ctx.strokeStyle = accent;
  ctx.lineWidth = 2;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.shadowColor = accent;
  ctx.shadowBlur = 8;
  ctx.beginPath();
  tpsValues.forEach((val, idx) => {
    const x = xAt(idx);
    const y = yTps(val);
    if (idx === 0) ctx!.moveTo(x, y);
    else ctx!.lineTo(x, y);
  });
  ctx.stroke();

  // Glowing terminal phosphor dot
  const lastIdx = tpsValues.length - 1;
  const endX = xAt(lastIdx);
  const endY = yTps(tpsValues[lastIdx]);

  ctx.fillStyle = accent;
  ctx.globalAlpha = 0.32;
  ctx.beginPath();
  ctx.arc(endX, endY, 6, 0, Math.PI * 2);
  ctx.fill();

  ctx.globalAlpha = 1;
  ctx.fillStyle = accentBright;
  ctx.shadowBlur = 10;
  ctx.beginPath();
  ctx.arc(endX, endY, 2.8, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // Scale ceiling label
  ctx.fillStyle = accent;
  ctx.globalAlpha = 0.6;
  ctx.font = '600 8.5px "JetBrains Mono", Consolas, monospace';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillText(`MAX ${Math.round(maxTps / 1.1)} ${t(prefs.lang, 'tokPerSec')}`, 6, 4);

  ctx.fillStyle = warn;
  ctx.textAlign = 'right';
  ctx.fillText('100%', cssW - 6, 4);

  ctx.restore();
}

function mountPanelScaffold(container: HTMLElement, handlers: UiHandlers): PanelDomRefs {
  container.innerHTML = `
    <div class="panel-shell hud-glass" data-vault-panel="1">
      <div class="scanlines"></div>

      <header class="panel-header hud-reticle">
        <div class="panel-brand">
          <span class="pulse-dot" data-ref="headerDot"></span>
          <span class="panel-title phosphor" data-ref="headerTitle"></span>
          <span class="live-pill" data-ref="livePill"></span>
        </div>
        <div class="panel-actions">
          <button type="button" class="hud-btn hud-btn--icon" data-ref="btnTheme" aria-label="Toggle theme">&#9680;</button>
          <button type="button" class="hud-btn" data-ref="btnLang" aria-label="Toggle language"></button>
          <button type="button" class="hud-btn hud-btn--icon" data-ref="btnScan" aria-label="Toggle scanlines">&equiv;</button>
          <button type="button" class="hud-btn" data-ref="btnLaunch"></button>
        </div>
      </header>

      <section class="hud-card hud-reticle">
        <div class="module-hdr">
          <span class="module-title" data-ref="m1Title"></span>
          <span class="module-meta" data-ref="m1Meta"></span>
        </div>
        <div class="reactor-body">
          <div class="reactor-dial-wrap">
            <svg class="reactor-svg" viewBox="0 0 82 82" aria-hidden="true">
              <circle class="reactor-track" cx="41" cy="41" r="${HIT_RADIUS}" />
              <circle class="reactor-ttl-track" cx="41" cy="41" r="${TTL_RADIUS}" />
              <circle
                class="reactor-arc"
                data-ref="hitArc"
                cx="41"
                cy="41"
                r="${HIT_RADIUS}"
                stroke-dasharray="${HIT_CIRC.toFixed(2)}"
                stroke-dashoffset="${HIT_CIRC.toFixed(2)}"
              />
              <circle
                class="reactor-ttl-arc"
                data-ref="ttlArc"
                cx="41"
                cy="41"
                r="${TTL_RADIUS}"
                stroke-dasharray="${TTL_CIRC.toFixed(2)}"
                stroke-dashoffset="${TTL_CIRC.toFixed(2)}"
              />
            </svg>
            <div class="reactor-center">
              <span class="reactor-pct phosphor" data-ref="hitPctVal"></span>
              <span class="reactor-pct-lbl" data-ref="hitPctLbl"></span>
            </div>
          </div>

          <div class="reactor-info">
            <div class="reactor-state-row">
              <span class="reactor-state-left">
                <span class="pulse-dot" data-ref="reactorDot"></span>
                <span class="state-tag" data-ref="reactorState"></span>
              </span>
              <span class="reactor-timer phosphor" data-ref="reactorTimer"></span>
            </div>
            <div class="stat-strip">
              <div class="stat-box">
                <div class="stat-lbl" data-ref="lblCached"></div>
                <div class="stat-val phosphor" data-ref="valCached"></div>
              </div>
              <div class="stat-box">
                <div class="stat-lbl" data-ref="lblFresh"></div>
                <div class="stat-val" data-ref="valFresh"></div>
              </div>
              <div class="stat-box">
                <div class="stat-lbl" data-ref="lblSaved"></div>
                <div class="stat-val phosphor" data-ref="valSaved"></div>
              </div>
            </div>
          </div>
        </div>
      </section>

      <section class="hud-card hud-reticle">
        <div class="module-hdr">
          <span class="module-title" data-ref="m2Title"></span>
          <span class="module-meta" data-ref="m2Meta"></span>
        </div>
        <div class="ctx-bar-outer" data-ref="ctxBarOuter">
          <div class="ctx-seg-cache" data-ref="segCache"></div>
          <div class="ctx-seg-fresh" data-ref="segFresh"></div>
          <div class="ctx-seg-out" data-ref="segOut"></div>
        </div>
        <div class="ctx-legend">
          <span class="legend-item">
            <span class="legend-swatch" style="background: var(--accent)"></span>
            <span data-ref="legCache"></span>
          </span>
          <span class="legend-item">
            <span class="legend-swatch" style="background: var(--accent-secondary)"></span>
            <span data-ref="legFresh"></span>
          </span>
          <span class="legend-item">
            <span class="legend-swatch" style="background: var(--warn)"></span>
            <span data-ref="legOut"></span>
          </span>
        </div>
        <div class="meta-grid">
          <div class="meta-cell">
            <span class="stat-lbl" data-ref="lblModel"></span>
            <div class="meta-row-inline">
              <span class="hud-badge" data-ref="valModel"></span>
              <span class="activity-pill" data-ref="valActivity"></span>
            </div>
          </div>
          <div class="meta-cell">
            <span class="stat-lbl" data-ref="lblTurns"></span>
            <div class="meta-row-inline">
              <span class="stat-val" data-ref="valTurns"></span>
              <span class="bar-sub" data-ref="valDuration"></span>
            </div>
          </div>
        </div>
        <div class="compact-banner" data-ref="compactBanner" hidden>
          <span data-ref="compactText"></span>
          <span>/compact</span>
        </div>
      </section>

      <section class="hud-card hud-reticle">
        <div class="module-hdr">
          <span class="module-title" data-ref="m3Title"></span>
          <span class="module-meta phosphor" data-ref="m3Meta"></span>
        </div>
        <div class="osc-screen">
          <canvas class="osc-canvas" data-ref="oscCanvas"></canvas>
        </div>
        <div class="osc-footer">
          <span class="osc-key">
            <span class="osc-line-solid"></span>
            <span data-ref="oscKeyTok"></span>
          </span>
          <span class="osc-key">
            <span class="osc-line-dashed"></span>
            <span data-ref="oscKeyHit"></span>
          </span>
          <span class="bar-sub" data-ref="oscAvg"></span>
        </div>
      </section>

      <section class="hud-card hud-reticle">
        <div class="module-hdr">
          <span class="module-title" data-ref="m4Title"></span>
          <span class="module-meta" data-ref="m4Meta"></span>
        </div>
        <div class="split-block">
          <div class="split-hdr">
            <span data-ref="lblModelVsTools"></span>
            <span data-ref="valSplitPct"></span>
          </div>
          <div class="split-bar">
            <div class="split-model" data-ref="splitModelBar"></div>
            <div class="split-tools" data-ref="splitToolsBar"></div>
          </div>
        </div>
        <div class="tools-list" data-ref="toolsList"></div>
        <div class="radar-footer">
          <div class="subagent-row">
            <span class="bar-label" data-ref="lblSubagents"></span>
            <span class="hud-badge" data-ref="valSubagents"></span>
          </div>
          <div class="session-row">
            <label class="session-lbl" data-ref="lblSession" for="vault-session-select"></label>
            <select id="vault-session-select" class="hud-select" data-ref="sessionSelect"></select>
          </div>
        </div>
      </section>
    </div>
  `;

  const root = container.querySelector<HTMLElement>('[data-vault-panel="1"]')!;
  const q = <T extends Element>(ref: string): T => root.querySelector<T>(`[data-ref="${ref}"]`)!;

  const refs: PanelDomRefs = {
    root,
    handlers,
    scanlines: root.querySelector<HTMLElement>('.scanlines')!,
    headerDot: q('headerDot'),
    headerTitle: q('headerTitle'),
    livePill: q('livePill'),
    btnTheme: q<HTMLButtonElement>('btnTheme'),
    btnLang: q<HTMLButtonElement>('btnLang'),
    btnScan: q<HTMLButtonElement>('btnScan'),
    btnLaunch: q<HTMLButtonElement>('btnLaunch'),
    m1Title: q('m1Title'),
    m1Meta: q('m1Meta'),
    hitArc: q<SVGCircleElement>('hitArc'),
    ttlArc: q<SVGCircleElement>('ttlArc'),
    hitPctVal: q('hitPctVal'),
    hitPctLbl: q('hitPctLbl'),
    reactorDot: q('reactorDot'),
    reactorState: q('reactorState'),
    reactorTimer: q('reactorTimer'),
    lblCached: q('lblCached'),
    valCached: q('valCached'),
    lblFresh: q('lblFresh'),
    valFresh: q('valFresh'),
    lblSaved: q('lblSaved'),
    valSaved: q('valSaved'),
    m2Title: q('m2Title'),
    m2Meta: q('m2Meta'),
    ctxBarOuter: q('ctxBarOuter'),
    segCache: q('segCache'),
    segFresh: q('segFresh'),
    segOut: q('segOut'),
    legCache: q('legCache'),
    legFresh: q('legFresh'),
    legOut: q('legOut'),
    lblModel: q('lblModel'),
    valModel: q('valModel'),
    valActivity: q('valActivity'),
    lblTurns: q('lblTurns'),
    valTurns: q('valTurns'),
    valDuration: q('valDuration'),
    compactBanner: q('compactBanner'),
    compactText: q('compactText'),
    m3Title: q('m3Title'),
    m3Meta: q('m3Meta'),
    oscCanvas: q<HTMLCanvasElement>('oscCanvas'),
    oscKeyTok: q('oscKeyTok'),
    oscKeyHit: q('oscKeyHit'),
    oscAvg: q('oscAvg'),
    m4Title: q('m4Title'),
    m4Meta: q('m4Meta'),
    lblModelVsTools: q('lblModelVsTools'),
    valSplitPct: q('valSplitPct'),
    splitModelBar: q('splitModelBar'),
    splitToolsBar: q('splitToolsBar'),
    toolsList: q('toolsList'),
    lblSubagents: q('lblSubagents'),
    valSubagents: q('valSubagents'),
    lblSession: q('lblSession'),
    sessionSelect: q<HTMLSelectElement>('sessionSelect'),
    lastSelectSig: '',
  };

  refs.btnTheme.addEventListener('click', () => refs.handlers.onToggleTheme());
  refs.btnLang.addEventListener('click', () => refs.handlers.onToggleLang());
  refs.btnScan.addEventListener('click', () => refs.handlers.onToggleScanlines());
  refs.btnLaunch.addEventListener('click', () => refs.handlers.onLaunchBar?.());
  refs.sessionSelect.addEventListener('change', () => {
    const val = refs.sessionSelect.value;
    refs.handlers.onSelectSession(val ? val : null);
  });

  panelRefsMap.set(container, refs);
  return refs;
}

export function renderPanelView(
  container: HTMLElement,
  state: { snapshot: TelemetrySnapshot; prefs: HudPreferences; sessions: SessionInfo[] },
  handlers: UiHandlers,
): void {
  const { snapshot, prefs, sessions } = state;
  applyRootAttributes(container, prefs);

  let refs = panelRefsMap.get(container);
  if (!refs || !container.contains(refs.root)) {
    refs = mountPanelScaffold(container, handlers);
  } else {
    refs.handlers = handlers;
  }

  refs.scanlines.classList.toggle('is-off', !prefs.scanlines);

  // Header
  refs.headerDot.setAttribute('data-state', snapshot.cacheState);
  refs.headerTitle.textContent = 'VAULT-HUD';
  refs.headerTitle.title = t(prefs.lang, 'title');
  refs.livePill.textContent = t(prefs.lang, 'live');
  refs.btnTheme.title = t(prefs.lang, prefs.theme === 'green' ? 'themeGreen' : 'themeAmber');
  refs.btnLang.textContent = prefs.lang.toUpperCase();
  refs.btnScan.classList.toggle('is-active', prefs.scanlines);
  refs.btnScan.title = t(prefs.lang, prefs.scanlines ? 'scanlinesOn' : 'scanlinesOff');
  refs.btnLaunch.textContent = t(prefs.lang, 'launchBar');
  refs.btnLaunch.hidden = !handlers.onLaunchBar;

  // Module 1: Cache Reactor
  refs.m1Title.textContent = t(prefs.lang, 'cacheReactor');
  refs.m1Meta.textContent = `${t(prefs.lang, 'session')}: ${Math.round(clamp(snapshot.sessionCacheHitPct, 0, 100))}%`;

  const hitPct = clamp(snapshot.cacheHitPct, 0, 100);
  const hitOffset = HIT_CIRC * (1 - hitPct / 100);
  refs.hitArc.setAttribute('stroke-dashoffset', hitOffset.toFixed(2));
  refs.hitArc.style.stroke =
    snapshot.cacheState === 'COLD'
      ? 'var(--danger)'
      : snapshot.cacheState === 'COOLING'
        ? 'var(--warn)'
        : 'var(--accent)';

  const ttlNorm = clamp(snapshot.cacheRemainingSec / 300, 0, 1);
  const ttlOffset = TTL_CIRC * (1 - ttlNorm);
  refs.ttlArc.setAttribute('stroke-dashoffset', ttlOffset.toFixed(2));

  refs.hitPctVal.textContent = `${Math.round(hitPct)}%`;
  refs.hitPctLbl.textContent = t(prefs.lang, 'hitRate');

  refs.reactorDot.setAttribute('data-state', snapshot.cacheState);
  refs.reactorState.setAttribute('data-state', snapshot.cacheState);
  refs.reactorState.textContent = translateCacheState(prefs.lang, snapshot.cacheState);

  refs.reactorTimer.textContent =
    snapshot.cacheRemainingSec > 0
      ? `~${formatCountdown(snapshot.cacheRemainingSec)}`
      : formatCountdown(0);
  refs.reactorTimer.classList.toggle('phosphor', snapshot.cacheState === 'WARM');
  refs.reactorTimer.classList.toggle('phosphor-warn', snapshot.cacheState === 'COOLING');
  refs.reactorTimer.classList.toggle('phosphor-danger', snapshot.cacheState === 'COLD');

  refs.lblCached.textContent = t(prefs.lang, 'cached');
  refs.valCached.textContent = formatTokens(snapshot.cacheReadTokens);
  refs.lblFresh.textContent = t(prefs.lang, 'freshIn');
  refs.valFresh.textContent = formatTokens(snapshot.inputTokens);
  refs.lblSaved.textContent = t(prefs.lang, 'savedSession');
  refs.valSaved.textContent = formatTokens(snapshot.tokensSavedSession);

  // Module 2: Context Window & Session
  const ctxLimit = Math.max(1, snapshot.contextLimit || 200_000);
  const ctxPct = clamp(snapshot.contextPct, 0, 100);
  refs.m2Title.textContent = t(prefs.lang, 'contextWindow');
  refs.m2Meta.textContent = `${formatTokens(snapshot.contextTokens)} / ${formatTokens(ctxLimit)} (${Math.round(ctxPct)}%)`;
  refs.ctxBarOuter.classList.toggle('is-warn', ctxPct >= 75 || snapshot.compactAdvised);

  const rawTotal = Math.max(1, snapshot.cacheReadTokens + snapshot.inputTokens + snapshot.outputTokens);
  const scaleFactor = ctxPct / 100;
  const cacheW = clamp((snapshot.cacheReadTokens / rawTotal) * scaleFactor * 100, 0, 100);
  const freshW = clamp((snapshot.inputTokens / rawTotal) * scaleFactor * 100, 0, 100 - cacheW);
  const outW = clamp((snapshot.outputTokens / rawTotal) * scaleFactor * 100, 0, 100 - cacheW - freshW);

  refs.segCache.style.width = `${cacheW.toFixed(2)}%`;
  refs.segFresh.style.width = `${freshW.toFixed(2)}%`;
  refs.segOut.style.width = `${outW.toFixed(2)}%`;

  refs.legCache.textContent = `${t(prefs.lang, 'cache')} ${formatTokens(snapshot.cacheReadTokens)}`;
  refs.legFresh.textContent = `IN ${formatTokens(snapshot.inputTokens)}`;
  refs.legOut.textContent = `OUT ${formatTokens(snapshot.outputTokens)}`;

  refs.lblModel.textContent = t(prefs.lang, 'model');
  refs.valModel.textContent = snapshot.modelBadge || '--';
  refs.valActivity.setAttribute('data-activity', snapshot.activityState);
  refs.valActivity.textContent = translateActivity(prefs.lang, snapshot.activityState);

  refs.lblTurns.textContent = t(prefs.lang, 'turns');
  refs.valTurns.textContent = `${snapshot.turnCount}`;
  refs.valDuration.textContent = formatDuration(snapshot.sessionDurationSec);

  refs.compactBanner.hidden = !snapshot.compactAdvised;
  refs.compactText.textContent = `! ${t(prefs.lang, 'compactAdvice')}`;

  // Module 3: CRT Oscilloscope
  refs.m3Title.textContent = t(prefs.lang, 'oscilloscope');
  const liveTps = snapshot.lastTokPerSec;
  refs.m3Meta.textContent =
    liveTps !== null && Number.isFinite(liveTps)
      ? `${liveTps.toFixed(1)} ${t(prefs.lang, 'tokPerSec')}`
      : `-- ${t(prefs.lang, 'tokPerSec')}`;
  refs.oscKeyTok.textContent = t(prefs.lang, 'tokPerSec');
  refs.oscKeyHit.textContent = t(prefs.lang, 'hitRate');
  refs.oscAvg.textContent =
    snapshot.avgTokPerSec !== null && Number.isFinite(snapshot.avgTokPerSec)
      ? `\u03BC ${snapshot.avgTokPerSec.toFixed(1)} ${t(prefs.lang, 'tokPerSec').toLowerCase()}`
      : `\u03BC --`;

  drawOscilloscope(refs.oscCanvas, snapshot.turns, prefs);

  // Module 4: Tool Radar & Sessions
  const totalCalls = snapshot.topTools.reduce((acc, item) => acc + item.count, 0);
  refs.m4Title.textContent = t(prefs.lang, 'toolRadar');
  refs.m4Meta.textContent = `${totalCalls}`;

  const modelPct = clamp(snapshot.modelTimePct, 0, 100);
  const toolPct = clamp(snapshot.toolTimePct, 0, 100);
  const normSum = modelPct + toolPct;
  const modelBarW = normSum > 0 ? (modelPct / normSum) * 100 : 50;
  const toolBarW = normSum > 0 ? (toolPct / normSum) * 100 : 50;

  refs.lblModelVsTools.textContent = t(prefs.lang, 'modelVsTools');
  refs.valSplitPct.textContent = `${Math.round(modelPct)}% / ${Math.round(toolPct)}%`;
  refs.splitModelBar.style.width = `${modelBarW.toFixed(1)}%`;
  refs.splitToolsBar.style.width = `${toolBarW.toFixed(1)}%`;

  if (snapshot.topTools.length === 0) {
    refs.toolsList.innerHTML = `<div class="bar-sub">${escapeHtml(t(prefs.lang, 'noData'))}</div>`;
  } else {
    const maxCount = Math.max(1, ...snapshot.topTools.map((item) => item.count));
    refs.toolsList.innerHTML = snapshot.topTools
      .slice(0, 6)
      .map((tool) => {
        const widthPct = clamp((tool.count / maxCount) * 100, 4, 100);
        return `
          <div class="tool-row">
            <span class="tool-name" title="${escapeHtml(tool.name)}">${escapeHtml(tool.name)}</span>
            <div class="tool-bar-track">
              <div class="tool-bar-fill" style="width: ${widthPct.toFixed(1)}%"></div>
            </div>
            <span class="tool-count">${tool.count}</span>
          </div>
        `;
      })
      .join('');
  }

  refs.lblSubagents.textContent = t(prefs.lang, 'subagents');
  refs.valSubagents.textContent = `${snapshot.subagentCount}`;
  refs.lblSession.textContent = t(prefs.lang, 'session');

  const selectSig = JSON.stringify({
    lang: prefs.lang,
    sel: prefs.selectedSessionId ?? '',
    list: sessions.map((s) => `${s.id}:${s.modelBadge}:${s.turns}`),
  });

  const activeEl = container.ownerDocument?.activeElement;
  if (refs.lastSelectSig !== selectSig && activeEl !== refs.sessionSelect) {
    refs.lastSelectSig = selectSig;
    const autoLabel = escapeHtml(t(prefs.lang, 'sessionAuto'));
    const optionsHtml = [
      `<option value="">${autoLabel}</option>`,
      ...sessions.map((s) => {
        const shortId = escapeHtml(s.id.slice(0, 8));
        const badge = escapeHtml(s.modelBadge || '--');
        return `<option value="${escapeHtml(s.id)}">${shortId} \u00B7 ${badge} (${s.turns})</option>`;
      }),
    ].join('');
    refs.sessionSelect.innerHTML = optionsHtml;
    refs.sessionSelect.value = prefs.selectedSessionId ?? '';
  }
}
