// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { checkFailureMessage, runCheckCommand } from "../lib/check-process.mjs";
import { ownedProcessCleanupReceipt } from "../../packages/platform/src/owned-process-cleanup.ts";

const ROOT = resolve(import.meta.dirname, "../..");
const GROUP_PATH = "dev/omnesis/fixture/runtime-probe";
// The plugin marker Gradle looks up for `id("dev.omnesis.fixture.runtime-probe")`.
const PLUGIN_ID = "dev.omnesis.fixture.runtime-probe";
const MARKER = `${PLUGIN_ID}.gradle.plugin`;
// A repository request that never succeeds must fail well before the CI
// wrapper's silence limit stops the build with nothing but thread dumps.
const STALL_SHARE = 4;
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");

export function pinnedDistribution(properties) {
  const raw = properties
    .match(/^distributionUrl=(.+)$/m)?.[1]
    ?.trim()
    .replace(/\\([:=\\])/g, "$1");
  const url = raw && new URL(raw);
  const version = url?.pathname.match(
    /^\/distributions\/gradle-(\d+\.\d+(?:\.\d+)?)-bin\.zip$/,
  )?.[1];
  const checksum = properties.match(/^distributionSha256Sum=([a-f\d]{64})\s*$/m)?.[1];
  if (
    !version ||
    !checksum ||
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !["services.gradle.org", "downloads.gradle.org"].includes(url.hostname)
  )
    throw new Error("Gradle distribution must be official, versioned and checksummed");
  // The committed wrapper uses an unsigned MD5, encoded in base 36, for its URL directory.
  const slot = BigInt(`0x${createHash("md5").update(url.href).digest("hex")}`).toString(36);
  return { version, checksum, slot, directory: `gradle-${version}-bin` };
}

export function includedModules(settings) {
  return [...settings.matchAll(/^include\("([^"\n]+)"\)/gm)].map(([, name]) => {
    if (!/^:[a-z][a-z\d-]*$/.test(name)) throw new Error("Unsupported fixture module path");
    return name.slice(1);
  });
}

const REPOSITORIES = [
  ["https://dl.google.com/dl/android/maven2", "google"],
  ["https://repo.maven.apache.org/maven2", "origin"],
  ["https://repo1.maven.org/maven2", "origin"],
  ["https://maven-central.storage-download.googleapis.com/maven2", "mirror"],
  ["https://plugins.gradle.org/m2", "plugins"],
];

const RETRY_PROPERTIES = {
  tentatives: "org.gradle.internal.repository.max.tentatives",
  backoffMs: "org.gradle.internal.repository.initial.backoff",
  connectMs: "org.gradle.internal.http.connectionTimeout",
  readMs: "org.gradle.internal.http.socketTimeout",
};

/**
 * The longest one repository request can keep Gradle silent under the committed
 * retry settings. Gradle makes `tentatives` tries, sleeping `backoff` before the
 * second and twice as long before each later one; each try may spend the
 * connect limit and then the read limit. `unansweredSeconds` is the case of a
 * server that accepts the connection and never answers.
 */
export function repositoryRequestBudget(properties) {
  const values = {};
  const lines = [];
  for (const [key, name] of Object.entries(RETRY_PROPERTIES)) {
    const line = properties.match(
      new RegExp(`^systemProp\\.${name.replaceAll(".", "\\.")}=(\\d+)[ \\t]*$`, "m"),
    );
    if (!line || Number(line[1]) < 1)
      throw new Error(`gradle.properties must set systemProp.${name}`);
    values[key] = Number(line[1]);
    lines.push(line[0].trim());
  }
  const { tentatives, backoffMs, connectMs, readMs } = values;
  const backoffSeconds = (backoffMs * (2 ** (tentatives - 1) - 1)) / 1000;
  return {
    tentatives,
    backoffSeconds,
    unansweredSeconds: (tentatives * readMs) / 1000 + backoffSeconds,
    worstSeconds: (tentatives * (connectMs + readMs)) / 1000 + backoffSeconds,
    lines,
  };
}

