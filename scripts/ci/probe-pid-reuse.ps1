$ErrorActionPreference = 'Continue'
python --version
$base = Get-Content (Join-Path $env:RUNNER_TEMP 'production-network/baseline.json') -Raw | ConvertFrom-Json
Write-Host "[dns] proxy pid $($base.pid) alive: $([bool](Get-Process -Id $base.pid -ErrorAction SilentlyContinue))"
Write-Host "::notice title=live annotation probe::emitted at $((Get-Date).ToUniversalTime().ToString('o'))"
function Probe([string] $label) {
  $sw = [Diagnostics.Stopwatch]::StartNew()
  try { $r = Resolve-DnsName -Name "github.com" -Server 127.0.0.1 -Type A -DnsOnly -QuickTimeout -ErrorAction Stop; $ok = "ok $(@($r).Count) records" } catch { $ok = "FAILED $($_.Exception.Message)" }
  Write-Host ("[dns] {0}: {1} in {2} ms; proxy alive {3}" -f $label, $ok, $sw.ElapsedMilliseconds, [bool](Get-Process -Id $base.pid -ErrorAction SilentlyContinue))
}
Probe 'before'
$js = @'
const dgram = require("node:dgram");
function query(id, name) {
  const header = Buffer.from([id >> 8, id & 255, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0]);
  const labels = name.split(".").map((l) => Buffer.concat([Buffer.from([l.length]), Buffer.from(l)]));
  return Buffer.concat([header, ...labels, Buffer.from([0, 0, 1, 0, 1])]);
}
let sent = 0;
(async () => {
  for (let i = 0; i < Number(process.argv[1]); i++) {
    const s = dgram.createSocket("udp4");
    await new Promise((r) => s.send(query(i, `n${i}-${Date.now()}.github.com`), 53, "127.0.0.1", r));
    s.close(); sent++;
  }
  console.log(`[dns] sent ${sent} abandoned queries`);
})();
'@
node -e $js 5
Start-Sleep 3
Probe 'after 5 abandoned queries'
node -e $js 200
Start-Sleep 5
Probe 'after 200 more abandoned queries'
Start-Sleep 5
Probe 'later'
Start-Sleep 150
Probe 'end'
