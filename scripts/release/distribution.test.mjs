// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { execFile, execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { EventEmitter } from "node:events";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { parse } from "yaml";
import { afterEach, expect, test } from "vitest";
import { releaseAssets } from "../distribution/release-assets.mjs";
import { archiveRuntime } from "../runtime/archive.mjs";
import { buildPackages } from "../distribution/package.mjs";
import { fetchRelease } from "../distribution/npm-launcher.cjs";
import { buildNpm, publicationPolicy } from "../distribution/npm.mjs";
import {
  desktopArtifactName,
  writeDesktopArtifact,
  writeDesktopReleasePolicy,
} from "./desktop-artifacts.mjs";

const { version } = JSON.parse(
  readFileSync(new URL("../../packages/cli/package.json", import.meta.url), "utf8"),
);
const roots = [];
const platform = `${process.platform}-${process.arch}`;
const supported = ["darwin-x64", "darwin-arm64", "linux-x64", "linux-arm64"];
const testEnv = { OMNESIS_TELEMETRY: "off", OMNESIS_RUNTIME_MODE: "test", PATH: process.env.PATH };
const archiveName = (target) => `Omnesis-${version}-${target}.tar.gz`;
const json = (path) => JSON.parse(readFileSync(path, "utf8"));
const execute = promisify(execFile);

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

async function example(targets = supported) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "omnesis-distribution-")));
  roots.push(root);
  const input = join(root, "input"),
    runtime = join(root, "input tree");
  mkdirSync(join(runtime, "bin"), { recursive: true });
  mkdirSync(join(runtime, "node_modules"));
  mkdirSync(join(runtime, "packages/cli/dist"), { recursive: true });
  symlinkSync("../packages/cli", join(runtime, "node_modules/omnesis"));
  writeFileSync(join(runtime, "packages/cli/dist/index.js"), "test payload");
  writeFileSync(join(runtime, "bin/node"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  writeFileSync(
    join(runtime, "bin/omnesis"),
    `#!/bin/sh
set -eu
cd -P "$(dirname "$0")/.."
test "$(cat node_modules/omnesis/dist/index.js)" = "test payload"
printf '%s\\n' "$@"
cat omnesis-distribution.json
`,
    { mode: 0o755 },
  );
  writeFileSync(
    join(runtime, "omnesis-distribution.json"),
    JSON.stringify({ format: 1, method: "archive" }),
  );
  for (const key of targets) {
    const [platform, architecture] = key.split("-");
    writeFileSync(
      join(runtime, "runtime.json"),
      JSON.stringify({ format: 1, platform, architecture, productVersion: version }),
    );
    await archiveRuntime(runtime, join(input, archiveName(key)));
  }
  return {
    root,
    input,
    env: { ...testEnv, HOME: root },
    build: (kind, ...extra) =>
      buildPackages([kind, "--input", input, "--output", join(root, kind), ...extra]),
  };
}

test.skipIf(process.platform === "win32")(
  "Homebrew pins each OS and CPU to the actual bytes and the cask uses only release-qualified DMGs",
  async () => {
    const { root, input, build } = await example();
    const sha = "a".repeat(40);
    const desktop = join(root, "release");
    mkdirSync(desktop);
    writeDesktopReleasePolicy(desktop, { version, sha, enabled: true });
    for (const architecture of ["arm64", "x64"]) {
      const dir = join(desktop, "desktop", architecture);
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, desktopArtifactName(version, architecture)),
        `fixture-${architecture}`,
      );
      writeDesktopArtifact(dir, { version, sha, architecture, notarized: true });
    }
    await expect(
      build("brew", "--desktop-artifacts", desktop, "--revision", "b".repeat(40)),
    ).rejects.toThrow(/revision/);
    await expect(build("brew", "--base-url", "https://example.org/#bad")).rejects.toThrow(/HTTPS/);
    await build("brew", "--desktop-artifacts", desktop, "--revision", sha);
    const formula = readFileSync(join(root, "brew/Formula/omnesis.rb"), "utf8");
    for (const target of supported) {
      const name = archiveName(target);
      const digest = createHash("sha256")
        .update(readFileSync(join(input, name)))
        .digest("hex");
      expect(formula).toContain(`/${name}"\n      sha256 "${digest}"`);
    }
    expect(formula).toContain('"method":"brew"');
    expect(formula).toContain('system "/usr/bin/gzip", "-n", extension');
    expect(formula).toContain("def post_install");
    expect(formula).toContain('system "/usr/bin/gunzip", archive');
    expect(formula).not.toContain("service do");
    const cask = readFileSync(join(root, "brew/Casks/omnesis.rb"), "utf8");
    expect(cask).toContain("auto_updates true");
    expect(cask).toContain('app "Omnesis.app"');
    expect(cask).not.toMatch(/binary |zap /u);
    for (const arch of ["arm64", "x64"])
      expect(cask).toContain(
        createHash("sha256")
          .update("fixture-" + arch)
          .digest("hex"),
      );
    await expect(build("brew")).rejects.toThrow(/empty output/);
  },
);