/** The silence limit scripts/ci/gradlew.sh applies by default. */
export function stallLimitSeconds(wrapper) {
  const limit = wrapper.match(/^stall_limit="\$\{OMNESIS_GRADLE_STALL_SECONDS:-(\d+)\}"$/m)?.[1];
  if (!limit) throw new Error("The CI Gradle wrapper must declare its default stall limit");
  return Number(limit);
}

/** Refuse retry settings that let one failing request approach the stall limit. */
export function assertRequestBudget(budget, stallSeconds) {
  assert.ok(
    budget.worstSeconds * STALL_SHARE <= stallSeconds,
    `One failing repository request may keep Gradle silent for ${budget.worstSeconds} s, ` +
      `more than 1/${STALL_SHARE} of the ${stallSeconds} s stall limit`,
  );
}

/** Gradle defaults and documentation differ only in the final slash. */
export function repositoryRole(address) {
  return REPOSITORIES.find(([url]) => address === url || address === `${url}/`)?.[1];
}

/** Remap repositories as they are added, before plugin or project resolution. */
export function transportInit(port) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid fixture port");
  const transports = REPOSITORIES.flatMap(([url]) => [url, `${url}/`])
    .map((url) => `  '${url}': '${repositoryRole(url)}'`)
    .join(",\n");
  return `import org.gradle.api.artifacts.repositories.MavenArtifactRepository
def transports = [
${transports}
]
gradle.beforeSettings { settings ->
  [settings.pluginManagement.repositories, settings.dependencyResolutionManagement.repositories].each { repositories ->
    repositories.all { repository ->
      if (!(repository instanceof MavenArtifactRepository)) throw new GradleException('Fixture refused non-Maven repository')
      def role = transports[repository.url.toString()]
      if (role == null) {
        new File(settings.settingsDir, 'refused-repository.marker').text = 'unknown-repository'
        throw new GradleException('Fixture refused unknown repository')
      }
      repository.url = uri('http://127.0.0.1:${port}/' + role + '/')
      repository.allowInsecureProtocol = true
    }
  }
}
`;
}

function artifact(role) {
  // A valid empty ZIP with an invented comment; resolution never executes it.
  const comment = Buffer.from(`invented-${role}-runtime`);
  const zip = Buffer.alloc(22);
  zip.writeUInt32LE(0x06054b50);
  zip.writeUInt16LE(comment.length, 20);
  return Buffer.concat([zip, comment]);
}

