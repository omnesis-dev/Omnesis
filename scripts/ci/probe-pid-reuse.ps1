$ErrorActionPreference = 'Continue'
$all = Get-CimInstance Win32_Process
$byId = @{}; foreach ($p in $all) { $byId[[int]$p.ProcessId] = $p }
foreach ($name in 'Runner.Listener.exe','Runner.Worker.exe','Runner.Listener','provisioner.exe') {
  foreach ($p in $all | Where-Object Name -eq $name) {
    $parent = $byId[[int]$p.ParentProcessId]
    Write-Host ("[lineage] {0} pid {1} created {2} parent {3} {4}" -f $p.Name, $p.ProcessId, $p.CreationDate, $p.ParentProcessId,
      ($(if ($parent) { "alive: $($parent.Name) created $($parent.CreationDate)" } else { 'DEAD' })))
  }
}
$orphans = $all | Where-Object { -not $byId.ContainsKey([int]$_.ParentProcessId) }
Write-Host "[lineage] processes whose parent PID is not running: $($orphans.Count)"
$orphans | ForEach-Object { Write-Host ("  {0} pid {1} parent {2}" -f $_.Name, $_.ProcessId, $_.ParentProcessId) }

# Does taskkill /T follow a stale parent PID to an unrelated process?
$parent = Start-Process pwsh -PassThru -WindowStyle Hidden -ArgumentList '-NoProfile','-Command','Start-Process ping -WindowStyle Hidden -ArgumentList ''-n'',''900'',''127.0.0.1''; Start-Sleep 900'
Start-Sleep 5
$child = Get-CimInstance Win32_Process -Filter "ParentProcessId=$($parent.Id) AND Name='PING.EXE'"
Write-Host "[taskkill] parent $($parent.Id), orphan-to-be $($child.ProcessId)"
Stop-Process -Id $parent.Id -Force
Start-Sleep 1
$target = $parent.Id; $hit = $null; $tries = 0
$deadline = (Get-Date).AddSeconds(150)
while (-not $hit -and (Get-Date) -lt $deadline) {
  $batch = 1..20 | ForEach-Object { Start-Process ping -PassThru -WindowStyle Hidden -ArgumentList '-n','900','127.0.0.1' }
  $tries += 20
  foreach ($p in $batch) { if ($p.Id -eq $target) { $hit = $p } else { Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue } }
}
if (-not $hit) { Write-Host "[taskkill] PID $target not reused after $tries processes"; exit 0 }
Write-Host "[taskkill] PID $target reused by a new process after $tries processes"
$before = [bool](Get-Process -Id $child.ProcessId -ErrorAction SilentlyContinue)
taskkill /PID $target /T /F
Start-Sleep 1
$after = [bool](Get-Process -Id $child.ProcessId -ErrorAction SilentlyContinue)
Write-Host "[taskkill] unrelated orphan alive before: $before, after taskkill /T of the reused PID: $after"
