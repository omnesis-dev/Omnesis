// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { tmpdir, userInfo } from "node:os";
import { dirname, join } from "node:path";
import { helperProgram } from "../tailnet-helper/outputs.mjs";
import { afterEach, expect, test, vi } from "vitest";
import {
  assertDesktopReleaseContext,
  assertReleaseHasTailscaleHelper,
  cleanupDesktopSigning,
  buildDesktopRelease,
  desktopSigningInputs,
  releaseToolEnvironment,
  signDesktopRelease,
} from "./release-build.mjs";
import { NODE_RUNTIME } from "./node-runtime.mjs";
import { readDesktopReleasePolicy } from "../release/desktop-artifacts.mjs";
const roots = [],
  sha = "a".repeat(40),
  identity = "B".repeat(40);
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});
async function scratch() {
  const root = await realpath(await mkdtemp(join(tmpdir(), "desktop-sign-test-")));
  roots.push(root);
  return root;
}
async function signingBuild() {
  const build = await scratch();
  const shell = join(build, "shell/Build/Products/Release");
  await mkdir(shell, { recursive: true });
  await writeFile(join(shell, "OmnesisRuntimeExec"), "unsigned");
  return build;
}
function environment() {
  return {
    GITHUB_REPOSITORY: "omnesis-dev/Omnesis",
    GITHUB_EVENT_NAME: "push",
    GITHUB_REF: "refs/tags/v1.2.3",
    GITHUB_WORKFLOW_REF: "omnesis-dev/Omnesis/.github/workflows/release.yml@refs/tags/v1.2.3",
    RELEASE_TAG: "v1.2.3",
    RELEASE_SHA: sha,
    OMNESIS_DESKTOP_SIGNING_P12_BASE64: Buffer.from("invented-certificate").toString("base64"),
    OMNESIS_DESKTOP_SIGNING_P12_PASSWORD: "invented-private-password",
    OMNESIS_DESKTOP_SIGNING_IDENTITY: identity,
    OMNESIS_DESKTOP_TEAM_ID: "A1B2C3D4E5",
    OMNESIS_DESKTOP_NOTARY_PRIVATE_KEY: [
      "-----BEGIN" + " PRIVATE KEY-----",
      "YWJj",
      "-----END" + " PRIVATE KEY-----",
      "",
    ].join("\n"),
    OMNESIS_DESKTOP_NOTARY_KEY_ID: "F1G2H3J4K5",
    OMNESIS_DESKTOP_NOTARY_ISSUER_ID: "12345678-1234-1234-1234-123456789abc",
    PATH: "/usr/bin:/bin",
    GH_TOKEN: "invented-github-secret",
  };
}
function security(commands) {
  return (command, args, options) => {
    commands.push({ command, args, options });
    return args[0] === "find-identity"
      ? `1) ${identity} "Developer ID Application: example.com (A1B2C3D4E5)"`
      : "";
  };
}
test("only canonical tag pushes and main dispatch can enter credentialed desktop release", () => {
  const env = environment();
  expect(() => assertDesktopReleaseContext(env)).not.toThrow();
  expect(() =>
    assertDesktopReleaseContext({
      ...env,
      GITHUB_EVENT_NAME: "workflow_dispatch",
      GITHUB_REF: "refs/heads/main",
      GITHUB_WORKFLOW_REF: "omnesis-dev/Omnesis/.github/workflows/release.yml@refs/heads/main",
    }),
  ).not.toThrow();
  for (const change of [
    { GITHUB_REPOSITORY: "example/fork" },
    { GITHUB_EVENT_NAME: "pull_request" },
    { GITHUB_REF: "refs/heads/feature" },
    { GITHUB_WORKFLOW_REF: "omnesis-dev/Omnesis/.github/workflows/release.yml@refs/heads/feature" },
    { RELEASE_TAG: "v1.2.3-beta" },
  ])
    expect(() => assertDesktopReleaseContext({ ...env, ...change })).toThrow();
});
test("missing or malformed signing input refuses without leaking values or invoking tools", async () => {
  const env = environment(),
    run = vi.fn();
  for (const key of [
    "OMNESIS_DESKTOP_NOTARY_PRIVATE_KEY",
    "OMNESIS_DESKTOP_SIGNING_P12_PASSWORD",
  ]) {
    await expect(
      signDesktopRelease({
        build: "/unused",
        artifacts: "/unused",
        architecture: "arm64",
        version: "1.2.3",
        sha,
        environment: { ...env, [key]: "" },
        platform: "darwin",
        run,
      }),
    ).rejects.toThrow("configuration is incomplete");
  }
  expect(run).not.toHaveBeenCalled();
  expect(() =>
    desktopSigningInputs({ ...env, OMNESIS_DESKTOP_SIGNING_IDENTITY: "invented-secret-invalid" }),
  ).toThrow("configuration is invalid");
  expect(releaseToolEnvironment(env)).toEqual({ PATH: "/usr/bin:/bin" });
});
test("signing uses only its private Keychain and publishes only finalized notarized bytes", async () => {
  const build = await signingBuild(),
    artifacts = join(build, "artifacts"),
    commands = [];
  const packageApp = vi.fn(async (options) => {
    expect(options.notaryProfile).toMatch(/^desktop-/);
    expect(options.keychain).toContain("signing-");
    await writeFile(options.output, "invented-final-notarized-dmg");
    return { output: options.output, notarized: true };
  });
  const result = await signDesktopRelease({
    build,
    artifacts,
    architecture: "arm64",
    version: "1.2.3",
    sha,
    environment: environment(),
    platform: "darwin",
    run: security(commands),
    packageApp,
  });
  expect(result.name).toBe("Omnesis-1.2.3-macos-arm64.dmg");
  expect((await readdir(artifacts)).sort()).toEqual([result.name, "manifest.json"].sort());
  expect(await readFile(join(artifacts, result.name), "utf8")).toBe("invented-final-notarized-dmg");
  expect((await readdir(build)).filter((name) => name.startsWith("signing-"))).toEqual([]);
  expect(commands.at(-1).args[0]).toBe("delete-keychain");
  expect(
    commands.some(
      (c) =>
        c.args.includes("-A") ||
        c.args.includes("list-keychains") ||
        c.args.includes("default-keychain"),
    ),
  ).toBe(false);
  for (const command of commands) {
    expect(command.options.env.GH_TOKEN).toBeUndefined();
    expect(command.options.env.OMNESIS_DESKTOP_NOTARY_PRIVATE_KEY).toBeUndefined();
  }
});
test.each([
  "success",
  "sign",
  "lookup",
  "verify",
  "missing",
  "packaging",
  "malformed",
  "register",
  "wrong-team",
  "ambiguous",
])("hosted signing confines Keychain lookup and restores the runner after %s", async (scenario) => {
  const build = await signingBuild();
  const artifacts = join(build, "artifacts");
  const original = ["/example/first keychain.keychain-db", "/example/login.keychain-db"];
  let search = [...original];
  let temporary;
  const commands = [];
  const record = security(commands);
  const run = (command, args, options) => {
    const result = record(command, args, options);
    if (command === "/usr/bin/codesign") {
      if (scenario === "lookup" && args.includes("--sign"))
        throw Object.assign(new Error("private fixture"), {
          stderr: "private fixture: no identity found",
        });
      if (scenario === "sign" && args.includes("--sign")) throw new Error("private fixture");
      if (scenario === "verify" && args.includes("--verify")) throw new Error("private fixture");
    }
    if (args[0] === "create-keychain") temporary = args.at(-1);
    if (args[0] === "list-keychains") {
      expect(args.slice(1, 3)).toEqual(["-d", "user"]);
      if (args[3] === "-s") {
        search = args.slice(4);
        if (scenario === "register" && search.includes(temporary))
          throw new Error("private fixture");
      } else if (scenario === "malformed") return '  "unterminated';
      return search.map((path) => '    "' + path + '"').join("\n");
    }
    if (args[0] === "find-identity" && !args.includes(temporary)) {
      if (scenario === "missing" || search[0] !== temporary) return "0 valid identities found";
      if (scenario === "wrong-team") return result.replace("A1B2C3D4E5", "Z9Y8X7W6V5");
      if (scenario === "ambiguous") return [result, result].join("\n");
    }
    return result;
  };
  const packageApp = vi.fn(async (options) => {
    expect(search).toEqual([options.keychain, ...original]);
    expect(options.identity).toBe(identity);
    const probe = join(dirname(temporary), "signing-probe");
    expect(commands.slice(-3).map((c) => c.args)).toEqual([
      ["find-identity", "-v", "-p", "codesigning"],
      [
        "--keychain",
        temporary,
        "--force",
        "--options",
        "runtime",
        "--timestamp",
        "--sign",
        identity,
        probe,
      ],
      ["--verify", "--strict", probe],
    ]);
    await expect(readFile(probe)).rejects.toMatchObject({ code: "ENOENT" });
    if (scenario === "packaging") throw new Error("Desktop packaging failed");
    await writeFile(options.output, "fixture");
    return { output: options.output, notarized: true };
  });
  const signing = signDesktopRelease({
    build,
    artifacts,
    architecture: "arm64",
    version: "1.2.3",
    sha,
    platform: "darwin",
    environment: { ...environment(), RUNNER_ENVIRONMENT: "github-hosted" },
    run,
    packageApp,
  });
  if (scenario === "success") await signing;
  else if (scenario === "lookup")
    await expect(signing).rejects.toThrow(/^Desktop signing probe could not resolve the identity$/);
  else if (scenario === "sign")
    await expect(signing).rejects.toThrow(
      /^Desktop signing probe failed to sign the disposable executable$/,
    );
  else if (scenario === "verify")
    await expect(signing).rejects.toThrow(/^Desktop signing probe failed signature verification$/);
  else await expect(signing).rejects.toThrow(/Desktop/);
  expect(
    await readFile(join(build, "shell/Build/Products/Release/OmnesisRuntimeExec"), "utf8"),
  ).toBe("unsigned");
  expect(search).toEqual(original);
  expect(commands.some((c) => c.args.includes("default-keychain"))).toBe(false);
  if (scenario === "malformed") expect(temporary).toBeUndefined();
  else expect(commands.at(-1).args[0]).toBe("delete-keychain");
  if (scenario === "success" || scenario === "packaging") expect(packageApp).toHaveBeenCalledOnce();
  else expect(packageApp).not.toHaveBeenCalled();
  if (scenario !== "success") expect(await readdir(build)).toEqual(["shell"]);
});
test.each(["tool-failure", "not-notarized", "wrong-identity"])(
  "failed signing cannot emit a release manifest and cleans up its private credentials: %s",
  async (failure) => {
    const build = await signingBuild(),
      artifacts = join(build, "artifacts"),
      commands = [];
    const record = security(commands);
    const run = (command, args, options) => {
      const result = record(command, args, options);
      if (failure === "tool-failure" && args[0] === "import")
        throw new Error("secret-p12-password");
      if (failure === "wrong-identity" && args[0] === "find-identity")
        return "no accepted identity";
      return result;
    };
    const packageApp = vi.fn(async () => ({ notarized: false }));
    await expect(
      signDesktopRelease({
        build,
        artifacts,
        architecture: "x64",
        version: "1.2.3",
        sha,
        environment: environment(),
        platform: "darwin",
        run,
        packageApp,
      }),
    ).rejects.toThrow(/Desktop/);
    expect(await readdir(build)).toEqual(["shell"]);
    expect(commands.at(-1).args[0]).toBe("delete-keychain");
    if (failure !== "not-notarized") expect(packageApp).not.toHaveBeenCalled();
  },
);
test("native build preserves the exact Release shell → runtime qualifier → app qualifier ordering", async () => {
  const source = await scratch(),
    output = join(source, "output"),
    events = [];
  await mkdir(join(source, "packages/core"), { recursive: true });
  await writeFile(join(source, "packages/core/package.json"), '{"version":"1.2.3"}');
  const run = (command, args, options) => {
    events.push([command, args, options]);
    if (command === "git") return sha;
    if (args[0] === "-version") return "Xcode 26.3\nBuild version invented";
    return "";
  };
  const prepare = vi.fn(async (options) => {
    events.push(["prepare", options]);
  });
  const assemble = vi.fn(async (options) => {
    events.push(["assemble", options]);
    const runtime = join(options.output, "Contents/Resources/runtime");
    await mkdir(join(runtime, dirname(helperProgram(false))), { recursive: true });
    await writeFile(join(runtime, helperProgram(false)), "helper");
    await writeFile(join(runtime, "desktop-runtime.json"), '{"tailscaleHelper":"present"}');
  });
  await buildDesktopRelease({
    output,
    source,
    architecture: "arm64",
    version: "1.2.3",
    sha,
    platform: "darwin",
    hostArchitecture: "arm64",
    nodeVersion: NODE_RUNTIME.version,
    run,
    prepare,
    assemble,
  });
  const generation = events.find(([command]) => command === "xcodegen");
  expect(generation[2].env).toEqual({ ...releaseToolEnvironment(), USER: userInfo().username });
  const release = events.findIndex(
      (e) => e[0] === "/usr/bin/xcodebuild" && e[1].includes("Release"),
    ),
    preparation = events.findIndex((e) => e[0] === "prepare"),
    assembly = events.findIndex((e) => e[0] === "assemble");
  expect(release).toBeLessThan(preparation);
  expect(preparation).toBeLessThan(assembly);
  expect(
    events.filter((e) => Array.isArray(e[1]) && e[1][0]?.endsWith("smoke-runtime.mjs")),
  ).toHaveLength(2);
  expect(prepare.mock.calls[0][0].runtimeExec).toContain(join("Release", "OmnesisRuntimeExec"));
  await expect(
    buildDesktopRelease({
      output: join(source, "wrong"),
      source,
      architecture: "x64",
      version: "1.2.3",
      sha,
      platform: "darwin",
      hostArchitecture: "arm64",
      nodeVersion: NODE_RUNTIME.version,
      run,
      prepare,
      assemble,
    }),
  ).rejects.toThrow(/native architecture/);
});

