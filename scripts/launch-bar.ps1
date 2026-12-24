param(
  [string]$Url = "",
  [string]$DataDir = (Join-Path $env:USERPROFILE ".gemini\antigravity\vault-hud-data"),
  [ValidateSet("top", "bottom")]
  [string]$Position = "top"
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

# Bilingual EN + FR message dictionary (100% key parity)
$I18n = @{
  en = @{
    Banner       = "VAULT-HUD // Initializing tactical floating bar..."
    Checking     = "Checking telemetry server health..."
    StartingSrv  = "Telemetry daemon offline - starting background server (--bar-only)..."
    ServerReady  = "Telemetry server online at"
    ServerFail   = "Failed to reach telemetry server within 5s timeout."
    NoBrowser    = "Neither Microsoft Edge (msedge.exe) nor Google Chrome (chrome.exe) was found."
    Launching    = "Launching compact HUD bar window..."
    Pinning      = "Pinned VAULT-HUD floating bar Always-On-Top."
    PinWarn      = "HUD bar launched (window handle not captured for TOPMOST pin yet)."
  }
  fr = @{
    Banner       = "VAULT-HUD // Initialisation de la barre flottante tactique..."
    Checking     = "Verification de l'etat du serveur de telemetrie..."
    StartingSrv  = "Serveur hors ligne - demarrage du serveur en arriere-plan (--bar-only)..."
    ServerReady  = "Serveur de telemetrie actif sur"
    ServerFail   = "Impossible de joindre le serveur de telemetrie dans le delai de 5s."
    NoBrowser    = "Ni Microsoft Edge (msedge.exe) ni Google Chrome (chrome.exe) n'a ete trouve."
    Launching    = "Ouverture de la barre HUD compacte..."
    Pinning      = "Barre flottante VAULT-HUD epinglee au premier plan (Always-On-Top)."
    PinWarn      = "Barre HUD lancee (fenetre non capturee pour l'epinglage TOPMOST)."
  }
}

function Write-Bilingual {
  param(
    [Parameter(Mandatory = $true)][string]$Key,
    [string]$Suffix = "",
    [string]$Color = "Green"
  )
  $enText = $I18n.en[$Key]
  $frText = $I18n.fr[$Key]
  $tail = if ($Suffix) { " $Suffix" } else { "" }
  Write-Host "[EN] $enText$tail" -ForegroundColor $Color
  Write-Host "[FR] $frText$tail" -ForegroundColor DarkGreen
}

function Test-HudServerHealth {
  param([Parameter(Mandatory = $true)][string]$BaseUrl)
  try {
    $healthUri = ($BaseUrl.TrimEnd('/')) + "/health"
    $resp = Invoke-RestMethod -Uri $healthUri -Method Get -TimeoutSec 2 -ErrorAction Stop
    return ($null -ne $resp -and $resp.ok -eq $true)
  } catch {
    return $false
  }
}

function Resolve-FromRuntimeFile {
  param([Parameter(Mandatory = $true)][string]$RuntimeFile)
  if (-not (Test-Path -LiteralPath $RuntimeFile)) {
    return $null
  }
  try {
    $raw = Get-Content -LiteralPath $RuntimeFile -Raw -Encoding UTF8
    $json = $raw | ConvertFrom-Json
    if ($json -and $json.url -and (Test-HudServerHealth -BaseUrl ([string]$json.url))) {
      if ($json.barUrl) { return [string]$json.barUrl }
      return ([string]$json.url).TrimEnd('/') + "/bar"
    }
  } catch {
    return $null
  }
  return $null
}

Write-Bilingual -Key "Banner"

$ProjectRoot = Split-Path -Parent $PSScriptRoot
$ServerBundle = Join-Path $ProjectRoot "dist\server.mjs"
$RuntimePath = Join-Path $DataDir "runtime.json"

$TargetBarUrl = $Url.Trim()

if (-not $TargetBarUrl) {
  Write-Bilingual -Key "Checking"
  $TargetBarUrl = Resolve-FromRuntimeFile -RuntimeFile $RuntimePath

  if (-not $TargetBarUrl -and (Test-HudServerHealth -BaseUrl "http://127.0.0.1:47821")) {
    $TargetBarUrl = "http://127.0.0.1:47821/bar"
  }

  if (-not $TargetBarUrl) {
    Write-Bilingual -Key "StartingSrv" -Color "Yellow"
    $nodeCmd = Get-Command "node.exe" -ErrorAction SilentlyContinue
    $nodePath = if ($nodeCmd) { $nodeCmd.Source } else { "node.exe" }

    if (-not (Test-Path -LiteralPath $DataDir)) {
      New-Item -ItemType Directory -Path $DataDir -Force | Out-Null
    }

    Start-Process -FilePath $nodePath -ArgumentList @(
      "`"$ServerBundle`"",
      "--bar-only",
      "--data_dir=`"$DataDir`""
    ) -WindowStyle Hidden | Out-Null

    $deadline = (Get-Date).AddSeconds(5)
    while ((Get-Date) -lt $deadline) {
      Start-Sleep -Milliseconds 250
      $TargetBarUrl = Resolve-FromRuntimeFile -RuntimeFile $RuntimePath
      if ($TargetBarUrl) { break }
    }

    if (-not $TargetBarUrl) {
      Write-Bilingual -Key "ServerFail" -Color "Red"
      exit 1
    }
  }
}

Write-Bilingual -Key "ServerReady" -Suffix $TargetBarUrl

# Locate Microsoft Edge or Google Chrome
$BrowserCandidates = @(
  (Join-Path ${env:ProgramFiles(x86)} "Microsoft\Edge\Application\msedge.exe"),
  (Join-Path $env:ProgramFiles "Microsoft\Edge\Application\msedge.exe"),
  (Join-Path $env:LOCALAPPDATA "Microsoft\Edge\Application\msedge.exe"),
  (Join-Path $env:ProgramFiles "Google\Chrome\Application\chrome.exe"),
  (Join-Path ${env:ProgramFiles(x86)} "Google\Chrome\Application\chrome.exe"),
  (Join-Path $env:LOCALAPPDATA "Google\Chrome\Application\chrome.exe")
)

$BrowserExe = $null
foreach ($candidate in $BrowserCandidates) {
  if ($candidate -and (Test-Path -LiteralPath $candidate)) {
    $BrowserExe = $candidate
    break
  }
}

if (-not $BrowserExe) {
  foreach ($cmdName in @("msedge.exe", "chrome.exe")) {
    $cmd = Get-Command $cmdName -ErrorAction SilentlyContinue
    if ($cmd) {
      $BrowserExe = $cmd.Source
      break
    }
  }
}

if (-not $BrowserExe) {
  Write-Bilingual -Key "NoBrowser" -Color "Red"
  exit 1
}

Add-Type -AssemblyName System.Windows.Forms
$WorkArea = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
$BarWidth = 1040
$LaunchHeight = 86
$PinnedHeight = 74

$CenterX = [Math]::Max($WorkArea.Left, [int]($WorkArea.Left + ($WorkArea.Width - $BarWidth) / 2))
if ($Position -eq "bottom") {
  $TargetY = [int]($WorkArea.Bottom - $PinnedHeight - 6)
} else {
  $TargetY = [int]($WorkArea.Top + 4)
}

$ProfileDir = Join-Path $env:TEMP "vault-hud-bar-profile"
if (-not (Test-Path -LiteralPath $ProfileDir)) {
  New-Item -ItemType Directory -Path $ProfileDir -Force | Out-Null
}

if (-not ("VaultHudWin32" -as [type])) {
  Add-Type -TypeDefinition @"
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;

public static class VaultHudWin32 {
    public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    [DllImport("user32.dll")]
    public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);

    [DllImport("user32.dll")]
    public static extern bool IsWindowVisible(IntPtr hWnd);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);

    [DllImport("user32.dll")]
    public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

    [DllImport("user32.dll", SetLastError = true)]
    public static extern bool SetWindowPos(
        IntPtr hWnd,
        IntPtr hWndInsertAfter,
        int X,
        int Y,
        int cx,
        int cy,
        uint uFlags
    );

    public static readonly IntPtr HWND_TOPMOST = new IntPtr(-1);
    public const uint SWP_SHOWWINDOW = 0x0040;

    public static IntPtr FindVaultHudBarWindow() {
        IntPtr exactMatch = IntPtr.Zero;
        IntPtr fallbackMatch = IntPtr.Zero;

        EnumWindows((hWnd, lParam) => {
            if (!IsWindowVisible(hWnd)) return true;

            StringBuilder sb = new StringBuilder(512);
            int len = GetWindowText(hWnd, sb, sb.Capacity);
            if (len <= 0) return true;

            string title = sb.ToString();
            if (title.IndexOf("VAULT-HUD // FLOATING BAR", StringComparison.OrdinalIgnoreCase) >= 0) {
                exactMatch = hWnd;
                return false;
            }

            if (title.IndexOf("VAULT-HUD", StringComparison.OrdinalIgnoreCase) >= 0) {
                uint pid = 0;
                GetWindowThreadProcessId(hWnd, out pid);
                if (pid != 0) {
                    try {
                        string procName = Process.GetProcessById((int)pid).ProcessName.ToLowerInvariant();
                        if (procName == "msedge" || procName == "chrome") {
                            fallbackMatch = hWnd;
                        }
                    } catch {
                    }
                }
            }
            return true;
        }, IntPtr.Zero);

        return exactMatch != IntPtr.Zero ? exactMatch : fallbackMatch;
    }

    public static bool PinTopMost(IntPtr hWnd, int x, int y, int cx, int cy) {
        if (hWnd == IntPtr.Zero) return false;
        return SetWindowPos(hWnd, HWND_TOPMOST, x, y, cx, cy, SWP_SHOWWINDOW);
    }
}
"@
}

Write-Bilingual -Key "Launching"

$ExistingHwnd = [VaultHudWin32]::FindVaultHudBarWindow()
if ($ExistingHwnd -eq [IntPtr]::Zero) {
  $BrowserArgs = @(
    "--user-data-dir=`"$ProfileDir`"",
    "--app=$TargetBarUrl",
    "--window-size=$BarWidth,$LaunchHeight",
    "--window-position=$CenterX,$TargetY",
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-extensions"
  )
  Start-Process -FilePath $BrowserExe -ArgumentList $BrowserArgs | Out-Null
}

$Pinned = $false
$PinDeadline = (Get-Date).AddSeconds(5)
while ((Get-Date) -lt $PinDeadline) {
  $Hwnd = [VaultHudWin32]::FindVaultHudBarWindow()
  if ($Hwnd -ne [IntPtr]::Zero) {
    [void][VaultHudWin32]::PinTopMost($Hwnd, $CenterX, $TargetY, $BarWidth, $PinnedHeight)
    $Pinned = $true
    break
  }
  Start-Sleep -Milliseconds 150
}

if ($Pinned) {
  Write-Bilingual -Key "Pinning"
} else {
  Write-Bilingual -Key "PinWarn" -Color "Yellow"
}
