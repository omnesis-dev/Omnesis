// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";

const SCRIPT = join(import.meta.dirname, "gradlew.sh");
const dirs = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function executable(file, body) {
  writeFileSync(file, `#!/bin/sh\n${body}\n`);
  chmodSync(file, 0o755);
}

/**
 * A thread dump as `jcmd <pid> Thread.print` prints it: the build's worker
 * reading a repository's response, Gradle's own file-lock listener on a
 * socket, and an idle JVM thread.
 */
const THREAD_DUMP = `Full thread dump:

"Daemon worker" #42 prio=5 os_prio=0 tid=0x1 nid=0x2 runnable
   java.lang.Thread.State: RUNNABLE
\tat sun.nio.ch.NioSocketImpl.park(NioSocketImpl.java:191)
\tat java.net.Socket$SocketInputStream.read(Socket.java:1099)
\tat org.gradle.internal.resource.transport.http.HttpClientHelper.performRequest(HttpClientHelper.java:118)

"File lock request listener" #36 prio=5 os_prio=0 tid=0x5 nid=0x6 runnable
   java.lang.Thread.State: RUNNABLE
\tat java.net.DatagramSocket.receive(DatagramSocket.java:700)

"Common-Cleaner" #12 daemon prio=8 os_prio=0 tid=0x3 nid=0x4 in Object.wait()
   java.lang.Thread.State: TIMED_WAITING (on object monitor)
\tat java.lang.Object.wait(Object.java:338)
`;

/**
 * Runs the script in a directory whose `gradlew` prints its arguments, then
 * (when `quiet`) waits until the script has dumped a thread, before printing a
 * task line and exiting with `status`. With `hang` it prints nothing more and
 * never exits on its own. A fake JDK's `jcmd` lists a Gradle daemon and a
 * Kotlin daemon, records each call and creates `dumped` when asked for a
 * thread dump; the Gradle daemon has a log under GRADLE_USER_HOME.
 */
