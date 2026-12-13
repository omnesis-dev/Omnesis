// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, describe, expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parse } from "yaml";
import {
  assertRequestBudget,
  assertResolution,
  gradleFixtureEnvironment,
  includedModules,
  pinnedDistribution,
  repositoryRequestBudget,
  repositoryServer,
  repositoryRole,
  stallLimitSeconds,
  transportInit,
} from "./gradle-repository-fixture.mjs";

const checksum = "1".repeat(64);
const properties = `distributionUrl=https\\://services.gradle.org/distributions/gradle-8.11.1-bin.zip\ndistributionSha256Sum=${checksum}\n`;
const servers = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()));
});
async function serve(scenario) {
  const server = await repositoryServer();
  servers.push(server);
  server.select(scenario);
  return server;
}
const artifactPath = "dev/omnesis/fixture/runtime-probe/1.0.0/runtime-probe-1.0.0.jar";
const committed = (path) => readFileSync(resolve(import.meta.dirname, "../..", path), "utf8");
const retrySettings = (tentatives, backoff, connect, read) =>
  [
    `systemProp.org.gradle.internal.repository.max.tentatives=${tentatives}`,
    `systemProp.org.gradle.internal.repository.initial.backoff=${backoff}`,
    `systemProp.org.gradle.internal.http.connectionTimeout=${connect}`,
    `systemProp.org.gradle.internal.http.socketTimeout=${read}`,
  ].join("\n");

