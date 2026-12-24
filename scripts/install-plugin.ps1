param(
  [string]$PluginDir = (Join-Path $env:USERPROFILE ".gemini\config\plugins\vault-hud")
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$ProjectRoot = Split-Path -Parent $PSScriptRoot
$ServerMjsPath = (Join-Path $ProjectRoot "dist\server.mjs").Replace('\', '/')
$SourceLogoPath = Join-Path $ProjectRoot "assets\logo.svg"

Write-Host "[EN] Installing VAULT-HUD plugin into: $PluginDir" -ForegroundColor Green
Write-Host "[FR] Installation du plugin VAULT-HUD dans : $PluginDir" -ForegroundColor DarkGreen

$AssetsDestDir = Join-Path $PluginDir "assets"
New-Item -ItemType Directory -Path $PluginDir -Force | Out-Null
New-Item -ItemType Directory -Path $AssetsDestDir -Force | Out-Null

$Utf8NoBom = New-Object System.Text.UTF8Encoding($false)

$PluginJsonObj = [ordered]@{
  name        = "vault-hud"
  description = "Fallout-inspired retro-futuristic real-time telemetry HUD for Antigravity (side panel + floating bar, EN/FR, Pip-Boy Green & New Vegas Amber)"
}
$PluginJsonText = ($PluginJsonObj | ConvertTo-Json -Depth 5) + "`n"
[System.IO.File]::WriteAllText((Join-Path $PluginDir "plugin.json"), $PluginJsonText, $Utf8NoBom)

$McpConfigObj = [ordered]@{
  mcpServers = [ordered]@{
    "vault-hud" = [ordered]@{
      command = "node"
      args    = @(
        $ServerMjsPath,
        "--data_dir=`${PLUGIN_DATA}"
      )
    }
  }
}
$McpConfigText = ($McpConfigObj | ConvertTo-Json -Depth 6) + "`n"
[System.IO.File]::WriteAllText((Join-Path $PluginDir "mcp_config.json"), $McpConfigText, $Utf8NoBom)

if (Test-Path -LiteralPath $SourceLogoPath) {
  Copy-Item -LiteralPath $SourceLogoPath -Destination (Join-Path $AssetsDestDir "logo.svg") -Force
} else {
  throw "Missing logo asset at $SourceLogoPath"
}

Write-Host "[EN] VAULT-HUD plugin installed successfully (plugin.json, mcp_config.json, assets/logo.svg)." -ForegroundColor Green
Write-Host "[FR] Plugin VAULT-HUD installe avec succes (plugin.json, mcp_config.json, assets/logo.svg)." -ForegroundColor DarkGreen