export async function repositoryServer() {
  let scenario = { version: "1.0.0" };
  const requests = [];
  const server = createServer((request, response) => {
    const path = new URL(request.url, "http://127.0.0.1").pathname;
    const match = path.match(/^\/(google|origin|mirror|plugins)\/(.+)$/);
    if (!match || !["GET", "HEAD"].includes(request.method)) {
      response.writeHead(403).end();
      return;
    }
    const [, role, relative] = match;
    const base = `${GROUP_PATH}/${scenario.version}/runtime-probe-${scenario.version}`;
    const marker = `${GROUP_PATH}/${MARKER}/${scenario.version}/${MARKER}-${scenario.version}`;
    const markerRequest = relative.startsWith(marker);
    const suffix = markerRequest
      ? relative.slice(marker.length)
      : relative.startsWith(base)
        ? relative.slice(base.length)
        : "unknown";
    const kind = markerRequest
      ? suffix.startsWith(".pom")
        ? "marker"
        : "other"
      : suffix.startsWith(".pom")
        ? "pom"
        : suffix.startsWith(".jar")
          ? "jar"
          : "other";
    let status = scenario[role]?.[kind] ?? 404;
    if (status === "hang") {
      // Accept the request and never answer, like a repository stuck behind a
      // load balancer: only Gradle's read limit ends each try.
      requests.push({ role, kind, method: request.method, status });
      return;
    }
    let body = Buffer.alloc(0);
    if (status === 200 && kind === "marker") {
      body = Buffer.from(
        `<project><modelVersion>4.0.0</modelVersion><groupId>${PLUGIN_ID}</groupId><artifactId>${MARKER}</artifactId><version>${scenario.version}</version><packaging>pom</packaging><dependencies><dependency><groupId>dev.omnesis.fixture</groupId><artifactId>runtime-probe</artifactId><version>${scenario.version}</version></dependency></dependencies></project>`,
      );
    } else if (status === 200 && kind === "pom") {
      body = Buffer.from(
        `<project><modelVersion>4.0.0</modelVersion><groupId>dev.omnesis.fixture</groupId><artifactId>runtime-probe</artifactId><version>${scenario.version}</version></project>`,
      );
    } else if (status === 200 && kind === "jar") body = artifact(role);
    if (status === 200 && /\.(sha1|sha256|md5)$/.test(suffix)) {
      const algorithm = suffix.split(".").at(-1);
      body = Buffer.from(createHash(algorithm).update(body).digest("hex"));
    } else if (status === 200 && ![".pom", ".jar"].includes(suffix)) status = 404;
    requests.push({ role, kind, method: request.method, status });
    response.writeHead(status, { "Content-Length": status === 200 ? body.length : 0 });
    response.end(request.method === "HEAD" || status !== 200 ? undefined : body);
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  return {
    port: server.address().port,
    requests,
    select(value) {
      if (!/^1\.0\.\d+$/.test(value.version)) throw new Error("Invalid fixture version");
      scenario = value;
      requests.length = 0;
    },
    async close() {
      server.closeAllConnections();
      await new Promise((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    },
  };
}

export function assertResolution({
  exitCode,
  bytes,
  expectedRole,
  requests,
  offline = false,
  requiredResponses = [],
}) {
  for (const required of requiredResponses) {
    assert.ok(
      requests.some((request) =>
        Object.entries(required).every(([key, value]) => request[key] === value),
      ),
      `Missing controlled repository response: ${JSON.stringify(required)}`,
    );
  }
  if (expectedRole === null) {
    assert.notEqual(exitCode, 0, "An unavailable artifact must fail resolution");
    assert.equal(bytes, undefined, "A refused resolution must stage nothing");
  } else {
    assert.equal(exitCode, 0, "The expected repository must resolve the fixture artifact");
    assert.equal(
      bytes && hash(bytes),
      hash(artifact(expectedRole)),
      "Staged artifact provenance differs",
    );
  }
  if (offline) assert.equal(requests.length, 0, "Offline resolution made an HTTP request");
}

function preparedDistribution(gradleUserHome, pin) {
  const path = join(gradleUserHome, "wrapper/dists", pin.directory, pin.slot);
  const distribution = join(path, `gradle-${pin.version}`);
  if (
    existsSync(join(path, `${pin.directory}.zip.ok`)) &&
    existsSync(join(distribution, "bin/gradle"))
  )
    return { path, slot: pin.slot, distribution };
  throw new Error("Prepare the checksummed committed Gradle wrapper before this fixture");
}

export function gradleFixtureEnvironment(gradleUserHome, inherited = process.env) {
  return {
    ...inherited,
    GRADLE_USER_HOME: gradleUserHome,
    OMNESIS_GRADLE_OFFLINE: "",
  };
}

async function boundedGradle(project, gradleUserHome, args) {
  const signals = new EventEmitter();
  let stopped = false;
  const stop = () => {
    stopped = true;
    signals.emit("SIGTERM");
  };
  for (const name of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(name, stop);
  // Above the slowest case, a request that is never answered under the committed
  // retry settings, and far below what it would take if they let it approach
  // the CI wrapper's silence limit.
  const deadline = setTimeout(stop, 180_000);
  try {
    const code = await runCheckCommand("bash", [join(ROOT, "scripts/ci/gradlew.sh"), ...args], {
      cwd: project,
      env: gradleFixtureEnvironment(gradleUserHome),
      signalEmitter: signals,
    });
    if (stopped) throw new Error("Gradle repository fixture exceeded its deadline or was stopped");
    return code;
  } finally {
    clearTimeout(deadline);
    for (const name of ["SIGTERM", "SIGINT", "SIGHUP"]) process.removeListener(name, stop);
  }
}

export async function verifyRepositories() {
  const javaCommand = process.env.JAVA_HOME ? join(process.env.JAVA_HOME, "bin/java") : "java";
  const java = spawnSync(javaCommand, ["-version"], { encoding: "utf8", timeout: 5000 });
  if (java.status !== 0 || !/version "17[.+-]/.test(java.stderr))
    throw new Error("Prepare JDK 17 before this fixture");
  const settingsPath = join(ROOT, "android/settings.gradle.kts");
  const settings = readFileSync(settingsPath, "utf8");
  const properties = readFileSync(
    join(ROOT, "android/gradle/wrapper/gradle-wrapper.properties"),
    "utf8",
  );
  const pin = pinnedDistribution(properties);
  const buildPropertiesPath = join(ROOT, "android/gradle.properties");
  const buildProperties = readFileSync(buildPropertiesPath, "utf8");
  const budget = repositoryRequestBudget(buildProperties);
  assertRequestBudget(
    budget,
    stallLimitSeconds(readFileSync(join(ROOT, "scripts/ci/gradlew.sh"), "utf8")),
  );
  const prepared = preparedDistribution(
    process.env.GRADLE_USER_HOME || join(homedir(), ".gradle"),
    pin,
  );
  const launcher = join(prepared.distribution, "lib", `gradle-launcher-${pin.version}.jar`);
  const launcherHash = hash(readFileSync(launcher));
  const wrapperInputs = [
    "gradlew",
    "gradle/wrapper/gradle-wrapper.jar",
    "gradle/wrapper/gradle-wrapper.properties",
  ];
  const wrapperHashes = Object.fromEntries(
    wrapperInputs.map((name) => [name, hash(readFileSync(join(ROOT, "android", name)))]),
  );
  const scriptHash = hash(readFileSync(new URL(import.meta.url)));
  const ciWrapperHash = hash(readFileSync(join(ROOT, "scripts/ci/gradlew.sh")));
  process.stdout.write(
    `Repository fixture provenance: ${JSON.stringify({
      stage: "before",
      settingsSha256: hash(settings),
      buildPropertiesSha256: hash(buildProperties),
      requestBudget: {
        tentatives: budget.tentatives,
        unansweredSeconds: budget.unansweredSeconds,
        worstSeconds: budget.worstSeconds,
      },
      fixtureScriptSha256: scriptHash,
      ciWrapperSha256: ciWrapperHash,
      wrapperHashes,
      gradleVersion: pin.version,
      distributionSha256: pin.checksum,
      preparedLauncherSha256: launcherHash,
      javaMajor: 17,
    })}\n`,
  );
  const work = mkdtempSync(join(tmpdir(), "omnesis-gradle-repositories-"));
  const gradleUserHome = join(work, "gradle-user-home");
  const project = join(work, "project");
  const slot = join(gradleUserHome, "wrapper/dists", pin.directory, prepared.slot);
  let canRetire = true;
  let server;
  try {
    server = await repositoryServer();
    mkdirSync(slot, { recursive: true });
    cpSync(prepared.distribution, join(slot, `gradle-${pin.version}`), { recursive: true });
    writeFileSync(join(slot, `${pin.directory}.zip.ok`), "");
    mkdirSync(join(project, "gradle/wrapper"), { recursive: true });
    for (const relative of wrapperInputs)
      cpSync(join(ROOT, "android", relative), join(project, relative));
    writeFileSync(join(project, "settings.gradle.kts"), settings);
    for (const name of includedModules(settings))
      mkdirSync(join(project, name), { recursive: true });
    const buildScript = (plugin) =>
      `${plugin ? `plugins { id '${PLUGIN_ID}' version '${plugin}' apply false }\n` : ""}configurations { probe }
def probeVersion = providers.gradleProperty('probeVersion').get()
dependencies { add('probe', 'dev.omnesis.fixture:runtime-probe:' + probeVersion) }
tasks.register('resolveProbe', Sync) { from configurations.probe; into layout.buildDirectory.dir('resolved') }
`;
    // The committed retry settings apply to every case; the fast cases override
    // them on the command line, which takes precedence over gradle.properties.
    writeFileSync(
      join(project, "gradle.properties"),
      `org.gradle.jvmargs=-Xmx384m -Duser.home=${gradleUserHome}\norg.gradle.daemon=false\n${budget.lines.join("\n")}\n`,
    );
    const init = join(work, "transport.init.gradle");
    writeFileSync(init, transportInit(server.port));
    const committedRetries = [
      "resolveProbe",
      "--no-daemon",
      "--console=plain",
      "--max-workers=1",
      "--init-script",
      init,
      `-Duser.home=${gradleUserHome}`,
    ];
    const args = [
      ...committedRetries,
      "-Dorg.gradle.internal.repository.max.tentatives=1",
      "-Dorg.gradle.internal.repository.initial.backoff=1",
    ];
    const cases = [
      {
        name: "mirror while origin is rate limited",
        version: "1.0.0",
        mirror: { pom: 200, jar: 200 },
        origin: { pom: 429, jar: 429 },
        role: "mirror",
        noOrigin: true,
        requiredResponses: [{ role: "mirror", kind: "jar", status: 200 }],
      },
      { name: "warm cache works offline", version: "1.0.0", role: "mirror", offline: true },
      {
        name: "plugins resolve from the mirror while origin is rate limited",
        version: "1.0.6",
        plugin: true,
        mirror: { marker: 200, pom: 200, jar: 200 },
        origin: { marker: 429, pom: 429, jar: 429 },
        role: "mirror",
        noOrigin: true,
        requiredResponses: [{ role: "mirror", kind: "marker", status: 200 }],
      },
      {
        name: "missing mirror metadata falls back to origin",
        version: "1.0.1",
        origin: { pom: 200, jar: 200 },
        role: "origin",
        requiredResponses: [
          { role: "mirror", kind: "pom", status: 404 },
          { role: "origin", kind: "jar", status: 200 },
        ],
      },
      {
        name: "mirror server failure does not silently switch origin",
        version: "1.0.2",
        mirror: { pom: 503, jar: 503 },
        origin: { pom: 200, jar: 200 },
        role: null,
        noOrigin: true,
        requiredResponses: [{ role: "mirror", kind: "pom", status: 503 }],
      },
      {
        name: "an unanswered mirror fails within the committed retry budget",
        version: "1.0.7",
        committedRetries: true,
        mirror: { pom: "hang" },
        origin: { pom: 200, jar: 200 },
        role: null,
        noOrigin: true,
        mirrorTries: budget.tentatives,
      },
      {
        name: "metadata origin remains sticky when artifact is missing",
        version: "1.0.3",
        mirror: { pom: 200, jar: 404 },
        origin: { pom: 200, jar: 200 },
        role: null,
        noOrigin: true,
        requiredResponses: [
          { role: "mirror", kind: "pom", status: 200 },
          { role: "mirror", kind: "jar", status: 404 },
        ],
      },
      {
        name: "missing artifact everywhere fails closed",
        version: "1.0.4",
        role: null,
        requiredResponses: [
          { role: "mirror", kind: "pom", status: 404 },
          { role: "origin", kind: "pom", status: 404 },
        ],
      },
    ];
    for (const scenario of cases) {
      server.select(scenario);
      rmSync(join(project, "build/resolved"), { recursive: true, force: true });
      writeFileSync(
        join(project, "build.gradle"),
        buildScript(scenario.plugin ? scenario.version : undefined),
      );
      const started = Date.now();
      const code = await boundedGradle(project, gradleUserHome, [
        ...(scenario.committedRetries ? committedRetries : args),
        `-PprobeVersion=${scenario.version}`,
        ...(scenario.offline ? ["--offline"] : []),
      ]);
      const staged = join(project, "build/resolved", `runtime-probe-${scenario.version}.jar`);
      const bytes = existsSync(staged) ? readFileSync(staged) : undefined;
      // The controlled red must show a real refused repository request, not merely a harness error.
      process.stdout.write(
        `Repository fixture result: ${JSON.stringify({
          name: scenario.name,
          exitCode: code,
          seconds: Math.round((Date.now() - started) / 1000),
          stagedSha256: bytes ? hash(bytes) : null,
          requests: server.requests,
        })}\n`,
      );
      assertResolution({
        exitCode: code,
        bytes,
        expectedRole: scenario.role,
        requests: server.requests,
        offline: scenario.offline,
        requiredResponses: scenario.requiredResponses,
      });
      if (scenario.noOrigin)
        assert.equal(server.requests.filter((r) => r.role === "origin").length, 0);
      if (scenario.mirrorTries !== undefined)
        assert.equal(
          server.requests.filter((r) => r.role === "mirror" && r.status === "hang").length,
          scenario.mirrorTries,
          "Gradle must try an unanswered repository exactly as often as gradle.properties says",
        );
      process.stdout.write(`Repository fixture passed: ${scenario.name}\n`);
    }
    server.select({ version: "1.0.5" });
    rmSync(join(project, "build/resolved"), { recursive: true, force: true });
    writeFileSync(join(project, "build.gradle"), buildScript());
    writeFileSync(
      join(project, "settings.gradle.kts"),
      `${settings}\ndependencyResolutionManagement { repositories { maven("https://must-not-contact.invalid/maven2/") } }\n`,
    );
    const refused = await boundedGradle(project, gradleUserHome, [...args, "-PprobeVersion=1.0.5"]);
    assert.notEqual(refused, 0);
    assert.equal(
      readFileSync(join(project, "refused-repository.marker"), "utf8"),
      "unknown-repository",
    );
    assert.equal(server.requests.length, 0, "An unknown repository reached dependency resolution");
    process.stdout.write(
      "Repository fixture passed: unknown repositories are refused before resolution\n",
    );
  } catch (error) {
    if (ownedProcessCleanupReceipt(error) !== undefined) canRetire = false;
    throw error;
  } finally {
    try {
      // Failure evidence must pin unchanged inputs too, including the controlled red.
      assert.equal(readFileSync(settingsPath, "utf8"), settings);
      assert.equal(readFileSync(buildPropertiesPath, "utf8"), buildProperties);
      for (const name of wrapperInputs)
        assert.equal(hash(readFileSync(join(ROOT, "android", name))), wrapperHashes[name]);
      assert.equal(hash(readFileSync(launcher)), launcherHash);
      assert.equal(hash(readFileSync(new URL(import.meta.url))), scriptHash);
      assert.equal(hash(readFileSync(join(ROOT, "scripts/ci/gradlew.sh"))), ciWrapperHash);
      process.stdout.write(
        'Repository fixture provenance: {"stage":"after","inputsUnchanged":true}\n',
      );
    } finally {
      try {
        if (server) await server.close();
      } finally {
        if (canRetire) rmSync(work, { recursive: true, force: true });
      }
    }
  }
}

if (import.meta.main) {
  verifyRepositories().catch((error) => {
    process.stderr.write(`Repository fixture failed: ${checkFailureMessage(error)}\n`);
    process.exitCode = 1;
  });
}