test("release workflow executes strict enablement and gates headless publication behind both native jobs", async () => {
  const workflow = parse(
    readFileSync(new URL("../../.github/workflows/release.yml", import.meta.url), "utf8"),
  );
  const arming = workflow.jobs.verify.steps.find((step) => step.id === "arming");
  const root = await scratch(),
    output = join(root, "outputs");
  const base = {
    ...environment(),
    PATH: process.env.PATH,
    GITHUB_OUTPUT: output,
    ARMED: "false",
    IMAGE_PUBLISH: "0",
  };
  for (const [flag, expected] of [
    ["0", "false"],
    ["1", "true"],
  ]) {
    await writeFile(output, "");
    execFileSync("bash", ["-eu", "-c", arming.run], {
      cwd: fileURLToPath(new URL("../..", import.meta.url)),
      env: { ...base, OMNESIS_DESKTOP_RELEASE: flag },
      stdio: "pipe",
    });
    expect(await readFile(output, "utf8")).toContain(`desktop=${expected}`);
  }
  for (const change of [
    { OMNESIS_DESKTOP_RELEASE: "true" },
    { OMNESIS_DESKTOP_LINUX_RELEASE: "qa" },
    { OMNESIS_DESKTOP_LINUX_RELEASE: "1", GITHUB_REPOSITORY: "example/fork" },
    { OMNESIS_DESKTOP_RELEASE: "1", GITHUB_REPOSITORY: "example/fork" },
  ])
    expect(() =>
      execFileSync("bash", ["-eu", "-c", arming.run], {
        cwd: fileURLToPath(new URL("../..", import.meta.url)),
        env: { ...base, ...change },
        stdio: "pipe",
      }),
    ).toThrow();
  for (const [flag, expected] of [
    ["", "false"],
    ["0", "false"],
    ["1", "true"],
  ]) {
    await writeFile(output, "");
    execFileSync("bash", ["-eu", "-c", arming.run], {
      cwd: fileURLToPath(new URL("../..", import.meta.url)),
      env: { ...base, OMNESIS_DESKTOP_LINUX_RELEASE: flag },
      stdio: "pipe",
    });
    const lines = (await readFile(output, "utf8")).split("\n");
    expect(lines).toContain(`linux=${expected}`);
    expect(lines).toContain("desktop=false");
  }
  const { jobs } = workflow;
  expect(jobs["desktop-linux"]).toMatchObject({
    if: "${{ needs.verify.outputs.linux_desktop_armed == 'true' }}",
    uses: "./.github/workflows/linux-desktop.yml",
    with: { target_sha: "${{ needs.verify.outputs.sha }}", keep_packages: true },
  });
  for (const job of ["packages", "github-release"]) {
    expect(jobs[job].needs).toContain("desktop-linux");
    expect(jobs[job].if).toContain("needs.desktop-linux.result == 'success'");
  }
  for (const architecture of ["arm64", "x64"])
    expect(jobs["github-release"].steps).toContainEqual(
      expect.objectContaining({
        if: "needs.verify.outputs.linux_desktop_armed == 'true'",
        with: {
          name: `desktop-release-linux-${architecture}`,
          path: `release/desktop/linux-${architecture}`,
        },
      }),
    );
  expect(workflow.jobs.packages.needs).toContain("desktop");
  expect(workflow.jobs.images.needs).toContain("packages");
  expect(workflow.jobs["github-release"].needs).toContain("desktop");
  expect(workflow.jobs.desktop.strategy.matrix.include).toEqual([
    { arch: "arm64", os: "macos-26" },
    { arch: "x64", os: "macos-26-intel" },
  ]);
  expect(workflow.jobs.desktop.environment).toBe("desktop-release");
  expect(workflow.jobs.desktop["timeout-minutes"]).toBe(180);
  const buildStep = workflow.jobs.desktop.steps.find((step) => step.id === "build");
  expect(
    Object.keys(buildStep.env).some((key) => key.includes("SIGNING") || key.includes("NOTARY")),
  ).toBe(false);
  expect(
    workflow.jobs.desktop.steps.some(
      (step) => step.if?.includes("always()") && step.run?.includes("--mode cleanup"),
    ),
  ).toBe(true);
  const headless = workflow.jobs["github-release"].steps.find(
    (step) => step.name === "Create the GitHub Release",
  );
  expect(headless.run).not.toContain("desktop-release.json");
  expect(headless.if).toContain("!= 'true'");
  for (const job of Object.values(workflow.jobs))
    for (const step of job.steps ?? [])
      if (step.uses && !step.uses.startsWith("./")) expect(step.uses).toMatch(/@[a-f0-9]{40}$/u);
});

