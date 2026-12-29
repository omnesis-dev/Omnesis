// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { existsSync } from "node:fs";
import { win32 } from "node:path";
import { getEnvironmentData, setEnvironmentData } from "node:worker_threads";
import {
  windowsPowerShellExecutable,
  windowsWorkerOwnerStart,
  windowsEnvironmentValue,
  type WindowsProcessStartFailure,
} from "./windows-powershell.js";
import { WINDOWS_CACHE_BOOTSTRAP_SCRIPT } from "./native/windows-cache-bootstrap-source.js";
import {
  WINDOWS_WORKER_CONFIG,
  WINDOWS_WORKER_MANIFEST,
  WINDOWS_WORKER_SOURCE,
  WINDOWS_WORKER_SOURCE_HASH as sourceHash,
} from "./native/windows-worker-source.js";
import { packagedWindowsWorker } from "./windows-packaged-worker.js";
import type { WindowsJobResult, WindowsOwnedInvocation } from "./windows-owned-process.js";

const COMMIT = Buffer.from("\0OMNESIS_PRIVATE_COMMIT_V1\0", "ascii");
// .NET starts at year 1; FILETIME starts at 1601 (584388 Gregorian days later).
// The 1601-to-1970 Unix offset is a different epoch conversion.
const DOTNET_TO_FILETIME_TICKS = 504911232000000000n;
const seedKey = `@omnesis/platform/native-worker-cache/v1:${sourceHash}`;
let verifiedExecutable: string | undefined;
let verifiedParentBirth: string | undefined;
let ownerPrepared = false;
// How long this process's toolchain rehearsal took, reported with an
// initialization timeout so a failure says whether the cold load ran first.
let rehearsalMs: number | undefined;
let initializationFailed = false;
let initializationFailure: unknown;
// Product dotenv and target environments never redirect the host helper cache.
const hostProfile = windowsEnvironmentValue("USERPROFILE");
const hostLocalAppData =
  windowsEnvironmentValue("LOCALAPPDATA") ??
  (hostProfile ? win32.join(hostProfile, "AppData", "Local") : undefined);

// Reads only the bounded constant PUBLIC bootstrap program, leaving the native
// metadata/source frame at the exact current stdin offset. No buffered reader.
const LOAD_PROGRAM = String.raw`
$ErrorActionPreference='Stop'
try {
  $inputStream=[Console]::OpenStandardInput()
  function ReadExact([int]$count) {
    $bytes=[byte[]]::new($count)
    $offset=0
    while ($offset -lt $count) {
      $read=$inputStream.Read($bytes,$offset,$count-$offset)
      if ($read -eq 0) { throw 'Incomplete native bootstrap' }
      $offset+=$read
    }
    return ,$bytes
  }
  $count=[BitConverter]::ToUInt32((ReadExact 4),0)
  if ($count -eq 0 -or $count -gt 1048576) { throw 'Invalid native bootstrap length' }
  $program=[Text.UTF8Encoding]::new($false,$true).GetString((ReadExact $count))
  & ([scriptblock]::Create($program))
} catch { [Console]::Error.Write('EPRIVATE');exit 1 }
`;

export interface WindowsBootstrapRequest {
  invocation: WindowsOwnedInvocation;
  input: Uint8Array;
}
export type WindowsBootstrapRunner = (
  request: WindowsBootstrapRequest,
  remainingMs: number,
) => WindowsJobResult;
function frame(bytes: Uint8Array): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32LE(bytes.length);
  return Buffer.concat([length, bytes]);
}
function cacheRoot(): string {
  const local = hostLocalAppData;
  if (
    !local ||
    !win32.isAbsolute(local) ||
    win32.parse(local).root.length <= 1 ||
    local.includes("\0")
  ) {
    throw new Error("Windows local application directory is unavailable");
  }
  return win32.join(local, "Omnesis", "platform-native-v1");
}