function run({ status = 0, quiet = false, hang = false, env = {} } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "omnesis-ci-gradlew-"));
  dirs.push(dir);
  const calls = join(dir, "jcmd-calls");
  const dumped = join(dir, "dumped");
  const dump = join(dir, "thread-dump.txt");
  writeFileSync(dump, THREAD_DUMP);
  mkdirSync(join(dir, "jdk", "bin"), { recursive: true });
  executable(
    join(dir, "jdk", "bin", "jcmd"),
    `echo "$*" >> "${calls}"
if [ "$1" = "-l" ]; then
  echo "4242 org.gradle.launcher.daemon.bootstrap.GradleDaemon 8.11.1"
  echo "4243 org.jetbrains.kotlin.daemon.KotlinCompileDaemon"
  echo "4244 jdk.jcmd/sun.tools.jcmd.JCmd -l"
else
  cat "${dump}"
  touch "${dumped}"
fi`,
  );
  // The fake build goes quiet until the script has reported it, then
  // finishes. The bound only keeps a broken script from hanging the test.
  const wait = quiet
    ? `i=0; while [ ! -e "${dumped}" ] && [ $i -lt 300 ]; do sleep 0.1; i=$((i + 1)); done`
    : "";
  // A hung build: bounded only so that a broken script cannot hang the test.
  const hung = hang ? "i=0; while [ $i -lt 600 ]; do sleep 0.1; i=$((i + 1)); done" : "";
  const gradlePid = join(dir, "gradle-pid");
  executable(
    join(dir, "gradlew"),
    `echo $$ > "${gradlePid}"\necho "gradlew $*"\n${wait}${hung}\necho "> Task :app:test"\nexit ${status}`,
  );
  const gradleHome = join(dir, "gradle-home");
  mkdirSync(join(gradleHome, "daemon", "8.11.1"), { recursive: true });
  writeFileSync(
    join(gradleHome, "daemon", "8.11.1", "daemon-4242.out.log"),
    "INFO Resolving the build script classpath of settings 'OmnesisAndroid'\n",
  );
  const started = Date.now();
  const result = spawnSync("bash", [SCRIPT, ":app:test", "--no-daemon"], {
    cwd: dir,
    encoding: "utf8",
    env: {
      PATH: process.env.PATH,
      JAVA_HOME: join(dir, "jdk"),
      GRADLE_USER_HOME: gradleHome,
      ...env,
    },
  });
  let jcmd = [];
  try {
    jcmd = readFileSync(calls, "utf8").trim().split("\n");
  } catch {
    // jcmd was never called.
  }
  const pid = Number(readFileSync(gradlePid, "utf8").trim());
  return { ...result, jcmd, pid, seconds: (Date.now() - started) / 1000 };
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe("scripts/ci/gradlew.sh", () => {
  test("runs the wrapper with its arguments and exits with its status", () => {
    const ok = run();
    expect(ok.stdout).toContain("gradlew :app:test --no-daemon\n");
    expect(ok.status).toBe(0);
    expect(run({ status: 3 }).status).toBe(3);
  });

  test("resolves offline only when the cache is the exact entry", () => {
    expect(run().stdout).not.toContain("--offline");
    expect(run({ env: { OMNESIS_GRADLE_OFFLINE: "false" } }).stdout).not.toContain("--offline");
    const offline = run({ env: { OMNESIS_GRADLE_OFFLINE: "true" } });
    expect(offline.stdout).toContain("resolving offline");
    expect(offline.stdout).toContain("gradlew :app:test --no-daemon --offline\n");
  });

  test("prints nothing extra and dumps no thread while Gradle keeps printing", () => {
    const result = run();
    expect(result.stdout).not.toContain("::warning::");
    expect(result.jcmd).toEqual([]);
  });

  test("reports the Gradle threads on the network when Gradle goes quiet", () => {
    const result = run({ quiet: true, env: { OMNESIS_GRADLE_QUIET_SECONDS: "1" } });
    expect(result.status).toBe(0);
    const out = result.stdout;
    const warning = out.indexOf("::warning::Gradle has printed nothing for");
    expect(warning).toBeGreaterThan(out.indexOf("gradlew :app:test"));
    expect(out.indexOf("> Task :app:test")).toBeGreaterThan(warning);
    expect(out).toContain("--- GradleDaemon (pid 4242) ---");
    expect(out).toContain("HttpClientHelper.performRequest");
    expect(out).not.toContain("Common-Cleaner");
    expect(out).not.toContain("File lock request listener");
    // Only the Gradle daemon is dumped, not the Kotlin daemon or jcmd itself.
    expect(result.jcmd.filter((call) => call !== "-l")).toEqual(
      result.jcmd.filter((call) => call !== "-l").map(() => "4242 Thread.print"),
    );
    expect(result.jcmd).toContain("4242 Thread.print");
  });

  test("stops a build that stays quiet past the stall limit and says what it was doing", () => {
    const result = run({
      hang: true,
      env: { OMNESIS_GRADLE_QUIET_SECONDS: "1", OMNESIS_GRADLE_STALL_SECONDS: "3" },
    });
    expect(result.status).toBe(124);
    // Stopped soon after the limit, not when the fake build gives up at 60 s.
    expect(result.seconds).toBeLessThan(20);
    expect(alive(result.pid)).toBe(false);
    const out = result.stdout;
    expect(out).not.toContain("> Task :app:test");
    // Quiet-period warnings come first, then the stall report.
    const stall = out.indexOf("::error::Gradle has printed nothing for");
    expect(out.indexOf("::warning::Gradle has printed nothing for")).toBeGreaterThan(-1);
    expect(out.indexOf("::warning::Gradle has printed nothing for")).toBeLessThan(stall);
    expect(out).toContain("past the 3 s limit");
    // Every thread, not only the ones on the network: a stall on a cache lock
    // shows only there.
    const report = out.slice(stall);
    expect(report).toContain("--- GradleDaemon (pid 4242): every thread ---");
    expect(report).toContain("HttpClientHelper.performRequest");
    expect(report).toContain("File lock request listener");
    expect(report).toContain("Common-Cleaner");
    expect(report).toContain("--- GradleDaemon (pid 4242): open TCP connections ---");
    expect(report).toContain("daemon-4242.out.log");
    expect(report).toContain("Resolving the build script classpath");
    expect(report).not.toContain("KotlinCompileDaemon");
    expect(out.trimEnd().split("\n").at(-1)).toBe(
      "::error::Gradle stopped after printing nothing for 3 s. The thread dumps above show what it was waiting on.",
    );
  });

  test("a build that keeps printing is never stopped", () => {
    const result = run({
      quiet: true,
      env: { OMNESIS_GRADLE_QUIET_SECONDS: "1", OMNESIS_GRADLE_STALL_SECONDS: "60" },
    });
    expect(result.status).toBe(0);
    expect(result.stdout).not.toContain("::error::");
    expect(result.stdout).toContain("> Task :app:test");
  });
});
