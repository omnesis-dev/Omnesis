// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { describe, expect, test } from "vitest";
import { parse } from "yaml";

const root = join(import.meta.dirname, "..", "..");
const dir = join(root, ".github", "workflows");

/**
 * A Gradle cache step: `actions/cache` restores and saves, `actions/cache/restore`
 * only restores and `actions/cache/save` only saves.
 */
const isGradleCacheStep = (step) =>
  /^actions\/cache(\/restore|\/save)?@/u.test(step.uses ?? "") &&
  /~\/\.gradle\/caches/u.test(step.with?.path ?? "");
/** The step that restores a Gradle cache entry. */
const isGradleCache = (step) =>
  isGradleCacheStep(step) && !step.uses.startsWith("actions/cache/save@");
/** The step that saves a Gradle cache entry. */
const isGradleSave = (step) =>
  isGradleCacheStep(step) && !step.uses.startsWith("actions/cache/restore@");
const runsGradle = (step) => /\bgradlew\b/u.test(step.run ?? "");

/**
 * Every job, in every workflow, that runs the Gradle wrapper or restores a
 * Gradle cache (a job can run Gradle through a script, as the Android
 * live-gateway E2E does).
 */
const gradleJobs = readdirSync(dir)
  .filter((file) => /\.ya?ml$/u.test(file))
  .flatMap((file) =>
    Object.entries(parse(readFileSync(join(dir, file), "utf8")).jobs ?? {})
      .filter(([, job]) =>
        (job.steps ?? []).some((step) => runsGradle(step) || isGradleCacheStep(step)),
      )
      .map(([name, job]) => ({ id: `${file} ${name}`, runsOn: job["runs-on"], steps: job.steps })),
  );

