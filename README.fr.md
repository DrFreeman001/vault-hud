# VAULT-HUD // HUD de Télémétrie Temps Réel pour Antigravity

> **[English version](README.md)**

<p align="left">
  <img src="assets/logo.svg" width="96" height="96" alt="Logo Radar Oscilloscope VAULT-HUD" />
</p>

**VAULT-HUD** est un tableau de bord de télémétrie en temps réel au style rétro-futuriste inspiré de *Fallout* pour **Google Antigravity**. Il analyse en direct les journaux de conversation Antigravity (`transcript.jsonl`) et affiche les métriques sur deux interfaces synchronisées :

1. **Application MCP Native Antigravity (`ui://vault-hud/app.html`)** — Intégrée au panneau latéral (`aux_pane`) ou en vue pleine page (`global`), 100 % hors-ligne sans aucune dépendance réseau externe.
2. **Barre Flottante Windows Toujours au Premier Plan (`http://127.0.0.1:47821/bar`)** — Bandeau tactique ultra-compact (`1040×74`) épinglé en haut ou en bas de l'écran via Win32 `HWND_TOPMOST` et mis à jour en direct par Server-Sent Events (SSE).

---

## Fonctionnalités Clés

- **Réacteur de Cache Prompt (~5 minutes)** — Compte à rebours TTL estimé de `~300s` (`CHAUD` → `TIÈDE` → `FROID`) avec interpolation locale fluide chaque seconde, compteur de jetons en cache, taux de succès (%) et total de jetons économisés sur la session.
- **Jauge de Fenêtre de Contexte & Alerte de Compactage** — Barre de progression par rapport à la limite du modèle actif avec recommandation automatique (`COMPACTAGE CONSEILLÉ`) au-delà de 75 % d'occupation.
- **Oscilloscope de Débit Effectif** — Courbe cathodique au phosphore traçant le débit effectif par tour (`tok/s`, hors pauses utilisateur avant `USER_INPUT`), ainsi que le débit courant et moyen de la session.
- **Radar d'Outils & Répartition Temporelle** — Classement des outils les plus appelés, compteur de sous-agents (`invoke_subagent`) et répartition du temps d'exécution Modèle vs Outils.
- **Deux Thèmes Phosphore CRT & Trames** — Bascule en un clic entre **Vert Pip-Boy 3000** (`#2bff66`) et **Ambre Mojave / New Vegas** (`#ffb642`), avec activation/désactivation des lignes de balayage CRT (`SCANLINES`).
- **Interface 100 % Bilingue (FR + EN)** — Sélecteur Français / Anglais en un clic, sauvegardé de manière atomique dans `preferences.json` et synchronisé instantanément entre le panneau latéral et la barre flottante.

---

## Démarrage Rapide & Installation

### 1. Compilation & Vérification

Dans Windows PowerShell :

```powershell
Set-Location "<chemin-vers-vault-hud>"
npm.cmd install
npm.cmd run build
npm.cmd test
npx.cmd tsc --noEmit
```

### 2. Installation comme Plugin Antigravity

Exécutez le script d'installation pour enregistrer `vault-hud` dans `$HOME\.gemini\config\plugins\vault-hud\` :

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File ".\scripts\install-plugin.ps1"
```

Ce script génère :
- `plugin.json` — Manifeste du plugin (`vault-hud`)
- `mcp_config.json` — Configuration du serveur MCP exécutant `dist/server.mjs --data_dir=${PLUGIN_DATA}`
- `assets/logo.svg` — Icône tactique radar / oscilloscope

Une fois le plugin actif dans Antigravity, appelez **`open_vault_hud`** (ou cliquez sur **VAULT-HUD** dans le panneau latéral / menu global) pour ouvrir le HUD.

---

## Lancer la Barre Flottante Always-On-Top

Trois méthodes permettent d'ouvrir la barre flottante sur votre bureau Windows :

1. **Depuis le Panneau Latéral** : Cliquez sur **`BARRE FLOTTANTE`** (`POP OUT BAR`).
2. **Double-clic sur le Lanceur** : Exécutez `scripts\launch-bar.cmd`.
3. **En ligne de commande PowerShell** (ancrage en haut ou en bas de l'écran) :

```powershell
# Ancrée en haut au centre de l'écran principal (par défaut)
powershell.exe -NoProfile -ExecutionPolicy Bypass -File ".\scripts\launch-bar.ps1"

