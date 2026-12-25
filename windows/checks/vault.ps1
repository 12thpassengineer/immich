# Finds out whether Immich works on an encrypted vault: cppcryptfs (the gocryptfs format) on the Dokany driver.
param([ValidateSet('basics', 'photos', 'everything')] [string] $Part)
$ErrorActionPreference = 'Stop'
$temp = $env:RUNNER_TEMP
$tools = (New-Item -ItemType Directory "$temp\vault-tools").FullName
$cipher = (New-Item -ItemType Directory "$temp\cipher").FullName
$work = (New-Item -ItemType Directory "$temp\work").FullName
$password = 'test-only-vault-password'

function Get-Tool($Url, $Sha256) {
  $file = Join-Path $tools (Split-Path $Url -Leaf)
  Invoke-WebRequest $Url -OutFile $file
  if ((Get-FileHash $file).Hash -ne $Sha256) { throw "$file is not the expected file" }
  $file
}
function Assert($Condition, $What) {
  if (-not $Condition) { throw "FAILED: $What" }
  Write-Host "ok   $What"
}

$cppcryptfs = 'https://github.com/bailey27/cppcryptfs/releases/download/v1.4.5.2'
$program = Get-Tool "$cppcryptfs/cppcryptfs.exe" 'e8721d8ad7f6c1c9c4b07442adf3a309e3e65516e1e9c579e1840817d4974b1f'
$control = Get-Tool "$cppcryptfs/cppcryptfsctl.exe" '587be2317a762ba8bc0f374cff97530d38bafa9db033ad7690a9dc521d2651f5'
$driver = Get-Tool 'https://github.com/dokan-dev/dokany/releases/download/v2.3.1.1000/Dokan_x64.msi' '69ff8cb37bfec3a75921c85ffd1c6370b50a9ec4ecef2cf3a009d488dcbf5465'
foreach ($file in $program, $control, $driver) { Write-Host "     $(Split-Path $file -Leaf): signature $((Get-AuthenticodeSignature $file).Status)" }

$setup = Start-Process msiexec -ArgumentList '/i', "`"$driver`"", '/quiet', '/norestart' -Wait -PassThru
Write-Host "     driver installer: $($setup.ExitCode)"
Assert ($setup.ExitCode -eq 0) 'the driver installs without a restart'

function Open-Vault($Secret = $password) {
  if (-not (Get-Process cppcryptfs -ErrorAction SilentlyContinue)) {
    Start-Process $program '--tray'
    Start-Sleep 2
  }
  & $control "--mount=$cipher" --drive=V "--password=$Secret" | Out-Host
  $LASTEXITCODE
}
$password, $password | & $control "--init=$cipher" | Out-Host
Assert (Test-Path "$cipher\gocryptfs.conf") 'a vault can be created'
Assert ((Open-Vault 'wrong') -ne 0 -and -not (Test-Path V:\)) 'a wrong password opens nothing'
$watch = [Diagnostics.Stopwatch]::StartNew()
Assert ((Open-Vault) -eq 0 -and (Test-Path V:\)) 'the right password opens it'
Write-Host "     in $($watch.ElapsedMilliseconds) ms"

if ($Part -eq 'basics') {
  Set-Content V:\secret-name.txt 'very secret content'
  $found = Get-ChildItem $cipher -Recurse -File | Where-Object { $_.Name -match 'secret' -or [IO.File]::ReadAllText($_.FullName).Contains('very secret') }
  Assert (-not $found) 'names and content are encrypted on the drive'

  $key = $password | & $control "--printmasterkey=$cipher" 2>&1 | Out-String
  Write-Host ($key -replace '[0-9a-f]{8}', 'xxxxxxxx')
  Assert ($key -match '[0-9a-f]{8}-') 'the recovery key can be shown'

  function Measure-Folder($Folder) {
    $data = [byte[]]::new(64MB)
    [Random]::new(1).NextBytes($data)
    $small = [byte[]]::new(20KB)
    $write = Measure-Command { 1..8 | ForEach-Object { [IO.File]::WriteAllBytes("$Folder\big$_.bin", $data) } }
    $read = Measure-Command { 1..8 | ForEach-Object { [void][IO.File]::ReadAllBytes("$Folder\big$_.bin") } }
    $many = Measure-Command { 1..500 | ForEach-Object { [IO.File]::WriteAllBytes("$Folder\small$_.bin", $small) } }
    Write-Host ("     {0}: write {1:n0} MB/s, read {2:n0} MB/s, 500 small files in {3:n1} s" -f $Folder, (512 / $write.TotalSeconds), (512 / $read.TotalSeconds), $many.TotalSeconds)
  }
  Measure-Folder $work
  Measure-Folder 'V:'

  $hash = (Get-FileHash V:\big1.bin).Hash
  Stop-Process -Name cppcryptfs -Force
  Start-Sleep 3
  Assert (-not (Test-Path V:\secret-name.txt)) 'the files are out of reach when the vault program is killed'
  Assert ((Open-Vault) -eq 0) 'it opens again after being killed'
  Assert ((Get-FileHash V:\big1.bin).Hash -eq $hash) 'the files are unchanged'
  & $control --unmount=V --force | Out-Host
  Assert (-not (Test-Path V:\)) 'it can be locked'
  exit 0
}

gh run download $env:TESTED_RUN --repo $env:GITHUB_REPOSITORY --name Immich-Setup --dir "$temp\installer"
$app = "$temp\Immich"
$installer = Start-Process "$temp\installer\Immich-Setup.exe" -ArgumentList '/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', "/DIR=`"$app`"" -Wait -PassThru
Assert ($installer.ExitCode -eq 0 -and (Test-Path "$app\Immich.exe")) 'the tested app is installed'
git worktree add "$temp\tested" $env:TESTED_COMMIT
$test = "$temp\tested\windows\checks\whole-app.mjs"
if ($Part -eq 'photos') {
  $code = Get-Content $test -Raw
  $location = "path.join(work, 'New photos')"
  if (-not $code.Contains($location)) { throw 'the test has changed' }
  Set-Content $test $code.Replace($location, "'V:\\New photos'")
} else {
  $work = (New-Item -ItemType Directory 'V:\work').FullName
}

$samples = (New-Item -ItemType Directory "$temp\samples").FullName
Add-Type -AssemblyName System.Drawing
$image = [System.Drawing.Bitmap]::new(1200, 800)
[System.Drawing.Graphics]::FromImage($image).Clear([System.Drawing.Color]::SteelBlue)
$image.Save("$samples\plain.jpg", [System.Drawing.Imaging.ImageFormat]::Jpeg)
$image.Save("$samples\other.png", [System.Drawing.Imaging.ImageFormat]::Png)
& "$app\ffmpeg\ffmpeg.exe" -v error -f lavfi -i testsrc=duration=3:size=640x360:rate=25 -pix_fmt yuv420p "$samples\clip.mp4"
$watch.Restart()
node $test $app $work $samples
if ($LASTEXITCODE -ne 0) { throw "FAILED: Immich with $Part inside the vault" }
Assert $true "Immich works with $Part inside the vault, in $([int]$watch.Elapsed.TotalSeconds) s"