// A job without a Gradle cache downloads Gradle and every dependency on each
// run, and a cache keyed only on the build files starts empty whenever one of
// them changes (a release bumps the app version in one). Either way a slow or
// rate-limiting download host fails the build before anything is tested.
describe("every job that runs Gradle restores the closest Gradle cache", () => {
  test("there are Gradle jobs to check", () => {
    expect(gradleJobs.length).toBeGreaterThan(1);
  });
  for (const { id, steps } of gradleJobs) {
    test(id, () => {
      const java = steps.find((step) => step.uses?.startsWith("actions/setup-java@"));
      expect(java?.with?.cache, "setup-java's own cache has no fallback key").toBeUndefined();
      const cache = steps.find(isGradleCache);
      expect(cache, "no Gradle cache step").toBeTruthy();
      expect(cache.with.key).toMatch(/hashFiles\('android\/\*\*\/\*\.gradle\*'/u);
      // The first restore key is the key's own prefix: the closest older entry.
      const [closest] = cache.with["restore-keys"].trim().split("\n");
      expect(cache.with.key.startsWith(closest)).toBe(true);
      const gradle = steps.findIndex(runsGradle);
      if (gradle >= 0) expect(steps.indexOf(cache)).toBeLessThan(gradle);
    });
  }
});

// A saved cache entry is never replaced: the first job to save a key decides
// what every later run restores under it. Jobs that share a key resolve
// different dependencies, so only the one that resolves the most may save it.
// An entry saved first by a job that resolves fewer leaves the others
// downloading the rest again on every run.
describe("each Gradle cache entry has one job that saves it", () => {
  const savers = new Map();
  for (const { id, runsOn, steps } of gradleJobs) {
    const cache = steps.find(isGradleCache);
    if (!cache) continue; // reported by the test above
    const entry = `${JSON.stringify(runsOn)} ${cache.with.key}`;
    if (!savers.has(entry)) savers.set(entry, []);
    if (steps.some(isGradleSave)) savers.get(entry).push(id);
  }
  for (const [entry, ids] of savers) {
    test(entry, () => {
      expect(ids).toHaveLength(1);
    });
  }
  test("build-and-test saves the shared Linux entry and the journeys build its own", () => {
    const linux = [...savers].filter(([entry]) => entry.startsWith('"ubuntu-latest" '));
    expect(linux.map(([, ids]) => ids).sort()).toEqual([
      ["android.yml build-and-test"],
      ["mobile-journeys.yml android"],
    ]);
  });
});

// Online, Gradle checks again before its first task every dependency result it
// cached more than a day ago that it may not keep forever, so a slow repository
// can hold a lane silent for many minutes even on an exact cache hit (#1228).
// The entry build-and-test saves was saved by a run that resolved everything,
// and its key covers every input that decides what the lanes resolve, so on an
// exact hit the lanes resolve offline.
describe("build-and-test resolves offline from an exact Gradle cache entry", () => {
  const job = gradleJobs.find(({ id }) => id === "android.yml build-and-test");
  const cache = job.steps.find(isGradleCache);

  test("the key covers the build files, gradle.properties and the lanes' command lines", () => {
    for (const input of [
      "android/**/*.gradle*",
      "android/gradle/libs.versions.toml",
      "android/gradle/wrapper/gradle-wrapper.properties",
      "android/gradle.properties",
      ".github/workflows/android.yml",
    ]) {
      expect(cache.with.key).toContain(`'${input}'`);
    }
  });

  test("every job that restores the Linux entry names the same key", () => {
    const linux = gradleJobs.filter(
      ({ id, runsOn }) => runsOn === "ubuntu-latest" && id !== "mobile-journeys.yml android",
    );
    expect(linux.length).toBeGreaterThan(0);
    for (const { steps } of linux) expect(steps.find(isGradleCache).with.key).toBe(cache.with.key);
  });

  test("an exact hit, and only an exact hit, switches the lanes offline", () => {
    const offline = job.steps.find((step) => /OMNESIS_GRADLE_OFFLINE=true/u.test(step.run ?? ""));
    expect(offline?.if).toBe(`steps.${cache.id}.outputs.cache-hit == 'true'`);
    expect(job.steps.indexOf(offline)).toBeGreaterThan(job.steps.indexOf(cache));
    const lanes = job.steps.filter(runsGradle);
    expect(lanes.length).toBeGreaterThan(0);
    for (const step of lanes) {
      expect(job.steps.indexOf(step)).toBeGreaterThan(job.steps.indexOf(offline));
      for (const line of step.run.split("\n").filter((l) => /\bgradlew\b/u.test(l))) {
        expect(line.trim()).toMatch(/^\$GITHUB_WORKSPACE\/scripts\/ci\/gradlew\.sh /u);
      }
    }
  });
});

// The live E2E shares the producer's exact-hit offline mode and wrapper.
test("the E2E script runs every Gradle build through scripts/ci/gradlew.sh", () => {
  const script = readFileSync(join(root, "scripts", "run-android-e2e.sh"), "utf8");
  expect(script).toContain('GRADLEW="$ROOT/scripts/ci/gradlew.sh"');
  const builds = script.split("\n").filter((line) => /^\s*("\$GRADLEW"|\.\/gradlew)\s/u.test(line));
  expect(builds.length).toBeGreaterThan(1);
  for (const line of builds) expect(line.trim()).toMatch(/^"\$GRADLEW" /u);
});

// The journeys build compiles the app's androidTest sources and the connected
// run resolves the test platform, neither of which build-and-test resolves, so
// with the shared Linux entry alone it downloaded those from the repositories on
// every run, and a miss or an HTTP 429 that outlasted Gradle's retries failed
// it (#1635). It keeps an entry of its own, which only main saves, after the
// connected run, and an exact hit takes both its Gradle runs offline.
describe("the journeys build resolves offline from an exact entry of its own", () => {
  const job = gradleJobs.find(({ id }) => id === "mobile-journeys.yml android");
  const shared = gradleJobs
    .find(({ id }) => id === "android.yml build-and-test")
    .steps.find(isGradleCache);
  const cache = job.steps.find(isGradleCache);
  const offline = job.steps.find((step) => /OMNESIS_GRADLE_OFFLINE=true/u.test(step.run ?? ""));
  const build = job.steps.find(runsGradle);
  const lane = job.steps.find((step) =>
    /run-mobile-journeys\.sh android/u.test(step.with?.script ?? ""),
  );

  test("its key covers the build files and both of its Gradle command lines", () => {
    expect(cache.with.key).toMatch(
      /^gradle-journeys-\$\{\{ runner\.os \}\}-\$\{\{ runner\.arch \}\}-/u,
    );
    for (const input of [
      "android/**/*.gradle*",
      "android/gradle/libs.versions.toml",
      "android/gradle/wrapper/gradle-wrapper.properties",
      "android/gradle.properties",
      ".github/workflows/mobile-journeys.yml",
      "scripts/run-mobile-journeys.sh",
    ]) {
      expect(cache.with.key).toContain(`'${input}'`);
    }
  });

  test("a new key starts from its closest older entry, else the shared Linux entry", () => {
    expect(cache.with["restore-keys"].trim().split("\n")).toEqual([
      "gradle-journeys-${{ runner.os }}-${{ runner.arch }}-",
      shared.with["restore-keys"],
    ]);
    // build-and-test's restore keys cannot match this entry.
    expect(cache.with.key.startsWith(shared.with["restore-keys"])).toBe(false);
  });

  test("an exact hit, and only an exact hit, takes the build offline through the wrapper", () => {
    expect(offline?.if).toBe(`steps.${cache.id}.outputs.cache-hit == 'true'`);
    expect(job.steps.indexOf(offline)).toBeGreaterThan(job.steps.indexOf(cache));
    expect(job.steps.indexOf(build)).toBeGreaterThan(job.steps.indexOf(offline));
    expect(build.run.trim()).toMatch(
      /^\$GITHUB_WORKSPACE\/scripts\/ci\/gradlew\.sh :app:assemblePlayDebug :app:assemblePlayDebugAndroidTest /u,
    );
  });

  test("the connected run honours the same offline switch", () => {
    expect(job.steps.indexOf(lane)).toBeGreaterThan(job.steps.indexOf(offline));
    const script = readFileSync(join(root, "scripts", "run-mobile-journeys.sh"), "utf8");
    const runs = script.split("\n").filter((line) => /^\s*\.\/gradlew\s/u.test(line));
    expect(runs).toHaveLength(1);
    expect(runs[0]).toContain('"${args[@]}"');
    expect(script).toMatch(
      /\[\[ "\$\{OMNESIS_GRADLE_OFFLINE:-\}" == true \]\] && args\+=\(--offline\)/u,
    );
  });

  test("the entry is saved after the connected run, so it holds what that run resolved", () => {
    const save = job.steps.find(isGradleSave);
    expect(job.steps.indexOf(save)).toBeGreaterThan(job.steps.indexOf(lane));
  });
});

// scripts/ci/gradlew.sh stops a build that prints nothing for too long and
// prints every Gradle thread's stack, so a hung build names what it waited on
// and fails inside its job's time limit (#1562).
describe("every workflow step that runs Gradle runs it through scripts/ci/gradlew.sh", () => {
  for (const { id, steps } of gradleJobs) {
    for (const step of steps.filter(runsGradle)) {
      test(`${id}: ${step.name}`, () => {
        for (const line of step.run.split("\n").filter((l) => /\bgradlew\b/u.test(l))) {
          expect(line.trim()).toMatch(/^\$GITHUB_WORKSPACE\/scripts\/ci\/gradlew\.sh /u);
        }
      });
    }
  }
});

// The repository's Actions caches share a 10 GB limit, and the least recently
// used entry is evicted first. Gradle entries are among the largest, so one a
// pull request saved could push out main's, and the next run would find none
// and download every dependency again (#1262). Only main saves; every other
// ref restores main's entry. What it saves is trimmed to what avoids downloads.
describe("only main saves a Gradle cache entry, trimmed to what avoids downloads", () => {
  const onMain = "github.ref == 'refs/heads/main'";

  for (const { id, steps } of gradleJobs.filter((job) => job.steps.some(isGradleSave))) {
    test(id, () => {
      const restore = steps.find(isGradleCache);
      expect(restore.uses, "actions/cache saves on every ref").toMatch(
        /^actions\/cache\/restore@/u,
      );
      expect(restore.id).toBeTruthy();

      const saves = steps.filter(isGradleSave);
      expect(saves).toHaveLength(1);
      const [save] = saves;
      const condition = `\${{ ${onMain} && steps.${restore.id}.outputs.cache-hit != 'true' }}`;
      expect(save.if).toBe(condition);
      expect(save.with.path).toBe(restore.with.path);
      expect(save.with.key).toBe(`\${{ steps.${restore.id}.outputs.cache-primary-key }}`);
      // Last but for the production-network check, which every test job ends with.
      const verify = steps.findIndex((step) =>
        /production-network\.sh verify/u.test(step.run ?? ""),
      );
      expect(verify).toBe(steps.length - 1);
      expect(steps.indexOf(save)).toBe(verify - 1);

      const trim = steps.find((step) => /scripts\/ci\/gradle-cache-trim\.sh/u.test(step.run ?? ""));
      expect(trim?.if).toBe(condition);
      expect(steps.indexOf(trim)).toBe(steps.indexOf(save) - 1);
      for (const step of steps.filter(runsGradle)) {
        expect(steps.indexOf(step)).toBeLessThan(steps.indexOf(trim));
      }
    });
  }
});

// A cold PR must not resolve the same SDK jars on a second runner (#1741).
describe("Android live E2E reuses the producer's Gradle state", () => {
  const workflow = parse(readFileSync(join(dir, "android.yml"), "utf8"));
  const producer = workflow.jobs["build-and-test"];
  const verifier = workflow.jobs["live-gateway-e2e"];
  const lane = producer.steps.find((step) => step.id === "live-e2e");

  test("the actual E2E runs after the builds and before cache publication", () => {
    expect(lane?.run).toContain("scripts/run-android-e2e.sh");
    expect(lane?.["working-directory"]).toBe(".");
    expect(lane?.if).toBeUndefined();
    expect(lane?.["continue-on-error"]).toBeUndefined();
    const build = producer.steps.findIndex((step) => step.name === "lane [android-build]");
    const save = producer.steps.findIndex(isGradleSave);
    expect(producer.steps.indexOf(lane)).toBeGreaterThan(build);
    expect(producer.steps.indexOf(lane)).toBeLessThan(save);
    expect(producer.outputs?.["live-e2e-outcome"]).toBe("${{ steps.live-e2e.outcome }}");
  });

  test("the existing check name verifies real execution without another Gradle runner", () => {
    expect(verifier.needs).toBe("build-and-test");
    expect(verifier.if).toBe("${{ always() }}");
    expect(verifier.steps).toHaveLength(1);
    const step = verifier.steps[0];
    // The network-guard exemption permits only these built-in comparisons.
    expect(step.uses).toBeUndefined();
    expect(step.run.trim().split("\n")).toEqual([
      'test "$BUILD_RESULT" = success',
      'test "$E2E_OUTCOME" = success',
    ]);
    expect(Object.keys(step.env).sort()).toEqual(["BUILD_RESULT", "E2E_OUTCOME"]);
    expect(step.env.BUILD_RESULT).toBe("${{ needs.build-and-test.result }}");
    expect(step.env.E2E_OUTCOME).toBe("${{ needs.build-and-test.outputs.live-e2e-outcome }}");
    for (const build of ["success", "failure", "cancelled", "skipped"]) {
      for (const outcome of ["success", "failure", "cancelled", "skipped", ""]) {
        const result = spawnSync("bash", ["-euo", "pipefail", "-c", step.run], {
          env: { ...process.env, BUILD_RESULT: build, E2E_OUTCOME: outcome },
        });
        expect(result.status, `${build}/${outcome}`).toBe(
          build === "success" && outcome === "success" ? 0 : 1,
        );
      }
    }
  });
});