test("cancellation cleanup retires only its owned signing directory and leaves other build outputs", async () => {
  const build = await scratch(),
    privateRoot = join(build, "signing-invented"),
    other = join(build, "other-output"),
    calls = [];
  await mkdir(privateRoot, { mode: 0o700 });
  await writeFile(join(privateRoot, "signing.keychain-db"), "invented keychain");
  await mkdir(other);
  if (process.platform === "win32") {
    await expect(
      cleanupDesktopSigning(build, () => {
        throw new Error("must not invoke tools");
      }),
    ).rejects.toThrow("not supported on Windows");
    expect(await readdir(build)).toContain("signing-invented");
    return;
  }
  await cleanupDesktopSigning(build, (command, args) => {
    calls.push([command, args]);
  });
  expect(calls).toEqual([
    ["/usr/bin/security", ["delete-keychain", join(privateRoot, "signing.keychain-db")]],
  ]);
  expect(await readdir(build)).toEqual(["other-output"]);
});

test("main workflow can dispatch an older headless tag without any new desktop scripts", async () => {
  const workflow = parse(
    readFileSync(new URL("../../.github/workflows/release.yml", import.meta.url), "utf8"),
  );
  const arming = workflow.jobs.verify.steps.find((step) => step.id === "arming");
  const policy = workflow.jobs.packages.steps.find(
    (step) => step.name === "Record this run's desktop release policy",
  );
  for (const value of [undefined, "", "0"]) {
    const root = await scratch(),
      output = join(root, "outputs");
    await mkdir(join(root, "release"));
    await writeFile(output, "");
    const env = {
      PATH: process.env.PATH,
      GITHUB_OUTPUT: output,
      ARMED: "false",
      IMAGE_PUBLISH: "0",
      RELEASE_TAG: "v1.2.3",
      RELEASE_SHA: sha,
      ...(value === undefined ? {} : { OMNESIS_DESKTOP_RELEASE: value }),
    };
    execFileSync("bash", ["-eu", "-c", arming.run], { cwd: root, env, stdio: "pipe" });
    expect(await readFile(output, "utf8")).toContain("desktop=false");
    execFileSync("bash", ["-eu", "-c", policy.run], {
      cwd: root,
      env: { ...env, OMNESIS_DESKTOP_RELEASE: "0" },
      stdio: "pipe",
    });
    expect(readDesktopReleasePolicy(root + "/release")).toEqual({
      format: 1,
      enabled: false,
      linux: false,
      version: "1.2.3",
      sha,
    });
    let refused;
    try {
      execFileSync("bash", ["-eu", "-c", arming.run], {
        cwd: root,
        env: {
          ...environment(),
          PATH: process.env.PATH,
          GITHUB_OUTPUT: output,
          OMNESIS_DESKTOP_RELEASE: "1",
        },
        stdio: "pipe",
      });
    } catch (error) {
      refused = error;
    }
    expect(String(refused?.stderr)).toContain("ERR_MODULE_NOT_FOUND");
  }
});