describe("controlled Gradle repository fixture", () => {
  test("preserves inherited HOME and USERPROFILE while isolating Gradle state", () => {
    const inherited = {
      HOME: "/inherited-home",
      USERPROFILE: "/inherited-profile",
      GRADLE_USER_HOME: "/inherited-gradle",
      JAVA_HOME: "/prepared-jdk",
      OMNESIS_GRADLE_OFFLINE: "1",
    };
    expect(gradleFixtureEnvironment("/fixture-gradle", inherited)).toEqual({
      ...inherited,
      GRADLE_USER_HOME: "/fixture-gradle",
      OMNESIS_GRADLE_OFFLINE: "",
    });
    expect(inherited.GRADLE_USER_HOME).toBe("/inherited-gradle");
  });

  test("does not invent HOME or USERPROFILE when neither was inherited", () => {
    const projected = gradleFixtureEnvironment("/fixture-gradle", { PATH: "/tools" });
    expect(projected).toEqual({
      PATH: "/tools",
      GRADLE_USER_HOME: "/fixture-gradle",
      OMNESIS_GRADLE_OFFLINE: "",
    });
    expect(Object.hasOwn(projected, "HOME")).toBe(false);
    expect(Object.hasOwn(projected, "USERPROFILE")).toBe(false);
  });

  test("accepts the official portal default with either final slash and refuses other URL changes", () => {
    const credentialed = new URL("https://plugins.gradle.org/m2");
    credentialed.username = "fixture";
    credentialed.password = "placeholder";
    for (const [url, role] of [
      ["https://plugins.gradle.org/m2", "plugins"],
      ["https://repo.maven.apache.org/maven2", "origin"],
      ["https://dl.google.com/dl/android/maven2", "google"],
      ["https://maven-central.storage-download.googleapis.com/maven2", "mirror"],
    ]) {
      expect(repositoryRole(url)).toBe(role);
      expect(repositoryRole(`${url}/`)).toBe(role);
    }
    for (const invalid of [
      "http://plugins.gradle.org/m2",
      credentialed.href,
      "https://plugins.gradle.org.example.org/m2",
      "https://plugins.gradle.org/m2?alternate=true",
      "https://plugins.gradle.org/m2#alternate",
      "https://plugins.gradle.org/m2//",
      "https://plugins.gradle.org/m2/../other",
      "https://must-not-contact.invalid/maven2/",
    ])
      expect(repositoryRole(invalid)).toBeUndefined();
  });

  test("the committed wrapper pins the official distribution used by the fixture", () => {
    const committed = readFileSync(
      resolve(import.meta.dirname, "../../android/gradle/wrapper/gradle-wrapper.properties"),
      "utf8",
    );
    expect(pinnedDistribution(committed)).toEqual({
      version: "8.11.1",
      checksum: "f397b287023acdba1e9f6fc5ea72d22dd63669d59ed4a289a29b1a76eee151c6",
      directory: "gradle-8.11.1-bin",
      slot: "bpt9gzteqjrbo1mjrsomdt32c",
    });
  });

  test("Android CI prepares the pinned tools and runs the standalone fixture before its builds", () => {
    const workflow = parse(
      readFileSync(resolve(import.meta.dirname, "../../.github/workflows/android.yml"), "utf8"),
    );
    const steps = workflow.jobs["build-and-test"].steps;
    const fixture = steps.findIndex(
      (step) => step.run === "node scripts/ci/gradle-repository-fixture.mjs",
    );
    expect(fixture).toBeGreaterThan(0);
    const preceding = steps.slice(0, fixture);
    expect(
      preceding.some(
        (step) =>
          step.uses?.startsWith("actions/setup-java@") && step.with["java-version"] === "17",
      ),
    ).toBe(true);
    expect(
      preceding.some(
        (step) =>
          step.uses?.startsWith("actions/setup-node@") && step.with["node-version"] === "24",
      ),
    ).toBe(true);
    expect(
      preceding.some((step) => step.run === "$GITHUB_WORKSPACE/scripts/ci/gradlew.sh --version"),
    ).toBe(true);
    expect(
      steps.slice(fixture + 1).some((step) => step.run?.includes(":app:bundlePlayRelease")),
    ).toBe(true);
  });

  test("uses the committed URL's exact prepared wrapper directory", () => {
    expect(pinnedDistribution(properties)).toEqual({
      version: "8.11.1",
      checksum,
      directory: "gradle-8.11.1-bin",
      slot: "bpt9gzteqjrbo1mjrsomdt32c",
    });
    for (const invalid of [
      properties.replace(/distributionSha256Sum=.+/, ""),
      properties.replace("https", "http"),
      properties.replace("services.gradle.org", "must-not-contact.invalid"),
      properties.replace("-8.11.1-bin.zip", "-latest-bin.zip"),
    ])
      expect(() => pinnedDistribution(invalid)).toThrow();
  });

  test("refuses module paths that could leave the owned fixture", () => {
    expect(includedModules('include(":app")\ninclude(":core-transport")')).toEqual([
      "app",
      "core-transport",
    ]);
    for (const name of [":../outside", "/outside", ":app/../../outside", ":"]) {
      expect(() => includedModules(`include("${name}")`)).toThrow();
    }
  });

  test("the init script fences both repository namespaces before resolution", () => {
    const script = transportInit(18761);
    expect(script).toContain("gradle.beforeSettings");
    expect(script).toContain("settings.pluginManagement.repositories");
    expect(script).toContain("settings.dependencyResolutionManagement.repositories");
    expect(script).toContain("Fixture refused unknown repository");
    expect(script).toContain("http://127.0.0.1:18761/");
    for (const port of [0, -1, 65536, "18761"]) expect(() => transportInit(port)).toThrow();
  });

  test("serves distinct artifact provenance and the exact refusal status", async () => {
    const server = await serve({ version: "1.0.0", mirror: { jar: 200 }, origin: { jar: 429 } });
    const response = await fetch(`http://127.0.0.1:${server.port}/mirror/${artifactPath}`);
    const bytes = Buffer.from(await response.arrayBuffer());
    expect(response.status).toBe(200);
    assertResolution({ exitCode: 0, bytes, expectedRole: "mirror", requests: server.requests });
    expect(() =>
      assertResolution({ exitCode: 0, bytes, expectedRole: "origin", requests: [] }),
    ).toThrow();
    expect((await fetch(`http://127.0.0.1:${server.port}/origin/${artifactPath}`)).status).toBe(
      429,
    );
    expect(
      (await fetch(`http://127.0.0.1:${server.port}/unrecognised/${artifactPath}`)).status,
    ).toBe(403);
  });

  test("HEAD and missing metadata controls do not accidentally serve bytes", async () => {
    const server = await serve({ version: "1.0.0", mirror: { jar: 200 } });
    const head = await fetch(`http://127.0.0.1:${server.port}/mirror/${artifactPath}`, {
      method: "HEAD",
    });
    expect(head.status).toBe(200);
    expect(head.headers.get("content-length")).not.toBe("0");
    expect((await head.arrayBuffer()).byteLength).toBe(0);
    expect(
      (
        await fetch(
          `http://127.0.0.1:${server.port}/mirror/${artifactPath.replace(".jar", ".pom")}`,
        )
      ).status,
    ).toBe(404);
  });

  test("cannot report a zero-artifact success or networked offline pass", () => {
    expect(() =>
      assertResolution({ exitCode: 0, bytes: undefined, expectedRole: "mirror", requests: [] }),
    ).toThrow();
    expect(() =>
      assertResolution({ exitCode: 0, bytes: undefined, expectedRole: null, requests: [] }),
    ).toThrow();
    expect(() =>
      assertResolution({
        exitCode: 1,
        bytes: Buffer.from("invented"),
        expectedRole: null,
        requests: [],
      }),
    ).toThrow();
    expect(() =>
      assertResolution({
        exitCode: 1,
        bytes: undefined,
        expectedRole: null,
        requests: [{}],
        offline: true,
      }),
    ).toThrow();
    assertResolution({ exitCode: 1, bytes: undefined, expectedRole: null, requests: [] });
  });

  test("a setup failure cannot substitute for the expected repository refusal", () => {
    const result = {
      exitCode: 1,
      bytes: undefined,
      expectedRole: null,
      requiredResponses: [{ role: "mirror", kind: "pom", status: 503 }],
    };
    expect(() => assertResolution({ ...result, requests: [] })).toThrow(
      "Missing controlled repository response",
    );
    expect(() =>
      assertResolution({ ...result, requests: [{ role: "origin", kind: "pom", status: 503 }] }),
    ).toThrow();
    assertResolution({ ...result, requests: [{ role: "mirror", kind: "pom", status: 503 }] });
  });

  test("computes the longest silence one failing repository request can cause", () => {
    const budget = repositoryRequestBudget(
      `org.gradle.parallel=true\n${retrySettings(5, 2000, 10000, 10000)}\n`,
    );
    expect(budget).toMatchObject({
      tentatives: 5,
      backoffSeconds: 30,
      unansweredSeconds: 80,
      worstSeconds: 130,
    });
    expect(budget.lines).toHaveLength(4);
    // The settings that let one request rate-limited by Central stay silent past
    // the CI wrapper's 900 s stall limit.
    expect(repositoryRequestBudget(retrySettings(8, 5000, 10000, 20000)).worstSeconds).toBe(875);
    for (const incomplete of [
      retrySettings(5, 2000, 10000, 10000).split("\n").slice(1).join("\n"),
      retrySettings(0, 2000, 10000, 10000),
      retrySettings("5s", 2000, 10000, 10000),
      `# ${retrySettings(5, 2000, 10000, 10000)}`,
    ])
      expect(() => repositoryRequestBudget(incomplete)).toThrow("gradle.properties must set");
  });

  test("keeps the committed retry budget well inside the CI wrapper's stall limit", () => {
    const stall = stallLimitSeconds(committed("scripts/ci/gradlew.sh"));
    expect(stall).toBe(900);
    assertRequestBudget(repositoryRequestBudget(committed("android/gradle.properties")), stall);
    expect(() =>
      assertRequestBudget(repositoryRequestBudget(retrySettings(8, 5000, 10000, 20000)), stall),
    ).toThrow("more than 1/4 of the 900 s stall limit");
    expect(() => stallLimitSeconds('stall_limit="${OMNESIS_GRADLE_STALL_SECONDS}"')).toThrow();
  });

  test("both repository lists try the hosted Central mirror before Central", () => {
    const settings = committed("android/settings.gradle.kts");
    const mirror = 'maven("https://maven-central.storage-download.googleapis.com/maven2/")';
    for (const block of ["pluginManagement", "dependencyResolutionManagement"]) {
      const start = settings.indexOf(`${block} {`);
      const end = settings.indexOf("\n}\n", start);
      const body = settings.slice(start, end);
      expect(start, block).toBeGreaterThanOrEqual(0);
      expect(body.indexOf(mirror), block).toBeGreaterThan(0);
      expect(body.indexOf(mirror), block).toBeLessThan(body.indexOf("mavenCentral()"));
    }
  });

  test("serves the plugin marker and can accept a request without ever answering", async () => {
    const server = await serve({
      version: "1.0.6",
      mirror: { marker: 200, pom: "hang" },
    });
    const marker =
      "dev/omnesis/fixture/runtime-probe/dev.omnesis.fixture.runtime-probe.gradle.plugin/1.0.6/dev.omnesis.fixture.runtime-probe.gradle.plugin-1.0.6.pom";
    const response = await fetch(`http://127.0.0.1:${server.port}/mirror/${marker}`);
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("<artifactId>runtime-probe</artifactId>");
    const unanswered = await fetch(
      `http://127.0.0.1:${server.port}/mirror/${artifactPath.replaceAll("1.0.0", "1.0.6").replace(".jar", ".pom")}`,
      { signal: AbortSignal.timeout(300) },
    ).then(
      () => "answered",
      (error) => error.name,
    );
    expect(unanswered).toBe("TimeoutError");
    expect(server.requests).toEqual([
      { role: "mirror", kind: "marker", method: "GET", status: 200 },
      { role: "mirror", kind: "pom", method: "GET", status: "hang" },
    ]);
  });
});
