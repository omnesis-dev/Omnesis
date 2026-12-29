// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { WINDOWS_JOB_NATIVE_SOURCE } from "./native/windows-job-source.js";
import { windowsPowerShellExecutable } from "./windows-powershell.js";

/** Whether Windows gives an order at all, then whether the parent or a child started later. */
const FIXTURE = String.raw`
  public static string FixtureStartOrder(int parentPid) {
    ulong own;int size;bool known=NtQueryInformationProcess(GetCurrentProcess(),92,out own,8,out size)==0 && size==8 && own>0;
    IntPtr parent=OpenProcess(SYNCHRONIZE|QUERY,false,(uint)parentPid);
    using(var child=System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo("cmd.exe","/c exit") { UseShellExecute=false })) {
      string answer=(known?1:0)+","+(StartedAfterThisProcess(parent)?1:0)+","+(StartedAfterThisProcess(child.Handle)?1:0);
      child.WaitForExit();return answer;
    }
  }
`;
const CLASS = "public static partial class OmnesisProcessJob {";

/**
 * A helper refuses a parent that started after it: that is another program
 * under a reused process number. The order comes from Windows rather than from
 * start times, which a clock set back would turn round.
 */
describe.runIf(process.platform === "win32")("the start order of processes", () => {
  it("is given by Windows, with the parent first and a child last", () => {
    expect(WINDOWS_JOB_NATIVE_SOURCE).toContain(CLASS);
    const answer = execFileSync(
      windowsPowerShellExecutable(),
      [
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "$ErrorActionPreference='Stop';Add-Type -TypeDefinition ([Console]::In.ReadToEnd());[Console]::Out.Write([OmnesisProcessJob]::FixtureStartOrder([int]$env:OMNESIS_FIXTURE_PARENT));",
      ],
      {
        encoding: "utf8",
        env: { ...process.env, OMNESIS_FIXTURE_PARENT: String(process.pid) },
        input: WINDOWS_JOB_NATIVE_SOURCE.replace(CLASS, `${CLASS}${FIXTURE}`),
        timeout: 60_000,
        windowsHide: true,
      },
    );
    expect(answer).toBe("1,0,1");
  }, 90_000);
});
