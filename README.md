# VAULT-HUD // Real-Time Telemetry HUD for Antigravity

> **[Version française](README.fr.md)**

<p align="left">
  <img src="assets/logo.svg" width="96" height="96" alt="VAULT-HUD Oscilloscope Radar Logo" />
</p>

**VAULT-HUD** is a Fallout-inspired retro-futuristic real-time telemetry HUD for **Google Antigravity**. It streams live session metrics directly from Antigravity conversation transcripts (`transcript.jsonl`) and renders them across two synchronized views:

1. **Native Antigravity MCP App (`ui://vault-hud/app.html`)** — Docked in the Auxiliary Side Panel (`aux_pane`) or opened full-page (`global`) with zero external network dependencies.
2. **Always-On-Top Windows Floating Bar (`http://127.0.0.1:47821/bar`)** — Ultra-compact `1040×74` tactical strip pinned above your desktop via Win32 `HWND_TOPMOST` and updated in real time over Server-Sent Events (SSE).

---

## Key Features

- **~5-Minute Prompt Cache Reactor** — Estimated `~300s` TTL countdown (`WARM` → `COOLING` → `COLD`) with smooth 1-second local interpolation, cached token counter, hit-rate percentage, and cumulative tokens saved across the session.
- **Context Window Gauge & Compaction Advisor** — Visual progress meter against the active model's context window with automatic `COMPACT RECOMMENDED` alerts above 75% utilization.
- **Effective Throughput Oscilloscope** — CRT phosphor waveform plotting effective per-turn generation throughput (`tok/s`, excluding human pauses before `USER_INPUT`) alongside latest and session-average values.
- **Tool Radar & Time Split** — Ranked breakdown of invoked tools, subagent spawn counter (`invoke_subagent`), and Model vs. Tool execution time distribution.
- **Dual CRT Phosphor Themes & Scanlines** — Instant 1-click toggle between **Pip-Boy 3000 Green** (`#2bff66`) and **Mojave / New Vegas Amber** (`#ffb642`), plus toggleable CRT scanline overlay.
- **100% Bilingual Interface (EN + FR)** — Instant 1-click English / French switcher persisted atomically in `preferences.json` and synchronized live between the Side Panel and Floating Bar.

---

## Quick Start & Installation

### 1. Build & Verify

In Windows PowerShell:

```powershell
Set-Location "<path-to-vault-hud>"
npm.cmd install
npm.cmd run build
npm.cmd test
npx.cmd tsc --noEmit
```

### 2. Install as an Antigravity Plugin

Run the installer script to register `vault-hud` into `$HOME\.gemini\config\plugins\vault-hud\`:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File ".\scripts\install-plugin.ps1"
```

This creates:
- `plugin.json` — Plugin manifest (`vault-hud`)
- `mcp_config.json` — MCP server configuration launching `dist/server.mjs --data_dir=${PLUGIN_DATA}`
- `assets/logo.svg` — Tactical radar/oscilloscope icon

Once enabled in Antigravity, invoke **`open_vault_hud`** (or click **VAULT-HUD** in the side panel / global sidebar) to mount the telemetry panel.

---

## Launching the Always-On-Top Floating Bar

You can open the compact desktop bar in three ways:

1. **From the Side Panel**: Click **`POP OUT BAR`** (`BARRE FLOTTANTE`).
2. **Double-click Launcher**: Run `scripts\launch-bar.cmd`.
3. **PowerShell CLI** (supports top or bottom screen docking):

```powershell
# Docked at top-center of primary screen (default)
powershell.exe -NoProfile -ExecutionPolicy Bypass -File ".\scripts\launch-bar.ps1"

# Docked at bottom-center of primary screen
powershell.exe -NoProfile -ExecutionPolicy Bypass -File ".\scripts\launch-bar.ps1" -Position bottom
```

If no VAULT-HUD MCP server is currently running, `launch-bar.ps1` automatically starts `dist/server.mjs --bar-only` in the background, waits for `/health` readiness, opens Microsoft Edge or Google Chrome in borderless `--app` mode, and pins the window Always-On-Top via Win32 `SetWindowPos(..., HWND_TOPMOST, ...)`.

---

## CLI Options & Environment Variables

`dist/server.mjs` accepts the following flags:

| Flag | Default | Description |
| --- | --- | --- |
| `--data_dir=<path>` | `~/.gemini/antigravity/plugin_data/vault-hud` | Directory storing `preferences.json` and `runtime.json`. |
| `--brain_dir=<path>` | `~/.gemini/antigravity/brain` | Antigravity brain directory scanned for `<session>/.system_generated/logs/transcript.jsonl`. |
| `--port=<number>` | `47821` | Preferred localhost port for the HTTP/SSE bar server (falls back to an ephemeral port if busy). |
| `--bar-only` | `false` | Runs the HTTP/SSE server without starting the MCP `stdio` transport (auto-exits when idle). |
| `--idle-timeout-sec=<number>` | `120` (`--bar-only`) / `0` (MCP) | Idle shutdown timeout in seconds for standalone `--bar-only` mode. |

Environment overrides for live UI development:
- `VAULT_HUD_PANEL_HTML` — Custom path to `panel.html`.
- `VAULT_HUD_BAR_HTML` — Custom path to `bar.html`.

---

## MCP Surface & Local HTTP Endpoints

### MCP Resource & Tools
- **Resource `ui://vault-hud/app.html`** (`text/html;profile=mcp-app`) — Self-contained MCP App bundle (`prefersBorder: false`).
- **Tool `open_vault_hud`** — Entrypoint (`aux_pane` & `global`) accepting optional `{ sessionId?: string }`.
- **App-only Tools (`visibility: ["app"]`)**:
  - `vault_hud_get_snapshot` — Polls `{ snapshot, preferences, sessions, barUrl }`.
  - `vault_hud_set_preferences` — Persists `{ theme?, lang?, scanlines?, selectedSessionId?, pinned? }`.
  - `vault_hud_launch_bar` — Spawns the Windows Always-On-Top floating bar.

### Localhost HTTP API (`127.0.0.1`)
- `GET /` or `GET /bar` — Compact Floating Bar HTML UI.
- `GET /pane` — Standalone browser preview of the full Side Panel UI.
- `GET /health` — Server liveness & bound port (`{ ok: true, port }`).
- `GET /api/snapshot` — Current `{ snapshot, preferences, sessions }` JSON payload.
- `GET /api/events` — Real-time Server-Sent Events (`event: snapshot`) stream.
- `POST /api/preferences` — Atomic preferences update + SSE broadcast.
- `POST /api/launch-bar` — Triggers the native Windows bar launcher.