test.skipIf(process.platform === "win32")(
  "wrong targets, incomplete CPU pairs, links and corrupt archives cannot generate recipes",
  async () => {
    const { input, build } = await example(["darwin-x64"]);
    await expect(build("brew")).rejects.toThrow(/both Mac/);
    const correct = join(input, archiveName("darwin-x64")),
      invalid = join(input, archiveName("darwin-arm64"));
    copyFileSync(correct, invalid);
    await expect(build("brew")).rejects.toThrow(/identity/);
    rmSync(invalid);
    symlinkSync(correct, invalid);
    await expect(build("brew")).rejects.toThrow(/canonical/);
    rmSync(invalid);
    const bad = join(input, "bad");
    symlinkSync("../../../escape", bad);
    execFileSync("tar", ["-czf", invalid, "-C", input, "bad"]);
    await expect(build("brew")).rejects.toThrow(/Unsafe/);
    writeFileSync(invalid, "corrupt");
    await expect(build("brew")).rejects.toThrow();
  },
);

test("public npm requires deliberate activation, every platform and a valid release tag", async () => {
  const input = {
    publish: true,
    registry: "https://registry.npmjs.org",
    access: "public",
    tag: "latest",
  };
  expect(publicationPolicy({}, version, []).dryRun).toBe(true);
  expect(() => publicationPolicy(input, version, supported, {})).toThrow(/OMNESIS_RELEASE_PUBLISH/);
  const armed = { OMNESIS_RELEASE_PUBLISH: "1" };
  expect(() => publicationPolicy(input, version, supported, armed)).toThrow(/ALLOW_PUBLIC/);
  armed.OMNESIS_ALLOW_PUBLIC_NPM_PUBLISH = "1";
  expect(() => publicationPolicy(input, version, ["linux-arm64"], armed)).toThrow(/four/);
  expect(() => publicationPolicy({ ...input, tag: "beta" }, version, supported, armed)).toThrow(
    /tag/,
  );
  expect(() =>
    publicationPolicy({ ...input, registry: "http://example.org" }, version, supported, armed),
  ).toThrow(/HTTPS/);
  expect(publicationPolicy(input, version, supported, armed).dryRun).toBe(false);
  await expect(buildNpm({ archives: supported, version, values: input })).rejects.toThrow(
    /only to a loopback registry/,
  );
});

