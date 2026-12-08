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
  for (const pid of children.splice(0)) {
    try {
      process.kill(pid);
    } catch {
      // Already gone.
    }
  }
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
 * A test executor's dump: Gradle's "Test worker" waiting on the Robolectric
 * thread that runs the test body, which is stuck in a test.
 */
const TEST_EXECUTOR_DUMP = `Full thread dump:

"Test worker" #1 prio=5 os_prio=0 tid=0x7 nid=0x8 waiting on condition
   java.lang.Thread.State: WAITING (parking)
\tat java.util.concurrent.FutureTask.get(FutureTask.java:191)
\tat org.robolectric.internal.SandboxTestRunner$HelperTestRunner.methodBlock(SandboxTestRunner.java:420)

"SDK 34 Main Thread" #30 prio=5 os_prio=0 tid=0x9 nid=0xa waiting on condition
   java.lang.Thread.State: TIMED_WAITING (sleeping)
\tat java.lang.Thread.sleep(Native Method)
\tat dev.example.ExampleScreenshotTest.rendersTheScreen(ExampleScreenshotTest.kt:42)

"Finalizer" #3 daemon prio=8 os_prio=0 tid=0xb nid=0xc in Object.wait()
   java.lang.Thread.State: WAITING (on object monitor)
\tat java.lang.Object.wait(Object.java:338)
`;

const children = [];

/**
 * Runs the script in a directory whose `gradlew` prints its arguments and
 * starts three processes standing in for the JVMs a build forks: the build
 * daemon, a test executor and the Kotlin daemon. Then (when `quiet`) it waits
 * until the script has dumped a thread, before printing a task line and
 * exiting with `status`. With `hang` it prints nothing more and never exits on
 * its own. A fake JDK's `jcmd -l` lists those three, a JVM that is not part of
 * the build (this test's own process, named like a Gradle daemon) and jcmd
 * itself; it records each call and creates `dumped` once it has dumped the
 * test executor, the last JVM a quiet-period report reaches. The build daemon
 * has a log under GRADLE_USER_HOME.
 */