test("a release app without the Tailscale helper is refused", async () => {
  const runtime = await scratch();
  await writeFile(join(runtime, "desktop-runtime.json"), '{"tailscaleHelper":"absent"}');
  await expect(assertReleaseHasTailscaleHelper(runtime)).rejects.toThrow(
    /missing the Tailscale helper/,
  );
  await writeFile(join(runtime, "desktop-runtime.json"), '{"tailscaleHelper":"present"}');
  await expect(assertReleaseHasTailscaleHelper(runtime)).rejects.toThrow(
    /missing the Tailscale helper/,
  );
  await mkdir(join(runtime, dirname(helperProgram(false))), { recursive: true });
  await writeFile(join(runtime, helperProgram(false)), "helper");
  await expect(assertReleaseHasTailscaleHelper(runtime)).resolves.toBeUndefined();
});

test("desktop preview dispatch binds main, keeps both validation gates and cannot publish the product", async () => {
  const workflow = parse(
    readFileSync(new URL("../../.github/workflows/release.yml", import.meta.url), "utf8"),
  );
  const jobs = workflow.jobs;
  const cwd = await scratch();
  const git = (...args) =>
    execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe" }).trim();
  git("init", "-q");
  await mkdir(join(cwd, "packages/core"), { recursive: true });
  await mkdir(join(cwd, "scripts/release"), { recursive: true });
  await writeFile(
    join(cwd, "scripts/release/check-product-version.mjs"),
    "if(process.argv[2] !== 'v1.2.3') process.exit(1);",
  );
  await writeFile(join(cwd, "packages/core/package.json"), JSON.stringify({ version: "1.2.3" }));
  git("add", ".");
  const commit = () =>
    git(
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=test@example.org",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "--allow-empty",
      "-qm",
      "Revision",
    );
  commit();
  const ancestor = git("rev-parse", "HEAD");
  commit();
  const revision = git("rev-parse", "HEAD");
  const output = join(await scratch(), "outputs");
  const run = (id, override = {}) =>
    execFileSync("bash", ["-eu", "-c", jobs.verify.steps.find((step) => step.id === id).run], {
      cwd,
      stdio: "pipe",
      env: {
        PATH: process.env.PATH,
        GITHUB_SHA: revision,
        GITHUB_REF: "refs/heads/main",
        GITHUB_EVENT_NAME: "workflow_dispatch",
        GITHUB_OUTPUT: output,
        RELEASE_TAG: "desktop-preview",
        ARMED: "true",
        ...override,
      },
    });
  for (const change of [
    { GITHUB_REF: "refs/heads/other" },
    { GITHUB_EVENT_NAME: "push" },
    { GITHUB_SHA: "invalid" },
    { PREVIEW_SHA: "refs/heads/feature" },
    { PREVIEW_SHA: "0".repeat(40) },
  ])
    expect(() => run("version", change)).toThrow();
  run("version");
  expect(await readFile(output, "utf8")).toContain("sha=" + revision);
  await writeFile(output, "");
  run("version", { PREVIEW_SHA: ancestor });
  expect(git("rev-parse", "HEAD")).toBe(ancestor);
  run("arming", { DISTRIBUTION_RELEASE: "1", IMAGE_PUBLISH: "1" });
  const fields = Object.fromEntries(
    (await readFile(output, "utf8"))
      .trim()
      .split("\n")
      .map((line) => line.split("=")),
  );
  expect(fields).toMatchObject({
    sha: ancestor,
    preview: "true",
    distribution: "false",
    desktop: "true",
    images: "false",
    version: JSON.parse(readFileSync(join(cwd, "packages/core/package.json"), "utf8")).version,
  });
  for (const gate of ["ci-verdict.mjs", "upgrade-compat-gate.mjs"]) {
    const step = jobs.verify.steps.find((s) => s.run?.includes(gate));
    expect(step.env.TARGET_SHA).toBe("${{ steps.version.outputs.sha }}");
    expect(step.if).toBeUndefined();
  }
  expect(jobs.desktop.env.RELEASE_TAG).toBe("v${{ needs.verify.outputs.version }}");
  expect(jobs.runtimes.if).toContain("needs.verify.outputs.distribution == 'true'");
  expect(jobs.launcher.if).toContain("needs.packages.result == 'success'");
  expect(jobs.packages.if).toContain("needs.verify.outputs.preview == 'false'");
  expect(jobs["github-release"].if).toContain("needs.packages.result == 'success'");
});