# Ancrée en bas au centre de l'écran principal
powershell.exe -NoProfile -ExecutionPolicy Bypass -File ".\scripts\launch-bar.ps1" -Position bottom
```

Si aucun serveur MCP VAULT-HUD n'est actif, `launch-bar.ps1` démarre automatiquement `dist/server.mjs --bar-only` en arrière-plan, vérifie `/health`, ouvre Microsoft Edge ou Google Chrome en mode `--app` compact et épingle la fenêtre au premier plan via l'API Win32 `SetWindowPos(..., HWND_TOPMOST, ...)`.

---

## Options CLI & Variables d'Environnement

`dist/server.mjs` accepte les arguments suivants :

| Option | Valeur par défaut | Description |
| --- | --- | --- |
| `--data_dir=<chemin>` | `~/.gemini/antigravity/plugin_data/vault-hud` | Dossier contenant `preferences.json` et `runtime.json`. |
| `--brain_dir=<chemin>` | `~/.gemini/antigravity/brain` | Dossier `brain` d'Antigravity inspecté pour `<session>/.system_generated/logs/transcript.jsonl`. |
| `--port=<numéro>` | `47821` | Port local préféré pour le serveur HTTP/SSE (bascule automatiquement sur un port libre s'il est occupé). |
| `--bar-only` | `false` | Démarre uniquement le serveur HTTP/SSE sans activer le transport MCP `stdio` (arrêt auto après inactivité). |
| `--idle-timeout-sec=<numéro>` | `120` (`--bar-only`) / `0` (MCP) | Délai d'arrêt automatique en secondes pour le mode autonome `--bar-only`. |

Variables d'environnement pour le développement UI en direct :
- `VAULT_HUD_PANEL_HTML` — Chemin personnalisé vers `panel.html`.
- `VAULT_HUD_BAR_HTML` — Chemin personnalisé vers `bar.html`.

---

## Surface MCP & API HTTP Locale

### Ressource & Outils MCP
- **Ressource `ui://vault-hud/app.html`** (`text/html;profile=mcp-app`) — Bundle HTML autonome MCP App (`prefersBorder: false`).
- **Outil `open_vault_hud`** — Point d'entrée (`aux_pane` & `global`) acceptant `{ sessionId?: string }`.
- **Outils internes à l'application (`visibility: ["app"]`)** :
  - `vault_hud_get_snapshot` — Récupère `{ snapshot, preferences, sessions, barUrl }`.
  - `vault_hud_set_preferences` — Sauvegarde `{ theme?, lang?, scanlines?, selectedSessionId?, pinned? }`.
  - `vault_hud_launch_bar` — Lance la barre flottante Windows au premier plan.

### Points d'Accès HTTP Localhost (`127.0.0.1`)
- `GET /` ou `GET /bar` — Interface HTML de la barre flottante compacte.
- `GET /pane` — Aperçu navigateur autonome du panneau latéral complet.
- `GET /health` — État de santé et port actif (`{ ok: true, port }`).
- `GET /api/snapshot` — État complet JSON `{ snapshot, preferences, sessions }`.
- `GET /api/events` — Flux temps réel Server-Sent Events (`event: snapshot`).
- `POST /api/preferences` — Mise à jour atomique des préférences + diffusion SSE.
- `POST /api/launch-bar` — Déclenche le lanceur natif Windows de la barre flottante.
