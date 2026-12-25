param(
  [string]$Url = "",
  [string]$DataDir = (Join-Path $env:USERPROFILE ".gemini\antigravity\plugin_data\vault-hud"),
  [ValidateSet("top", "bottom")]
  [string]$Position = "top",
  [switch]$SelfTest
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

function Test-VaultHudBarWindowCandidate {
  param(
    [string]$Title,
    [string]$ProcessName,
    [int]$PidValue,
    [int[]]$AllowedProfilePids = @()
  )
  if ([string]::IsNullOrWhiteSpace($Title)) { return $false }
  $proc = if ($ProcessName) { $ProcessName.ToLowerInvariant() } else { "" }
  if ($proc -ne "msedge" -and $proc -ne "chrome") { return $false }

  # Normal browser tabs append " - Google Chrome" or " - Microsoft Edge" (sometimes with zero-width space U+200B); --app windows do not.
  if ($Title -match "\s-\s(Google Chrome|Microsoft\s*$([char]0x200B)?Edge)\s*$") { return $false }

  # Require exact bar title (never match generic "vault-hud" repo tabs!)
  if (-not $Title.Trim().Equals("VAULT-HUD // FLOATING BAR", [System.StringComparison]::OrdinalIgnoreCase)) {
    return $false
  }

  # If profile PIDs were enumerated, require the window's PID to belong to the dedicated vault-hud-bar-profile process tree
  if ($AllowedProfilePids -and $AllowedProfilePids.Count -gt 0) {
    return ($AllowedProfilePids -contains $PidValue)
  }
  return $true
}

function Get-VaultHudProfilePids {
  try {
    $procs = Get-CimInstance Win32_Process -Filter "Name = 'msedge.exe' OR Name = 'chrome.exe'" -ErrorAction Stop
    $matched = @()
    foreach ($p in $procs) {
      if ($p.CommandLine -and $p.CommandLine -like "*vault-hud-bar-profile*") {
        $matched += [int]$p.ProcessId
      }
    }
    return [int[]]$matched
  } catch {
    return [int[]]@()
  }
}

if ($SelfTest) {
  $cases = @(
    @{ Name = "GitHub tab rejected";       Title = "DrFreeman001/vault-hud - Google Chrome";                   Proc = "chrome"; Pid = 100; Allowed = @(100); Expected = $false },
    @{ Name = "Chrome tab suffix rejected"; Title = "VAULT-HUD // FLOATING BAR - Google Chrome";               Proc = "chrome"; Pid = 100; Allowed = @(100); Expected = $false },
    @{ Name = "Edge tab suffix rejected";   Title = "VAULT-HUD // FLOATING BAR - Microsoft Edge";              Proc = "msedge"; Pid = 100; Allowed = @(100); Expected = $false },
    @{ Name = "Edge ZWSP suffix rejected";  Title = "VAULT-HUD // FLOATING BAR - Microsoft$([char]0x200B) Edge"; Proc = "msedge"; Pid = 100; Allowed = @(100); Expected = $false },
    @{ Name = "Wrong PID rejected";         Title = "VAULT-HUD // FLOATING BAR";                               Proc = "msedge"; Pid = 999; Allowed = @(100); Expected = $false },
    @{ Name = "Panel title rejected";       Title = "VAULT-HUD // TELEMETRY PANEL";                            Proc = "msedge"; Pid = 100; Allowed = @(100); Expected = $false },
    @{ Name = "Non-browser rejected";       Title = "VAULT-HUD // FLOATING BAR";                               Proc = "notepad"; Pid = 100; Allowed = @(100); Expected = $false },
    @{ Name = "Valid bar accepted (PID)";   Title = "VAULT-HUD // FLOATING BAR";                               Proc = "msedge"; Pid = 100; Allowed = @(100, 200); Expected = $true },
    @{ Name = "Valid bar accepted (empty)"; Title = "VAULT-HUD // FLOATING BAR";                               Proc = "chrome"; Pid = 100; Allowed = @(); Expected = $true }
  )

  foreach ($c in $cases) {
    $actual = Test-VaultHudBarWindowCandidate -Title $c.Title -ProcessName $c.Proc -PidValue $c.Pid -AllowedProfilePids $c.Allowed
    if ($actual -ne $c.Expected) {
      Write-Error "SelfTest failed [$($c.Name)]: expected $($c.Expected), got $actual"
      exit 1
    }
  }
  Write-Output "SELFTEST_OK"
  exit 0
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

function Resolve-ActiveBarUrl {
  param([Parameter(Mandatory = $true)][string]$PrimaryDataDir)
  $candidatePaths = @(
    (Join-Path $PrimaryDataDir "runtime.json"),
    (Join-Path $env:USERPROFILE ".gemini\antigravity\plugin_data\vault-hud\runtime.json"),
    (Join-Path $env:USERPROFILE ".gemini\antigravity-cli\plugin_data\vault-hud\runtime.json"),
    (Join-Path $env:USERPROFILE ".gemini\antigravity\vault-hud-data\runtime.json")
  ) | Select-Object -Unique

  $existing = @()
  foreach ($p in $candidatePaths) {
    if (Test-Path -LiteralPath $p) {
      $existing += Get-Item -LiteralPath $p
    }
  }

  $ordered = $existing | Sort-Object -Property LastWriteTimeUtc -Descending
  foreach ($item in $ordered) {
    $resolved = Resolve-FromRuntimeFile -RuntimeFile $item.FullName
    if ($resolved) {
      return $resolved
    }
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
  $TargetBarUrl = Resolve-ActiveBarUrl -PrimaryDataDir $DataDir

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

if (-not ("VaultHudWin32V2" -as [type])) {
  Add-Type -TypeDefinition @"
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;

public static class VaultHudWin32V2 {
    public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    [DllImport("user32.dll")]
    public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);

    [DllImport("user32.dll")]
    public static extern bool IsWindowVisible(IntPtr hWnd);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern int GetClassName(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);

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

    public static IntPtr FindVaultHudBarWindow(int[] allowedPids) {
        IntPtr exactMatch = IntPtr.Zero;

        EnumWindows((hWnd, lParam) => {
            if (!IsWindowVisible(hWnd)) return true;

            StringBuilder cls = new StringBuilder(128);
            int clsLen = GetClassName(hWnd, cls, cls.Capacity);
            if (clsLen <= 0 || !cls.ToString().Equals("Chrome_WidgetWin_1", StringComparison.Ordinal)) {
                return true;
            }

            StringBuilder sb = new StringBuilder(512);
            int len = GetWindowText(hWnd, sb, sb.Capacity);
            if (len <= 0) return true;

            string title = sb.ToString().Trim();
            if (!title.Equals("VAULT-HUD // FLOATING BAR", StringComparison.OrdinalIgnoreCase)) {
                return true;
            }

            uint pid = 0;
            GetWindowThreadProcessId(hWnd, out pid);
            if (pid == 0) return true;

            if (allowedPids != null && allowedPids.Length > 0) {
                if (Array.IndexOf(allowedPids, (int)pid) < 0) {
                    return true;
                }
            }

            try {
                string procName = Process.GetProcessById((int)pid).ProcessName.ToLowerInvariant();
                if (procName == "msedge" || procName == "chrome") {
                    exactMatch = hWnd;
                    return false;
                }
            } catch {
            }

            return true;
        }, IntPtr.Zero);

        return exactMatch;
    }

    public static bool PinTopMost(IntPtr hWnd, int x, int y, int cx, int cy) {
        if (hWnd == IntPtr.Zero) return false;
        return SetWindowPos(hWnd, HWND_TOPMOST, x, y, cx, cy, SWP_SHOWWINDOW);
    }
}
"@
}

Write-Bilingual -Key "Launching"

$ProfilePids = Get-VaultHudProfilePids
$ExistingHwnd = [VaultHudWin32V2]::FindVaultHudBarWindow($ProfilePids)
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
  $ProfilePids = Get-VaultHudProfilePids
  $Hwnd = [VaultHudWin32V2]::FindVaultHudBarWindow($ProfilePids)
  if ($Hwnd -ne [IntPtr]::Zero) {
    [void][VaultHudWin32V2]::PinTopMost($Hwnd, $CenterX, $TargetY, $BarWidth, $PinnedHeight)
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