test("only a qualified public tag can publish both installers and the cask", async () => {
  const { jobs } = parse(
    readFileSync(new URL("../../.github/workflows/release.yml", import.meta.url), "utf8"),
  );
  const arming = jobs.verify.steps.find((step) => step.id === "arming");
  const root = await scratch();
  const output = join(root, "outputs");
  const run = (tag, mode, distribution = "1") =>
    execFileSync("bash", ["-eu", "-c", arming.run], {
      cwd: fileURLToPath(new URL("../..", import.meta.url)),
      env: {
        ...environment(),
        PATH: process.env.PATH,
        GITHUB_OUTPUT: output,
        ARMED: "false",
        IMAGE_PUBLISH: "0",
        GITHUB_REF: "refs/tags/" + tag,
        GITHUB_WORKFLOW_REF: "omnesis-dev/Omnesis/.github/workflows/release.yml@refs/tags/" + tag,
        RELEASE_TAG: tag,
        OMNESIS_DESKTOP_RELEASE: mode,
        DISTRIBUTION_RELEASE: distribution,
      },
      stdio: "pipe",
    });
  for (const [tag, mode, publish] of [
    ["v0.10.0", "qa", false],
    ["v0.10.1", "qa", false],
    ["v0.10.2", "qa", false],
    ["v0.10.2", "preview", true],
    ["v0.10.10", "preview", true],
    ["desktop-preview", "preview", false],
    ["v1.2.3", "1", true],
    ["desktop-preview", "1", false],
  ]) {
    await writeFile(output, "");
    run(tag, mode);
    const lines = (await readFile(output, "utf8")).trim().split("\n");
    expect(lines).toContain("desktop=true");
    expect(lines).toContain("publish_desktop=" + publish);
  }
  for (const tag of ["v0.9.9", "v0.10.0", "v0.10.1", "v0.10.2-beta"])
    expect(() => run(tag, "preview")).toThrow();
  expect(() => run("v0.10.2", "preview", "0")).toThrow();
  expect(() => run("v0.10.2", "unexpected")).toThrow();
  expect(() => run("v0.10.2", "1")).toThrow();
  expect(() => run("v0.10.0", "1")).toThrow();
  expect(jobs.verify.outputs.desktop_armed).toContain("steps.arming.outputs.publish_desktop");
  expect(jobs.verify.outputs.desktop_build).toContain("steps.arming.outputs.desktop");
  expect(jobs.desktop.if).toContain("desktop_build == 'true'");
  expect(jobs.packages.if).toContain(
    "desktop_build == 'false' && needs.desktop.result == 'skipped'",
  );
  const uploads = jobs.desktop.steps.filter((step) =>
    step.uses?.startsWith("actions/upload-artifact"),
  );
  expect(uploads).toHaveLength(2);
  const [qa, release] = uploads;
  expect(qa.if).toBe(
    "steps.qa.outputs.encrypted == 'true' && needs.verify.outputs.desktop_armed == 'false'",
  );
  expect(qa.with.path).toBe("${{ runner.temp }}/desktop-qa/*.dmg.gpg");
  expect(release.if).toBe("needs.verify.outputs.desktop_armed == 'true'");
  expect(release.with.path).toBe("${{ runner.temp }}/desktop-artifacts/*");
});

