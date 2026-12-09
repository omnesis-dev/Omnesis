# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (c) 2026 Adrien Conrath

# Samples a hosted Windows runner's memory, commit charge, CPU, free disk,
# DNS answers and largest processes into a file, so a lane that exhausts the machine
# leaves a record of how it got there. -Summarize prints that record with its
# extremes; the sampler itself writes only to the file.
param(
  [Parameter(Mandatory)] [string] $Path,
  [int] $IntervalSeconds = 15,
  [int] $Top = 6,
  [switch] $Summarize
)
$ErrorActionPreference = 'Stop'
$GiB = 1GB

function Format-GiB([double] $bytes) { '{0:N1}' -f ($bytes / $GiB) }

function Get-ProcessTag([string] $name, [string] $commandLine) {
  if (-not $commandLine) { return $name }
  if ($commandLine -match 'vitest[\\/]vitest\.mjs') { return "${name}:vitest" }
  if ($commandLine -match 'vitest[\\/]dist[\\/]') { return "${name}:vitest-worker" }
  # Name the first repository script a process runs, never its arguments.
  $script = [regex]::Matches($commandLine, '[^\s"'']+\.(?:[cm]?[jt]s)\b') |
    ForEach-Object Value | Where-Object { $_ -notmatch 'node_modules' } | Select-Object -First 1
  if ($script) { return "${name}:$(Split-Path -Leaf $script)" }
  return $name
}

function Write-Sample {
  $os = Get-CimInstance Win32_OperatingSystem
  $total = [double] $os.TotalVisibleMemorySize * 1KB
  $available = [double] $os.FreePhysicalMemory * 1KB
  $commitLimit = [double] $os.TotalVirtualMemorySize * 1KB
  $commitUsed = $commitLimit - [double] $os.FreeVirtualMemory * 1KB
  $cpu = (Get-CimInstance Win32_Processor | Measure-Object LoadPercentage -Average).Average
  # Tests write to the profile temporary directory on C: and to the runner's
  # scratch directory, which may be another volume.
  $drives = @('C', ($env:RUNNER_TEMP ?? 'C:').Substring(0, 1)) | Select-Object -Unique |
    ForEach-Object { '{0}: {1}' -f $_, (Format-GiB (Get-PSDrive -Name $_).Free) }
  # Every resolver on the runner, its own connection to GitHub included, asks
  # the job's loopback DNS proxy; record whether it still answers.
  $dns = [Diagnostics.Stopwatch]::StartNew()
  try {
    $null = Resolve-DnsName -Name github.com -Type A -Server 127.0.0.1 -DnsOnly -QuickTimeout -ErrorAction Stop
    $dnsResult = "$($dns.ElapsedMilliseconds) ms"
  } catch {
    $dnsResult = 'FAILED'
  }
  $processes = Get-Process
  $node = @($processes | Where-Object ProcessName -eq 'node')
  $nodePrivate = ($node | Measure-Object PrivateMemorySize64 -Sum).Sum
  $commandLines = @{}
  foreach ($p in Get-CimInstance Win32_Process -Property ProcessId, CommandLine) {
    $commandLines[[int] $p.ProcessId] = $p.CommandLine
  }
  $largest = $processes | Sort-Object PrivateMemorySize64 -Descending | Select-Object -First $Top |
    ForEach-Object {
      '{0}#{1} {2}/{3}' -f (Get-ProcessTag $_.ProcessName $commandLines[$_.Id]), $_.Id,
        (Format-GiB $_.PrivateMemorySize64), (Format-GiB $_.WorkingSet64)
    }
  '{0} ram {1}/{2} GiB avail {3} commit {4}/{5} GiB cpu {6}% disk free {7} GiB dns {11} procs {8} node {9} ({10} GiB) | {12}' -f
    (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ'),
    (Format-GiB ($total - $available)), (Format-GiB $total), (Format-GiB $available),
    (Format-GiB $commitUsed), (Format-GiB $commitLimit), [int] $cpu,
    ($drives -join ' '), $processes.Count, $node.Count, (Format-GiB $nodePrivate),
    $dnsResult, ($largest -join '; ')
}

if ($Summarize) {
  if (-not (Test-Path $Path)) {
    Write-Host "No resource samples at $Path"
    exit 0
  }
  $samples = @(Get-Content $Path | Where-Object { $_ -match ' avail ([\d.]+) commit ([\d.]+)/([\d.]+) GiB' })
  if ($samples.Count -eq 0) {
    Write-Host 'No resource samples were recorded'
    exit 0
  }
  $parsed = $samples | ForEach-Object {
    $null = $_ -match ' avail ([\d.]+) commit ([\d.]+)/([\d.]+) GiB.* node (\d+) \(([\d.]+) GiB\)'
    [pscustomobject]@{
      Line = $_; Available = [double] $Matches[1]; Commit = [double] $Matches[2]
      CommitLimit = [double] $Matches[3]; Node = [int] $Matches[4]; NodeGiB = [double] $Matches[5]
    }
  }
  $low = $parsed | Sort-Object Available | Select-Object -First 1
  $high = $parsed | Sort-Object Commit -Descending | Select-Object -First 1
  $mostNode = $parsed | Sort-Object Node -Descending | Select-Object -First 1
  $dnsFailures = @($parsed | Where-Object { $_.Line -match ' dns FAILED ' })
  Write-Host ("[resources] {0} samples; lowest available memory {1} GiB; highest commit {2}/{3} GiB; most Node processes {4}; DNS failures {5}" -f
    $parsed.Count, $low.Available, $high.Commit, $high.CommitLimit, $mostNode.Node, $dnsFailures.Count)
  if ($dnsFailures.Count) { Write-Host "[resources] first DNS failure: $($dnsFailures[0].Line)" }
  Write-Host "[resources] lowest available: $($low.Line)"
  Write-Host "[resources] highest commit:   $($high.Line)"
  Write-Host "[resources] most Node:        $($mostNode.Line)"
  Write-Host '::group::All resource samples'
  Get-Content $Path | Write-Host
  Write-Host '::endgroup::'
  exit 0
}

New-Item -ItemType File -Force $Path | Out-Null
while ($true) {
  try {
    Write-Sample | Add-Content -Path $Path -Encoding utf8
  } catch {
    "{0} sample failed: {1}" -f (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ'), $_.Exception.Message |
      Add-Content -Path $Path -Encoding utf8
  }
  Start-Sleep -Seconds $IntervalSeconds
}
