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
    const suffix = relative.startsWith(base) ? relative.slice(base.length) : "unknown";
    const kind = suffix.startsWith(".pom") ? "pom" : suffix.startsWith(".jar") ? "jar" : "other";
    let status = scenario[role]?.[kind] ?? 404;
    let body = Buffer.alloc(0);
    if (status === 200 && kind === "pom") {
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
  const deadline = setTimeout(stop, 120_000);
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
    writeFileSync(
      join(project, "build.gradle"),
      `configurations { probe }
def probeVersion = providers.gradleProperty('probeVersion').get()
dependencies { add('probe', 'dev.omnesis.fixture:runtime-probe:' + probeVersion) }
tasks.register('resolveProbe', Sync) { from configurations.probe; into layout.buildDirectory.dir('resolved') }
`,
    );
    writeFileSync(
      join(project, "gradle.properties"),
      `org.gradle.jvmargs=-Xmx384m -Duser.home=${gradleUserHome}\norg.gradle.daemon=false\n`,
    );
    const init = join(work, "transport.init.gradle");
    writeFileSync(init, transportInit(server.port));
    const args = [
      "resolveProbe",
      "--no-daemon",
      "--console=plain",
      "--max-workers=1",
      "--init-script",
      init,
      `-Duser.home=${gradleUserHome}`,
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
      const code = await boundedGradle(project, gradleUserHome, [
        ...args,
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
      process.stdout.write(`Repository fixture passed: ${scenario.name}\n`);
    }
    server.select({ version: "1.0.5" });
    rmSync(join(project, "build/resolved"), { recursive: true, force: true });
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