test.skipIf(process.platform !== "linux" || !existsSync("/usr/bin/gpg"))(
  "QA upload round trips with a disposable recipient and fails closed without it",
  async () => {
    const { jobs } = parse(
      readFileSync(new URL("../../.github/workflows/release.yml", import.meta.url), "utf8"),
    );
    const step = jobs.desktop.steps.find((s) => s.id === "qa");
    const root = await scratch();
    const input = join(root, "desktop-artifacts");
    await mkdir(input);
    const file = "Omnesis-0.10.0-macos-arm64.dmg";
    await writeFile(join(input, file), "synthetic installer");
    const output = join(root, "output");
    const preflight = jobs.desktop.steps.find((s) => s.id === "recipient");
    expect(preflight.env.QA_KEY).toBe("${{ secrets.OMNESIS_DESKTOP_QA_PUBLIC_KEY }}");
    expect(step.env.QA_KEY).toBe(preflight.env.QA_KEY);
    const run = (key, preview = "false", script = step.run) =>
      execFileSync("bash", ["-eu", "-c", script], {
        env: {
          PATH: process.env.PATH,
          QA_KEY: key,
          RUNNER_TEMP: root,
          DESKTOP_ARCH: "arm64",
          PREVIEW: preview,
          RELEASE_TAG: "v0.10.0",
          GITHUB_OUTPUT: output,
        },
        stdio: "pipe",
      });
    expect(() => run("invalid", "false", preflight.run)).toThrow();
    expect(() => run("", "false", preflight.run)).toThrow();
    run("", "true", preflight.run);
    run("", "true");
    expect(() => run("")).toThrow();
    expect(existsSync(output)).toBe(false);
    const home = join(root, "recipient");
    await mkdir(home, { mode: 0o700 });
    const gpg = (...args) =>
      execFileSync("gpg", ["--batch", "--homedir", home, ...args], {
        stdio: "pipe",
        encoding: "utf8",
      });
    try {
      gpg("--passphrase", "", "--quick-gen-key", "QA <qa@example.org>", "rsa2048", "encr", "1d");
      run(gpg("--armor", "--export"), "false", preflight.run);
      run(gpg("--armor", "--export"));
      expect(await readFile(output, "utf8")).toBe("encrypted=true\n");
      const encrypted = join(root, "desktop-qa", file + ".gpg");
      expect(await readdir(join(root, "desktop-qa"))).toEqual([file + ".gpg"]);
      expect(gpg("--decrypt", encrypted)).toBe("synthetic installer");
    } finally {
      execFileSync("gpgconf", ["--homedir", home, "--kill", "gpg-agent"]);
    }
  },
);
