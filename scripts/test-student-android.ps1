param(
    [string[]]$Flow = @(),
    [switch]$Seed,
    [switch]$CompactDark
)

$ErrorActionPreference = 'Stop'
$workspace = if ($PSScriptRoot) { Split-Path -Parent $PSScriptRoot } else { (Get-Location).Path }
Push-Location $workspace
try {
    if ([IO.DriveInfo]::new('C:\').AvailableFreeSpace -lt 2350MB) { throw 'Insufficient C: space for the device tests.' }
    $ports = 4010, 8080, 9000, 9099
    $listeners = @([Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners() |
        Where-Object { $_.Port -in $ports })
    if ($listeners.Count -ne $ports.Count -or ($listeners | Where-Object { $_.Address.ToString() -ne '127.0.0.1' })) {
        throw 'All four test services must listen on Windows loopback.'
    }
    if ((Invoke-RestMethod 'http://127.0.0.1:4010/api/v1/health' -TimeoutSec 5).data.status -ne 'ok') {
        throw 'The local fixture API is unavailable.'
    }

    $properties = ConvertFrom-StringData ((Get-Content apps/student_app/android/local.properties -Raw) -replace '\\','/')
    $env:ANDROID_HOME = $properties['sdk.dir']
    $env:ANDROID_SDK_ROOT = $env:ANDROID_HOME
    $env:JAVA_HOME = 'C:\Program Files\Java\jdk-23'
    $env:PATH = (Join-Path $env:ANDROID_HOME 'platform-tools') + ';' + $env:PATH
    $env:MAESTRO_CLI_NO_ANALYTICS = 'true'
    $env:MAESTRO_DISABLE_UPDATE_CHECK = 'true'
    $env:MAESTRO_CLI_ANALYSIS_NOTIFICATION_DISABLED = 'true'
    $env:MAESTRO_OPTS = '-Xmx768m -XX:ActiveProcessorCount=3'
    $adb = Join-Path $env:ANDROID_HOME 'platform-tools/adb.exe'
    $serial = 'ZA2234MTRZ'
    if ((& $adb -s $serial get-state) -ne 'device') { throw 'The approved Android target is not connected.' }
    $mappings = @(& $adb -s $serial reverse --list)
    foreach ($mapping in 'tcp:4000 tcp:4010','tcp:9099 tcp:9099','tcp:8080 tcp:8080','tcp:9000 tcp:9000') {
        if (!($mappings -match ('\s' + [regex]::Escape($mapping) + '\s*$'))) { throw 'An expected USB tunnel is missing.' }
    }
    $apk = 'apps/student_app/build/app/outputs/flutter-apk/app-debug.apk'
    $aapt = Join-Path $env:ANDROID_HOME 'build-tools/36.0.0/aapt.exe'
    $resources = (& $aapt dump --values resources $apk) -join [Environment]::NewLine
    if ($LASTEXITCODE -ne 0 -or $resources -notmatch '(?s)string/project_id:.*?demo-captain-campus') {
        throw 'The APK does not contain the required demo Firebase project.'
    }
    $sha = (Get-FileHash -LiteralPath $apk -Algorithm SHA256).Hash
    $base = (& $adb -s $serial shell pm path com.captaincampus.student |
        Where-Object { $_ -match '^package:.+/base\.apk$' } | Select-Object -First 1)
    if (!$base -or [string](& $adb -s $serial shell toybox sha256sum $base.Substring(8)) -notmatch ('^' + $sha + '\s')) {
        throw 'The installed package does not match the local test APK.'
    }

    $env:NODE_ENV = 'test'
    $env:FIREBASE_PROJECT_ID = 'demo-captain-campus'
    $env:FIREBASE_AUTH_EMULATOR_HOST = '127.0.0.1:9099'
    $env:FIRESTORE_EMULATOR_HOST = '127.0.0.1:8080'
    $env:FIREBASE_DATABASE_EMULATOR_HOST = '127.0.0.1:9000'
    foreach ($key in 'NODE_OPTIONS','GOOGLE_APPLICATION_CREDENTIALS','FIREBASE_CONFIG','FIREBASE_SERVICE_ACCOUNT_PATH','FIREBASE_CLIENT_EMAIL','FIREBASE_PRIVATE_KEY','GPS_DEVICE_SECRET','MAESTRO_CLOUD_API_KEY') {
        [Environment]::SetEnvironmentVariable($key,$null,'Process')
    }
    if ($Seed) {
        & node node_modules/tsx/dist/cli.mjs tests/student-e2e/seed.ts
        if ($LASTEXITCODE -ne 0) { throw 'The demo fixtures could not be seeded.' }
    }
    $fixture = Get-Content -LiteralPath 'tests/admin-e2e/fixtures.ts' -Raw
    $email = [regex]::Match($fixture, "const studentEmail = '([a-zA-Z0-9@.-]+)'").Groups[1].Value
    $password = [regex]::Match($fixture, "const password = '([a-zA-Z0-9-]+)'").Groups[1].Value
    if (!$email.EndsWith('@example.test') -or !$password.StartsWith('synthetic-')) { throw 'Synthetic credentials are unavailable.' }
    $runId = Get-Date -Format 'yyyyMMdd-HHmmss'
    $directory = Join-Path $workspace "test-results\student-e2e\$runId"
    $flows = Get-ChildItem -LiteralPath 'tests/student-e2e/flows' -Filter '*.yaml' |
        Where-Object { (!$Flow -and $_.BaseName -ne '09-compact') -or $_.BaseName -in $Flow } |
        Sort-Object Name
    if (!$flows) { throw 'No matching student flows.' }
    $cli = 'D:\DevelopmentTools\Maestro\maestro\bin\maestro.bat'
    if ($CompactDark) {
        if ($flows.Count -ne 1 -or $flows[0].BaseName -ne '09-compact') { throw 'Select only 09-compact for the display test.' }
        $nightState = [string](& $adb -s $serial shell cmd uimode night)
        if ($nightState -notmatch '^Night mode: (yes|no|auto)\s*$') { throw 'The original night mode cannot be restored safely.' }
        $originalNight = $Matches[1]
        $display = (& $adb -s $serial shell wm density) -join "`n"
        if ($display -notmatch 'Physical density: (\d+)') { throw 'Cannot identify the original Android display density.' }
        $physicalDensity = [int]$Matches[1]
        $originalDensity = 'reset'
        $baseDensity = $physicalDensity
        if ($display -match 'Override density: (\d+)') {
            $originalDensity = $Matches[1]
            $baseDensity = [int]$originalDensity
        }
        $restoreDisplay = $true
        & $adb -s $serial shell cmd uimode night yes | Out-Null
        if ($LASTEXITCODE -ne 0) { throw 'Could not enable Android night mode.' }
        & $adb -s $serial shell wm density ([int]($baseDensity * 1.25)) | Out-Null
        if ($LASTEXITCODE -ne 0) { throw 'Could not configure the compact display.' }
    }
    if ([IO.DriveInfo]::new('C:\').AvailableFreeSpace -lt 2350MB) { throw 'Stopped as C: approached 2 GiB free.' }
    New-Item -ItemType Directory -Path $directory -Force | Out-Null
    $log = Join-Path $directory 'console.log'
    $report = Join-Path $directory 'junit.xml'
    $paths = @($flows | ForEach-Object FullName)
    Write-Output "Artifacts $directory"
    & $cli --device $serial --no-ansi test --debug-output=$directory --test-output-dir=$directory --format=JUNIT "--output=$report" `
        -e "STUDENT_EMAIL=$email" -e "STUDENT_PASSWORD=$password" -e "REGISTRATION_EMAIL=maestro-$runId@example.test" `
        @paths *> $log
    $maestroExit = $LASTEXITCODE
    if (Test-Path -LiteralPath $report) {
        $junit = [xml](Get-Content -LiteralPath $report -Raw)
        foreach ($case in $junit.SelectNodes('//testcase')) {
            $status = if ($case.failure -or $case.error) { 'FAIL' } elseif ($case.skipped) { 'SKIP' } else { 'PASS' }
            Write-Output "$status $($case.name)"
        }
    }
    if ($maestroExit -eq 0 -and $CompactDark) {
        $screenshot = Get-ChildItem -LiteralPath $directory -Filter 'compact-dashboard.png' -Recurse | Select-Object -First 1
        if (!$screenshot) { throw 'The compact test did not capture the dashboard.' }
        Add-Type -AssemblyName System.Drawing
        $picture = [Drawing.Bitmap]::new($screenshot.FullName)
        try {
            $surface = 0
            $samples = 0
            for ($y = [int]($picture.Height * .1); $y -lt $picture.Height * .85; $y += 15) {
                for ($x = 15; $x -lt $picture.Width - 15; $x += 15) {
                    $pixel = $picture.GetPixel($x,$y)
                    ++$samples
                    if ($pixel.R -ge 244 -and $pixel.G -ge 246 -and $pixel.B -ge 250) { ++$surface }
                }
            }
        } finally { $picture.Dispose() }
        if ($surface -lt $samples * .5) { throw 'The dashboard does not have a light surface under Android night mode.' }
        Write-Output 'The compact dashboard retained its light surface under Android night mode.'
    }
    exit $maestroExit
} finally {
    if ($restoreDisplay) {
        & $adb -s $serial shell wm density $originalDensity | Out-Null
        $densityRestored = $LASTEXITCODE -eq 0
        & $adb -s $serial shell cmd uimode night $originalNight | Out-Null
        if (!$densityRestored -or $LASTEXITCODE -ne 0) { Write-Error 'Original Android display settings could not be restored.' }
    }
    Pop-Location
}