function inheritedExecutable(
  root: string,
): { executable: string; parentBirth: string } | undefined {
  const seed: unknown = getEnvironmentData(seedKey);
  const expected = win32.join(root, sourceHash, "worker.exe");
  if (
    seed &&
    typeof seed === "object" &&
    !Array.isArray(seed) &&
    Object.keys(seed).length === 5 &&
    "format" in seed &&
    seed.format === 2 &&
    "ownerPid" in seed &&
    seed.ownerPid === process.pid &&
    "ownerBirth" in seed &&
    typeof seed.ownerBirth === "string" &&
    /^[0-9]{1,19}$/u.test(seed.ownerBirth) &&
    BigInt(seed.ownerBirth) > 0n &&
    BigInt(seed.ownerBirth) <= 9223372036854775807n &&
    "sourceHash" in seed &&
    seed.sourceHash === sourceHash &&
    "executable" in seed &&
    seed.executable === expected
  )
    return { executable: expected, parentBirth: seed.ownerBirth };
  return undefined;
}
function invocationFor(
  mode: "job" | "filesystem",
  executable: string,
  parentBirth: string,
): WindowsOwnedInvocation {
  return {
    command: executable,
    args: mode === "job" ? ["job"] : ["filesystem", String(process.pid)],
    ...(mode === "job" ? { parentBirth } : {}),
  };
}

/**
 * The files a first native bootstrap reads, loaded by doing the same kinds of
 * work it does with nothing to keep: the utility module, a C# compilation with
 * the bootstrap's references, and the serializer, compiler and hash types it
 * uses. It reads no input, writes no output and builds nothing that is kept.
 */
const REHEARSAL_PROGRAM = String.raw`
$ErrorActionPreference='Stop'
$WarningPreference='SilentlyContinue'
$ProgressPreference='SilentlyContinue'
Import-Module -Name ([IO.Path]::Combine($PSHOME,'Modules','Microsoft.PowerShell.Utility','Microsoft.PowerShell.Utility.psd1')) -ErrorAction Stop
Add-Type -ReferencedAssemblies @('System.dll','System.Core.dll','System.Web.Extensions.dll','Microsoft.CSharp.dll') -TypeDefinition @'
namespace OmnesisRehearsal {
  public static class Toolchain {
    public static int Load() {
      using(Microsoft.CSharp.CSharpCodeProvider compiler=new Microsoft.CSharp.CSharpCodeProvider())
      using(System.Security.Cryptography.SHA256 hash=System.Security.Cryptography.SHA256.Create())
        return new System.Web.Script.Serialization.JavaScriptSerializer().MaxJsonLength+compiler.FileExtension.Length+hash.HashSize;
    }
  }
}
'@
[void][OmnesisRehearsal.Toolchain]::Load()
[void]('{}' | ConvertFrom-Json)
`;

/**
 * Load what native initialization reads before a caller starts its startup
 * clock.
 *
 * Initialization is synchronous and capped, and on a machine whose disk cache
 * has never held them it is mostly reading files: Windows PowerShell's engine,
 * the .NET Framework C# compiler and the assemblies it references, tens of
 * megabytes fetched as many small reads, one after another. On a freshly
 * provisioned VM those reads are what take the time, and when the disk is
 * slow they can take longer than the whole allowance. So this runs them first,
 * once per process, outside any caller budget and outside the initialization
 * allowance, each under its own thirty-second limit:
 *
 * - this process's owner-birth query, which is its first Windows PowerShell
 *   launch. A success is cached for the owner check; a failure leaves the
 *   owner check to query again and report the refusal.
 * - when this machine has not yet built the current worker generation, a
 *   rehearsal run by the bootstrap runner, which does the bootstrap's
 *   PowerShell, job-helper and compiler work with nothing to keep. Its outcome
 *   is ignored: it only warms the disk cache, and the bootstrap decides alone.
 *
 * Already verified, inherited or failed workers launch nothing, and neither
 * does a packaged worker, which needs no PowerShell.
 */
export function prepareWindowsNativeWorker(rehearse?: WindowsBootstrapRunner): void {
  if (ownerPrepared || initializationFailed || verifiedExecutable !== undefined) return;
  ownerPrepared = true;
  if (packagedWindowsWorker() !== undefined) return;
  let root: string;
  try {
    root = cacheRoot();
  } catch {
    return;
  }
  if (inheritedExecutable(root) !== undefined) return;
  windowsWorkerOwnerStart(30_000);
  // An existing generation only skips work: the bootstrap still verifies it.
  if (rehearse === undefined || existsSync(win32.join(root, sourceHash))) return;
  const started = performance.now();
  try {
    rehearse(
      {
        invocation: {
          command: windowsPowerShellExecutable(),
          args: [
            "-NoLogo",
            "-NoProfile",
            "-NonInteractive",
            "-EncodedCommand",
            Buffer.from(REHEARSAL_PROGRAM, "utf16le").toString("base64"),
          ],
        },
        input: new Uint8Array(0),
      },
      30_000,
    );
  } catch {
    // The rehearsal grants nothing; initialization reports its own failures.
  }
  rehearsalMs = performance.now() - started;
}

