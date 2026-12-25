# Measures whether the limits hold, with programs that would otherwise use everything they can get.
$ErrorActionPreference = 'Stop'
$node = (Get-Command node).Source
$folder = New-Item -ItemType Directory (Join-Path ([IO.Path]::GetTempPath()) "limits-$PID")
$code = 'JobObject.cs', 'GraphicsLimit.cs' | ForEach-Object {
  $file = Join-Path $folder $_
  Set-Content $file ((Get-Content "$PSScriptRoot\..\host\$_" -Raw) -replace 'internal sealed class', 'public sealed class')
  $file
}
Add-Type -Path $code -IgnoreWarnings
$threads = [Environment]::ProcessorCount

function Start-Busy($Job, $Program) {
  $process = Start-Process $Program '-e "for(;;);"' -PassThru -WindowStyle Hidden
  $Job.Add($process)
  $process
}
function Measure-Share($Processes) {
  Start-Sleep 2
  $sum = { ($Processes | ForEach-Object { $_.Refresh(); $_.TotalProcessorTime.TotalSeconds } | Measure-Object -Sum).Sum }
  $before = & $sum
  $watch = [Diagnostics.Stopwatch]::StartNew()
  Start-Sleep 8
  ((& $sum) - $before) / $watch.Elapsed.TotalSeconds
}
function Assert-Near($What, $Value, $Expected) {
  if ([Math]::Abs($Value - $Expected) -gt $Expected * 0.2) { throw ('FAILED: {0} is {1:n0}% instead of {2:n0}%' -f $What, ($Value * 100), ($Expected * 100)) }
  'ok   {0} stays at {1:n0}% with a limit of {2:n0}%' -f $What, ($Value * 100), ($Expected * 100)
}

$job = [ImmichForWindows.JobObject]::new()
$busy = 1..$threads | ForEach-Object { Start-Busy $job $node }
foreach ($percent in 30, 60) {
  $job.SetLimits($percent, 4GB)
  Assert-Near 'the processor' ((Measure-Share $busy) / $threads) ($percent / 100)
}
$job.Dispose()
Start-Sleep 1
if ($busy | Where-Object { -not $_.HasExited }) { throw 'FAILED: programs are left after closing' }

$job = [ImmichForWindows.JobObject]::new()
$limit = [ImmichForWindows.GraphicsLimit]::new($job)
$copy = Join-Path $folder 'ffmpeg.exe'
Copy-Item $node $copy
$converter = @(Start-Busy $job $copy)
$other = @(Start-Busy $job $node)
$limit.Set(50)
Assert-Near 'converting videos' (Measure-Share $converter) 0.5
Assert-Near 'everything else' (Measure-Share $other) 1
$limit.Set(100)
Assert-Near 'converting videos' (Measure-Share $converter) 1
$limit.Dispose()
$job.Dispose()