function run({ status = 0, quiet = false, hang = false, env = {} } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "omnesis-ci-gradlew-"));
  dirs.push(dir);
  const calls = join(dir, "jcmd-calls");
  const dumped = join(dir, "dumped");
  const dump = join(dir, "thread-dump.txt");
  const testDump = join(dir, "test-executor-dump.txt");
  const pids = join(dir, "pids");
  writeFileSync(dump, THREAD_DUMP);
  writeFileSync(testDump, TEST_EXECUTOR_DUMP);
  mkdirSync(join(dir, "jdk", "bin"), { recursive: true });
  executable(
    join(dir, "jdk", "bin", "jcmd"),
    `echo "$*" >> "${calls}"
. "${pids}"
if [ "$1" = "-l" ]; then
  echo "$daemon org.gradle.launcher.daemon.bootstrap.GradleDaemon 8.11.1"
  echo "$executor worker.org.gradle.process.internal.worker.GradleWorkerMain 'Gradle Test Executor 7'"
  echo "$kotlin org.jetbrains.kotlin.daemon.KotlinCompileDaemon"
  echo "${process.pid} org.gradle.launcher.daemon.bootstrap.GradleDaemon 8.11.1"
  echo "4244 jdk.jcmd/sun.tools.jcmd.JCmd -l"
else
  if [ "$1" = "$executor" ]; then cat "${testDump}"; touch "${dumped}"; else cat "${dump}"; fi
fi`,
  );
  // The fake build goes quiet until the script has reported it, then gives
  // the report a second to finish printing and finishes. The bound only keeps
  // a broken script from hanging the test.
  const wait = quiet
    ? `i=0; while [ ! -e "${dumped}" ] && [ $i -lt 300 ]; do sleep 0.1; i=$((i + 1)); done; sleep 1`
    : "";
  // A hung build: bounded only so that a broken script cannot hang the test.
  const hung = hang ? "i=0; while [ $i -lt 600 ]; do sleep 0.1; i=$((i + 1)); done" : "";
  const gradlePid = join(dir, "gradle-pid");
  const gradleHome = join(dir, "gradle-home");
  mkdirSync(join(gradleHome, "daemon", "8.11.1"), { recursive: true });
  executable(
    join(dir, "gradlew"),
    `echo $$ > "${gradlePid}"
sleep 60 & daemon=$!
sleep 60 & executor=$!
sleep 60 & kotlin=$!
trap 'kill $daemon $executor $kotlin 2>/dev/null' EXIT
trap 'exit 143' TERM
printf 'daemon=%s\nexecutor=%s\nkotlin=%s\n' $daemon $executor $kotlin > "${pids}.tmp"
mv "${pids}.tmp" "${pids}"
echo "INFO Resolving the build script classpath of settings 'OmnesisAndroid'" > "${gradleHome}/daemon/8.11.1/daemon-$daemon.out.log"
echo "gradlew $*"
${wait}${hung}
echo "> Task :app:test"
exit ${status}`,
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
  const jvms = Object.fromEntries(
    readFileSync(pids, "utf8")
      .trim()
      .split("\n")
      .map((line) => line.split("="))
      .map(([name, value]) => [name, Number(value)]),
  );
  children.push(...Object.values(jvms));
  return { ...result, jcmd, pid, jvms, seconds: (Date.now() - started) / 1000 };
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

// The script runs Gradle only on the Linux and macOS runners, and every case
// here depends on the POSIX process model: the script finds the build's JVMs
// by walking the tree that `ps -A -o pid= -o ppid=` prints, and this file
// checks and stops the fake JVMs by the PIDs the shell reports for them. On
// Windows, the MSYS `ps` takes neither `-A` nor `-o`, so no JVM is ever found,
// and an MSYS PID is not a Windows PID, so signalling one from Node could reach
// an unrelated process.
describe.skipIf(process.platform === "win32")("scripts/ci/gradlew.sh", () => {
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

  test("reports the Gradle threads on the network and the running tests when Gradle goes quiet", () => {
    const result = run({ quiet: true, env: { OMNESIS_GRADLE_QUIET_SECONDS: "1" } });
    expect(result.status).toBe(0);
    const { daemon, executor, kotlin } = result.jvms;
    const out = result.stdout;
    const warning = out.indexOf("::warning::Gradle has printed nothing for");
    expect(warning).toBeGreaterThan(out.indexOf("gradlew :app:test"));
    expect(out.indexOf("> Task :app:test")).toBeGreaterThan(warning);
    expect(out).toContain(`--- GradleDaemon 8.11.1 (pid ${daemon}) ---`);
    expect(out).toContain("HttpClientHelper.performRequest");
    expect(out).not.toContain("Common-Cleaner");
    expect(out).not.toContain("File lock request listener");
    // The test executor's threads running tests name the test it is in.
    expect(out).toContain(
      `--- GradleWorkerMain 'Gradle Test Executor 7' (pid ${executor}): the threads running tests ---`,
    );
    expect(out).toContain('"Test worker"');
    expect(out).toContain("ExampleScreenshotTest.rendersTheScreen(ExampleScreenshotTest.kt:42)");
    expect(out).not.toContain('"Finalizer"');
    // Neither the Kotlin daemon, a JVM outside the build, nor jcmd is dumped.
    const dumps = result.jcmd.filter((call) => call !== "-l");
    expect(new Set(dumps)).toEqual(new Set([`${daemon} Thread.print`, `${executor} Thread.print`]));
    expect(dumps).not.toContain(`${kotlin} Thread.print`);
    expect(dumps).not.toContain(`${process.pid} Thread.print`);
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
    // Every thread of every JVM the build started, not only the ones on the
    // network: a stall on a cache lock or in a test shows only there.
    const { daemon, executor, kotlin } = result.jvms;
    const report = out.slice(stall);
    expect(report).toContain(`--- GradleDaemon 8.11.1 (pid ${daemon}): every thread ---`);
    expect(report).toContain("HttpClientHelper.performRequest");
    expect(report).toContain("File lock request listener");
    expect(report).toContain("Common-Cleaner");
    expect(report).toContain(`--- GradleDaemon 8.11.1 (pid ${daemon}): open TCP connections ---`);
    expect(report).toContain(`daemon-${daemon}.out.log`);
    expect(report).toContain("Resolving the build script classpath");
    expect(report).toContain(
      `--- GradleWorkerMain 'Gradle Test Executor 7' (pid ${executor}): every thread ---`,
    );
    expect(report).toContain("ExampleScreenshotTest.rendersTheScreen(ExampleScreenshotTest.kt:42)");
    expect(report).toContain('"Finalizer"');
    expect(report).toContain(`--- KotlinCompileDaemon (pid ${kotlin}): every thread ---`);
    // A JVM that is not part of the build is left alone.
    expect(report).not.toContain(`(pid ${process.pid})`);
    expect(result.jcmd).not.toContain(`${process.pid} Thread.print`);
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