// Tiny loopback registry: retain the exact PUT bodies and serve only what the
// real npm CLI uploaded. No npm cache, registries or credentials from the host.
test.skipIf(!supported.includes(platform))(
  "npm resumes, installs without scripts and starts safely from two processes",
  async () => {
    const { root, input, env } = await example();
    const packages = new Map(),
      uploads = [];
    const server = createServer(async (req, res) => {
      const name = decodeURIComponent(req.url.slice(1).split("?")[0]);
      if (req.method === "PUT") {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        packages.set(name, JSON.parse(Buffer.concat(chunks).toString("utf8")));
        uploads.push(name);
        res.writeHead(201).end('{"ok":true}');
        return;
      }
      if (name.includes("/-/")) {
        const [pkg, file] = name.split("/-/");
        const attachment = packages.get(pkg)?._attachments?.[file];
        if (attachment) {
          res.end(Buffer.from(attachment.data, "base64"));
          return;
        }
      }
      if (packages.has(name)) {
        res.end(JSON.stringify(packages.get(name)));
        return;
      }
      res.writeHead(404).end('{"error":"not found"}');
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const address = `127.0.0.1:${server.address().port}`,
        registry = `http://${address}/`;
      writeFileSync(
        join(root, ".npmrc"),
        `registry=${registry}\n//${address}/:_authToken=fixture\nfetch-retries=0\naudit=false\nfund=false\n`,
      );
      // A user-level scoped registry normally overrides npm's --registry.
      // Both local rehearsal and remote publication must honor the explicit target.
      const publishEnv = { ...env, "npm_config_@omnesis:registry": "http://127.0.0.1:1/" };
      const publish = (output) =>
        execute(
          process.execPath,
          [
            "scripts/distribution/package.mjs",
            "npm",
            "--input",
            input,
            "--output",
            join(root, output),
            "--publish",
            "--registry",
            registry,
            "--access",
            "public",
            "--tag",
            "latest",
          ],
          { env: publishEnv },
        );
      const name = "@omnesis/omnesis";
      await publish("first");
      expect(uploads).toEqual([name]);
      const launcher = readFileSync(join(root, "first", `omnesis-omnesis-${version}.tgz`));
      const resume = (digest) =>
        execute(process.execPath, [join(process.cwd(), "scripts/distribution/publish.mjs")], {
          env: {
            ...publishEnv,
            OMNESIS_RELEASE_PUBLISH: "1",
            RELEASE_TAG: "v" + version,
            PACKAGE_REGISTRY: registry,
            NPM_DIST_TAG: "latest",
            LAUNCHER_SHA256: digest,
          },
          cwd: join(root, "first"),
        });
      await expect(resume("0".repeat(64))).rejects.toThrow(/exact launcher/);
      await resume(createHash("sha256").update(launcher).digest("hex"));
      await publish("retry");
      expect(uploads).toEqual([name]);
      const prefix = join(root, "test prefix");
      await execute(
        "npm",
        ["install", "-g", "--prefix", prefix, "--ignore-scripts", `@omnesis/omnesis@${version}`],
        { env, cwd: root },
      );
      const run = () =>
        execute(join(prefix, "bin/omnesis"), ["alpha beta", "$fixture"], { env, cwd: root });
      await expect(run()).rejects.toThrow(/OMNESIS_RUNTIME_ARCHIVE/);
      const seed = join(input, archiveName(platform));
      env.OMNESIS_RUNTIME_ARCHIVE = seed;
      const [a, b] = await Promise.all([run(), run()]);
      expect(a.stdout).toEqual(b.stdout);
      const [arg1, arg2, receipt] = a.stdout.split("\n");
      expect([arg1, arg2]).toEqual(["alpha beta", "$fixture"]);
      expect(JSON.parse(receipt)).toEqual({
        format: 1,
        method: "npm-platform",
        launcher: realpathSync(join(prefix, "bin/omnesis")),
        node: process.execPath,
      });
      const cache = join(root, ".local/share/omnesis/npm");
      expect(readdirSync(cache)).toHaveLength(1);
      delete env.OMNESIS_RUNTIME_ARCHIVE;
      expect((await run()).stdout).toEqual(a.stdout);
      rmSync(cache, { recursive: true });
      // Ubuntu can create these parents with umask 002. Never execute from
      // that chain or change its permissions to make it usable.
      const local = join(root, ".local");
      const fallback = join(root, ".omnesis-npm");
      for (const parent of [local, join(local, "share")]) {
        chmodSync(parent, 0o775);
        env.OMNESIS_RUNTIME_ARCHIVE = seed;
        const runs = await Promise.all([run(), run()]);
        expect(runs.map((result) => result.stdout)).toEqual([a.stdout, a.stdout]);
        expect(lstatSync(parent).mode & 0o777).toBe(0o775);
        expect(existsSync(cache)).toBe(false);
        expect(lstatSync(fallback).mode & 0o777).toBe(0o700);
        expect(readdirSync(fallback)).toHaveLength(1);
        chmodSync(parent, 0o700);
        delete env.OMNESIS_RUNTIME_ARCHIVE;
        expect((await run()).stdout).toEqual(a.stdout);
        expect(existsSync(cache)).toBe(false);
        chmodSync(fallback, 0o775);
        await expect(run()).rejects.toThrow(/\.omnesis-npm for the npm runtime cache/);
        rmSync(fallback, { recursive: true });
      }
      symlinkSync(root, fallback);
      await expect(run()).rejects.toThrow(/\.omnesis-npm for the npm runtime cache/);
      rmSync(fallback);
      const file = packages.get(name).versions[version];
      file.dist.integrity = "sha512-incorrect";
      await expect(publish("mismatch")).rejects.toThrow(/different artifact/);
      const bytes = readFileSync(seed);
      bytes[0] ^= 1;
      writeFileSync(seed, bytes);
      env.OMNESIS_RUNTIME_ARCHIVE = seed;
      await expect(run()).rejects.toThrow(/checksum mismatch/);
      appendFileSync(seed, "tamper");
      await expect(run()).rejects.toThrow(/exceeds/);
      expect(readdirSync(cache)).toEqual([]);
      rmSync(cache, { recursive: true });
      chmodSync(local, 0o777);
      await expect(run()).rejects.toThrow(/\.local for the npm runtime cache/);
      expect(existsSync(cache)).toBe(false);
      chmodSync(local, 0o700);
      symlinkSync(root, cache);
      await expect(run()).rejects.toThrow(/runtime cache/);
    } finally {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  },
);

test.each([
  "https://example.org/archive",
  "http://release-assets.githubusercontent.com/archive",
  Object.assign(new URL("https://release-assets.githubusercontent.com/archive"), {
    username: "fixture",
  }).href,
  "https://release-assets.githubusercontent.com:8443/archive",
])("npm refuses redirects to %s without contacting the target", async (location) => {
  const calls = [];
  const request = (url, _options, respond) => {
    calls.push(url.origin);
    respond({ statusCode: 302, headers: { location }, destroy() {} });
    return new EventEmitter();
  };
  await expect(
    fetchRelease(new URL("https://github.com/test"), AbortSignal.timeout(1000), request),
  ).rejects.toThrow(/unavailable/);
  expect(calls).toEqual(["https://github.com"]);
});
test("npm follows one release asset redirect with no headers or credentials", async () => {
  const locations = [
    "https://github.com/example",
    "https://release-assets.githubusercontent.com/archive?signature=example",
  ];
  let i = 0;
  const signal = AbortSignal.timeout(1000);
  const request = (url, options, respond) => {
    expect(url.href).toBe(locations[i]);
    expect(options).toEqual({ agent: false, rejectUnauthorized: true, signal });
    respond(
      i++ === 0
        ? { statusCode: 302, headers: { location: locations[1] }, destroy() {} }
        : { statusCode: 200 },
    );
    return new EventEmitter();
  };
  expect(await fetchRelease(new URL(locations[0]), signal, request)).toEqual({ statusCode: 200 });
  expect(i).toBe(2);
});

const hasApt =
  process.platform === "linux" &&
  ["dpkg-deb", "apt-ftparchive", "gpg", "gpgv", "apt-get"].every(
    (command) => spawnSync(command, ["--version"]).status === 0,
  );
test.skipIf(!hasApt)(
  "APT installs from authenticated, architecture-specific indexes and rejects a tampered release",
  async () => {
    const { root, input, build, env } = await example(["linux-arm64", "linux-x64"]);
    const deb = join(root, "deb"),
      repo = join(root, "repository"),
      key = join(root, "keys");
    await build("deb");
    const packages = readdirSync(deb);
    expect(packages).toEqual([`omnesis_${version}-1_amd64.deb`, `omnesis_${version}-1_arm64.deb`]);
    const extract = join(root, "extracted");
    execFileSync("dpkg-deb", ["--extract", join(deb, packages[0]), extract]);
    expect(json(join(extract, "usr/lib/omnesis/omnesis-distribution.json"))).toEqual({
      format: 1,
      method: "apt",
    });
    expect(realpathSync(join(extract, "usr/bin/omnesis"))).toBe(
      join(extract, "usr/lib/omnesis/bin/omnesis"),
    );
    mkdirSync(key, { mode: 0o700 });
    env.GNUPGHOME = key;
    const run = (cmd, args) =>
      execFileSync(cmd, args, { encoding: "utf8", env, stdio: "pipe", timeout: 10000 });
    try {
      run("gpg", [
        "--batch",
        "--passphrase",
        "",
        "--quick-gen-key",
        "Test <fixture@example.org>",
        "ed25519",
        "sign",
        "1d",
      ]);
      const fingerprint = run("gpg", ["--with-colons", "--list-keys"])
        .split("\n")
        .find((line) => line.startsWith("fpr:"))
        .split(":")[9];
      const args = [
        "scripts/distribution/package.mjs",
        "apt",
        "--input",
        deb,
        "--output",
        repo,
        "--base-url",
        pathToFileURL(repo).href,
        "--signing-key",
        fingerprint,
      ];
      const second = await example(["linux-arm64"]);
      await second.build("deb", "--revision", "2");
      const single = args.map((value) => (value === deb ? join(second.root, "deb") : value));
      const remote = single.map((value) =>
        value === pathToFileURL(repo).href ? "https://packages.example.org/omnesis" : value,
      );
      expect(() => run(process.execPath, remote)).toThrow(/both amd64 and arm64/);
      expect(readdirSync(repo)).toEqual([]);
      run(process.execPath, single);
      expect(readFileSync(join(repo, "omnesis.sources"), "utf8")).toContain("Architectures: arm64");
      rmSync(repo, { recursive: true });
      const newer = `omnesis_${version}-2_arm64.deb`;
      copyFileSync(join(second.root, "deb", newer), join(deb, newer));
      expect(() => run(process.execPath, args)).toThrow(/matching current revision/);
      rmSync(join(deb, newer));
      run(process.execPath, args);
      for (const arch of ["amd64", "arm64"]) {
        const index = readFileSync(join(repo, `dists/stable/main/binary-${arch}/Packages`), "utf8");
        expect(index.match(/^Architecture: .+$/gmu)).toEqual(["Architecture: " + arch]);
      }
      const exported = join(repo, "omnesis-archive-keyring.gpg");
      const sources = join(root, "fixture.sources");
      writeFileSync(
        sources,
        readFileSync(join(repo, "omnesis.sources"), "utf8").replace(
          /Signed-By: .+/u,
          "Signed-By: " + exported,
        ),
      );
      const lists = join(root, "lists");
      mkdirSync(join(lists, "partial"), { recursive: true });
      env.APT_CONFIG = join(root, "apt.conf");
      writeFileSync(
        env.APT_CONFIG,
        `Dir::Etc::parts "-"; Dir::Etc::main "-";
Dir::Etc::sourceparts "-"; Dir::Etc::sourcelist "${sources}";
Dir::State::lists "${lists}"; Dir::Cache "${root}";
Dir::State::status "/dev/null"; Acquire::Languages "none";
`,
      );
      const update = () => run("apt-get", ["update", "--error-on=any"]);
      update();
      expect(run("apt-cache", ["policy", "omnesis"])).toContain("Candidate: " + version + "-1");
      writeFileSync(join(repo, "dists/stable/InRelease"), "invalid signature");
      expect(update).toThrow();
      expect(existsSync(join(input, archiveName("linux-arm64")))).toBe(true);
    } finally {
      run("gpgconf", ["--kill", "gpg-agent"]);
    }
  },
);

const workflow = parse(
  readFileSync(new URL("../../.github/workflows/release.yml", import.meta.url), "utf8"),
);
const { verify, runtimes, packages, launcher } = workflow.jobs;

test.skipIf(process.platform === "win32")(
  "release decisions gate native work and choose one remote npm publisher",
  async () => {
    const { root, env } = await example([]);
    const output = join(root, "outputs");
    const arm = verify.steps.find((step) => step.id === "arming");
    const select = (flag, repository = "omnesis-dev/Omnesis") => {
      writeFileSync(output, "");
      const ref = "refs/tags/v" + version;
      execFileSync("bash", ["-eu", "-c", arm.run], {
        stdio: "pipe",
        env: {
          ...env,
          ARMED: "false",
          IMAGE_PUBLISH: "0",
          GITHUB_OUTPUT: output,
          GITHUB_REPOSITORY: repository,
          GITHUB_REF: ref,
          GITHUB_EVENT_NAME: "push",
          GITHUB_WORKFLOW_REF: repository + "/.github/workflows/release.yml@" + ref,
          RELEASE_TAG: "v" + version,
          DISTRIBUTION_RELEASE: flag,
        },
      });
      return readFileSync(output, "utf8");
    };
    expect(select("")).toContain("distribution=false");
    expect(select("1")).toContain("distribution=true");
    expect(() => select("invalid")).toThrow();
    expect(() => select("1", "example/fork")).toThrow();
    expect(runtimes.with.target_sha).toBe("${{ needs.verify.outputs.sha }}");
    expect(packages.if).toContain("needs.runtimes.result == 'success'");
    expect(verify.outputs.armed).toContain("steps.arming.outputs.distribution == 'false'");
    expect(verify.outputs.launcher_armed).toBe(
      "${{ vars.OMNESIS_RELEASE_PUBLISH == '1' && steps.arming.outputs.distribution == 'true' }}",
    );
    expect(launcher.if).toContain("needs.github-release.result == 'success'");
    expect(launcher.if).toContain("needs.verify.outputs.launcher_armed == 'true'");
    expect(launcher.env.LAUNCHER_SHA256).toBe("${{ needs.packages.outputs.launcher_sha256 }}");
    expect(launcher.steps.find((step) => step.name?.startsWith("Re-attest")).run).toEqual(
      packages.steps.find((step) => step.name?.startsWith("Re-attest")).run,
    );
    const publish = launcher.steps.filter((step) =>
      step.run?.includes("scripts/distribution/publish.mjs"),
    );
    expect(publish.map((step) => step.env.NODE_AUTH_TOKEN)).toEqual([
      "${{ secrets.OMNESIS_RELEASE_REGISTRY_TOKEN }}",
      "${{ secrets.NPM_TOKEN }}",
    ]);
    expect(publish[0].env.OMNESIS_ALLOW_PUBLIC_NPM_PUBLISH).toBeUndefined();
    expect(publish[1].env.NPM_CONFIG_PROVENANCE).toBe("true");
  },
);

test.skipIf(!supported.includes(platform))(
  "local test tap only accepts the host architecture",
  async () => {
    const { root, input, build } = await example([platform]);
    await build("brew", "--test-local-tap");
    expect(readFileSync(join(root, "brew/Formula/omnesis.rb"), "utf8")).toContain(
      pathToFileURL(join(input, archiveName(platform))).href,
    );
    await expect((await example()).build("brew", "--test-local-tap")).rejects.toThrow(
      /current runtime/,
    );
  },
);

test.skipIf(process.platform !== "linux" || spawnSync("dpkg-deb", ["--version"]).status !== 0)(
  "the actual release shell stages four runtimes, both debs, the launcher and tap without a signing key",
  async () => {
    const { root, input, env } = await example();
    const sha = "a".repeat(40);
    const dir = join(root, "release");
    mkdirSync(dir);
    symlinkSync(join(process.cwd(), "scripts"), join(root, "scripts"));
    const assets = join(dir, "distribution");
    mkdirSync(assets);
    for (const name of readdirSync(input)) copyFileSync(join(input, name), join(assets, name));
    writeDesktopReleasePolicy(dir, { version, sha, enabled: false });
    const output = join(root, "outputs");
    execFileSync(
      "bash",
      ["-eu", "-c", "umask 077\n" + packages.steps.find((step) => step.id === "distribution").run],
      {
        cwd: root,
        env: {
          ...env,
          RUNNER_TEMP: root,
          RELEASE_SHA: sha,
          RELEASE_TAG: "v" + version,
          GITHUB_OUTPUT: output,
          DESKTOP: "false",
          npm_config_offline: "true",
        },
        stdio: "pipe",
        timeout: 30000,
      },
    );
    const files = releaseAssets(dir, { version, sha });
    expect(files).toHaveLength(8);
    const deb = files.find((file) => file.name.endsWith("_amd64.deb"));
    const listing = execFileSync("dpkg-deb", ["--contents", deb.path], { encoding: "utf8" });
    expect(listing).toMatch(/^drwxr-xr-x .* \.\/usr\/lib\/$/mu);
    expect(listing).toMatch(/^-rwxr-xr-x .* \.\/usr\/lib\/omnesis\/bin\/omnesis$/mu);
    expect(listing).toMatch(/^-rw-r--r-- .* \.\/usr\/lib\/omnesis\/omnesis-distribution.json$/mu);
    const launcher = files.find((file) => file.name.endsWith(".tgz"));
    const sums = readFileSync(output, "utf8").trim().split("\n");
    const arm = files.find((file) => file.name.endsWith("_arm64.deb"));
    expect(sums).toEqual([
      "amd64_sha256=" + deb.sha256,
      "arm64_sha256=" + arm.sha256,
      "launcher_sha256=" + launcher.sha256,
    ]);
    const download = workflow.jobs.apt.steps.find((step) => step.env?.AMD64_SHA256);
    const bin = join(root, "mock");
    mkdirSync(bin);
    writeFileSync(join(bin, "gh"), '#!/bin/sh\ncp "$FIXTURES/$7" .\n', { mode: 0o755 });
    const check = (digest) => {
      const temp = mkdtempSync(join(root, "download-"));
      return spawnSync("bash", ["-eu", "-c", download.run], {
        env: {
          ...env,
          PATH: bin + ":" + env.PATH,
          RUNNER_TEMP: temp,
          FIXTURES: assets,
          GITHUB_REPOSITORY: "example/repo",
          RELEASE_TAG: "v" + version,
          AMD64_SHA256: deb.sha256,
          ARM64_SHA256: digest,
        },
        encoding: "utf8",
      });
    };
    const valid = check(arm.sha256);
    expect(valid.status, valid.stderr).toBe(0);
    expect(check("0".repeat(64)).status).not.toBe(0);
    expect(check("").status).not.toBe(0);
    expect(
      execFileSync(
        "tar",
        ["-tzf", files.find((file) => file.name.endsWith("homebrew.tar.gz")).path],
        { encoding: "utf8" },
      ),
    ).not.toContain("Casks/");
    appendFileSync(launcher.path, "tampered");
    expect(() => releaseAssets(dir, { version, sha })).toThrow(/differ/);
  },
);

test("APT promotion requires the verified release and limits credentials to the matching step", () => {
  const job = workflow.jobs.apt;
  expect(job.environment).toBe("apt-release");
  expect(job.permissions).toEqual({ contents: "read" });
  expect(job.concurrency).toMatchObject({ group: "apt-stable", "cancel-in-progress": false });
  for (const condition of [
    "vars.OMNESIS_APT_PUBLISH == '1'",
    "github.ref_type == 'tag'",
    "needs.verify.outputs.distribution == 'true'",
    "needs.github-release.result == 'success'",
    "needs.verify.outputs.preview == 'false'",
    "needs.packages.result == 'success'",
  ])
    expect(job.if).toContain(condition);
  expect(job.steps[0].with).toMatchObject({
    ref: "${{ needs.verify.outputs.sha }}",
    "persist-credentials": false,
  });
  const sensitive = job.steps.filter((step) => JSON.stringify(step).includes("secrets."));
  expect(sensitive).toHaveLength(2);
  const [sign, promote] = sensitive;
  expect(sign.run).toContain("sign-apt.mjs");
  expect(promote.run).toContain("promote-apt.mjs");
  expect(JSON.stringify(sign)).not.toContain("R2_");
  expect(JSON.stringify(promote)).not.toContain("APT_SIGNING");
  for (const step of sensitive) {
    expect(step.if).toContain("latest");
    expect(job.steps[job.steps.indexOf(step) - 1].run).toContain("ls-remote");
  }
  for (const step of job.steps) {
    if (step.uses) expect(step.uses).toMatch(/^actions\/[\w-]+@[a-f0-9]{40}$/u);
    expect(step.run ?? "").not.toMatch(/npm ci|npm install/u);
  }
});
