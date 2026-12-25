param([string]$Grep)
$ErrorActionPreference = 'Stop'
if ([IO.DriveInfo]::new('C').AvailableFreeSpace -lt 3GB) { throw 'Low disk space for browser tests.' }
$ports = @(4010, 5178, 8080, 9000, 9099, 4400, 4500, 9150)
function Test-Listeners {
    [Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners() |
        Where-Object { $ports -contains $_.Port }
}
if (Test-Listeners) { throw 'A required local test port is already in use.' }
$started = Get-Date
$env:CI = 'true'
$env:CAPTAIN_CAMPUS_BROWSER_TEST = '1'
$env:FIREBASE_PROJECT_ID = 'demo-captain-campus'
$env:FIREBASE_AUTH_EMULATOR_HOST = '127.0.0.1:9099'
$env:FIRESTORE_EMULATOR_HOST = '127.0.0.1:8080'
$env:FIREBASE_DATABASE_EMULATOR_HOST = '127.0.0.1:9000'
$env:JAVA_TOOL_OPTIONS = '-Xmx640m -XX:ActiveProcessorCount=2'
foreach ($name in 'FIREBASE_SERVICE_ACCOUNT_PATH','FIREBASE_CLIENT_EMAIL','FIREBASE_PRIVATE_KEY','FIREBASE_DATABASE_URL','FIREBASE_CONFIG','GOOGLE_APPLICATION_CREDENTIALS','GPS_DEVICE_SECRET') {
    [Environment]::SetEnvironmentVariable($name, $null, 'Process')
}
if ($Grep -and $Grep -notmatch '^[A-Za-z0-9 ()|_-]+$') { throw 'Unsupported test-name filter.' }
$directory = 'test-results/admin-e2e/' + $started.ToString('yyyyMMdd-HHmmss')
$testCommand = "node node_modules/playwright/cli.js test --output $directory"
if ($Grep) { $testCommand += ' --grep "' + $Grep + '"' }
$workspace = if ($PSScriptRoot) { Split-Path -Parent $PSScriptRoot } else { (Get-Location).Path }
if (!(Test-Path -LiteralPath (Join-Path $workspace 'firebase\firebase.batch-b.json'))) {
    throw 'Run the browser test command from the Captain Campus workspace.'
}
Push-Location $workspace
try {
    firebase.cmd emulators:exec --non-interactive --project demo-captain-campus --config firebase/firebase.batch-b.json --only auth,firestore,database $testCommand
    $result = $LASTEXITCODE
} finally {
    $owners = @(netstat.exe -ano -p TCP | ForEach-Object {
        if ($_ -match '^\s*TCP\s+127\.0\.0\.1:(8080|9000|9150)\s+\S+\s+LISTENING\s+(\d+)\s*$') { [int]$Matches[2] }
    } | Sort-Object -Unique)
    foreach ($ownerId in $owners) {
        $process = Get-Process -Id $ownerId -ErrorAction SilentlyContinue
        if (!$process) { continue }
        $details = Get-CimInstance Win32_Process -Filter "ProcessId = $ownerId"
        if ($process.ProcessName -ne 'java' -or $process.StartTime -lt $started -or
            $details.CommandLine -notmatch 'cloud-firestore-emulator|firebase-database-emulator') {
            throw 'A leftover listener was not confirmed as an emulator started by this run.'
        }
        Stop-Process -Id $ownerId -ErrorAction Stop
        Wait-Process -Id $ownerId -Timeout 10 -ErrorAction SilentlyContinue
    }
    if (Test-Listeners) { throw 'A local test port remains open.' }
    Pop-Location
    Write-Output 'Local browser and emulator ports released.'
}
exit $result