function filetimeBirth(ticks: string | null): string | null {
  return ticks === null || BigInt(ticks) <= DOTNET_TO_FILETIME_TICKS
    ? null
    : (BigInt(ticks) - DOTNET_TO_FILETIME_TICKS).toString();
}

/** The worker installed beside this Node binary. Only a job needs this process's creation time. */
function packagedInvocation(
  mode: "job" | "filesystem",
  executable: string,
  timeoutMs: number,
): WindowsOwnedInvocation {
  if (mode === "filesystem") return invocationFor(mode, executable, "");
  const birth = filetimeBirth(windowsWorkerOwnerStart(timeoutMs));
  if (birth === null) throw new Error("Cannot verify Windows native worker owner");
  return invocationFor(mode, executable, birth);
}

/** Validate or compile one protected generation using the uncached trusted runner. */
export function windowsWorkerInvocation(
  mode: "job" | "filesystem",
  bootstrap: WindowsBootstrapRunner,
  opts: { timeoutMs?: number } = {},
): WindowsOwnedInvocation {
  if (initializationFailed) throw initializationFailure;
  const packaged = packagedWindowsWorker();
  if (packaged !== undefined) return packagedInvocation(mode, packaged, opts.timeoutMs ?? 30_000);
  if (verifiedExecutable === undefined) {
    try {
      // Owner verification and native bootstrap consume one initialization
      // allowance rather than separate sub-limits. The owner query is normally
      // already answered by prepareWindowsNativeWorker.
      const started = performance.now();
      const budgetMs = Math.min(opts.timeoutMs ?? 30_000, 30_000);
      // Phase durations name which step consumed the allowance when it runs
      // out; they carry no command, path or output.
      const phases: { rehearsal?: number; owner?: number; bootstrap?: number } =
        rehearsalMs === undefined ? {} : { rehearsal: rehearsalMs };
      const timing = () =>
        Object.entries(phases)
          .filter(([, ms]) => Number.isFinite(ms))
          .map(([phase, ms]) => `${phase} ${Math.round(ms)} ms`)
          .concat(`${budgetMs} ms allowance`)
          .join(", ");
      const remaining = () => {
        const elapsedMs = performance.now() - started;
        const remainingMs = Math.floor(budgetMs - elapsedMs);
        if (!Number.isFinite(remainingMs) || remainingMs <= 0 || elapsedMs < 0)
          throw Object.assign(
            new Error(`Windows native worker initialization timed out (${timing()})`),
            { code: "ETIMEDOUT" },
          );
        return remainingMs;
      };
      const root = cacheRoot();
      const inherited = inheritedExecutable(root);
      if (inherited !== undefined) {
        verifiedExecutable = inherited.executable;
        verifiedParentBirth = inherited.parentBirth;
        return invocationFor(mode, inherited.executable, inherited.parentBirth);
      }
      // Original Node receives these UTC ticks while still alive, before any
      // nested bootstrap can start. Normalize year-1 .NET ticks to FILETIME's
      // 1601 epoch with exact integers, never Date/Number rounding.
      let failure: WindowsProcessStartFailure | undefined;
      const ownerBudget = remaining();
      const ownerStarted = performance.now();
      const ticks = windowsWorkerOwnerStart(ownerBudget, (reason) => {
        failure = reason;
      });
      phases.owner = performance.now() - ownerStarted;
      const ownerBirth = filetimeBirth(ticks);
      if (ownerBirth === null)
        throw new Error(
          "Cannot verify Windows native worker owner" +
            (failure ? ` (EPRIVATE:owner-birth:${failure}; ${timing()})` : ""),
        );
      const program = Buffer.from(WINDOWS_CACHE_BOOTSTRAP_SCRIPT, "utf8");
      const source = Buffer.from(WINDOWS_WORKER_SOURCE, "utf8");
      if (program.length > 1048576 || source.length > 1048576)
        throw new Error("Windows native source is too large");
      const metadata = Buffer.from(
        JSON.stringify({
          root,
          sourceHash,
          ownerPid: process.pid,
          ownerBirth,
          length: source.length,
          runtimeConfig: WINDOWS_WORKER_CONFIG,
          manifest: WINDOWS_WORKER_MANIFEST,
        }),
        "utf8",
      );
      const request: WindowsBootstrapRequest = {
        invocation: {
          command: windowsPowerShellExecutable(),
          args: [
            "-NoLogo",
            "-NoProfile",
            "-NonInteractive",
            "-EncodedCommand",
            Buffer.from(LOAD_PROGRAM, "utf16le").toString("base64"),
          ],
        },
        input: Buffer.concat([frame(program), frame(metadata), source, COMMIT]),
      };
      // Framing is charged before deciding whether bootstrap may start.
      const bootstrapBudget = remaining();
      const bootstrapStarted = performance.now();
      const result = bootstrap(request, bootstrapBudget);
      phases.bootstrap = performance.now() - bootstrapStarted;
      if (
        Object.hasOwn(result, "cleanupFailure") ||
        result.failure ||
        result.exitCode !== 0 ||
        result.stdout.length > 65536
      ) {
        // Only fixed native stage/code or compiler locations leave this trust
        // boundary; never echo a command, input frame, path or source payload.
        const diagnostic = /^EPRIVATE:[a-z-]{1,60}:[0-9]{1,10}\r?$/mu
          .exec(result.stderr)?.[0]
          ?.trim();
        const compilation = result.stderr
          .match(/^OMNESIS_NATIVE_COMPILE:CS[0-9]{4,6}:[0-9]{1,10}:[0-9]{1,10}\r?$/gmu)
          ?.slice(0, 5)
          .map((line) => line.trim())
          .join(", ");
        const details = [
          diagnostic,
          compilation,
          result.failure === "timeout" ? `timeout; ${timing()}` : undefined,
        ]
          .filter(Boolean)
          .join("; ");
        const error = new Error(
          "Cannot initialize the protected Windows native worker" +
            (details ? ` (${details})` : ""),
          Object.hasOwn(result, "cleanupFailure")
            ? { cause: new Error("Windows native bootstrap cleanup was not confirmed") }
            : undefined,
        );
        if (Object.hasOwn(result, "cleanupFailure"))
          Object.assign(error, { cleanupFailure: result.cleanupFailure });
        throw error;
      }
      remaining();
      let record: unknown;
      try {
        record = JSON.parse(Buffer.from(result.stdout).toString("utf8"));
      } catch {
        throw new Error("Invalid Windows native worker verification response");
      }
      const expected = win32.join(root, sourceHash, "worker.exe");
      if (
        !record ||
        typeof record !== "object" ||
        !("executable" in record) ||
        record.executable !== expected ||
        !("sourceHash" in record) ||
        record.sourceHash !== sourceHash ||
        !("binaryHash" in record) ||
        typeof record.binaryHash !== "string" ||
        !/^[0-9a-f]{64}$/u.test(record.binaryHash) ||
        !("ownerPid" in record) ||
        record.ownerPid !== process.pid ||
        !("ownerBirth" in record) ||
        record.ownerBirth !== ownerBirth ||
        !("pinsTransferred" in record) ||
        record.pinsTransferred !== true
      ) {
        throw new Error("Invalid Windows native worker verification response");
      }
      remaining();
      // The uncached bootstrap checked owner, protected DACL, reparse metadata,
      // source generation and binary hash before returning this executable.
      verifiedExecutable = expected;
      verifiedParentBirth = ownerBirth;
      // Native directory/marker handles live in this Node process, not an
      // isolate. Only fully verified metadata is cloned to future Workers;
      // no environment variable, task payload or secret supplies this seed.
      setEnvironmentData(
        seedKey,
        Object.freeze({
          format: 2,
          ownerPid: process.pid,
          ownerBirth,
          sourceHash,
          executable: expected,
        }),
      );
    } catch (error) {
      // A failed/truncated reply may follow successful handle transfer. Never
      // repeat initialization and accumulate ambiguous retained handles.
      initializationFailed = true;
      initializationFailure = error;
      throw error;
    }
  }
  return invocationFor(mode, verifiedExecutable, verifiedParentBirth!);
}
