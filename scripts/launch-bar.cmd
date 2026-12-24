@echo off
REM [EN] Launch VAULT-HUD Always-On-Top Floating Telemetry Bar
REM [FR] Lancer la barre flottante de telemetrie VAULT-HUD au premier plan
echo [EN] Starting VAULT-HUD Floating Bar... / [FR] Demarrage de la barre flottante VAULT-HUD...
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0launch-bar.ps1" %*
