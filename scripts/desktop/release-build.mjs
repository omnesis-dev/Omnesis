#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import {
  copyFile,
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { userInfo } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { prepareRuntime } from "./prepare-runtime.mjs";
import { assembleApp } from "./assemble-app.mjs";
import { distribute } from "./distribute.mjs";
import { NODE_RUNTIME } from "./node-runtime.mjs";
import { desktopArtifactName, writeDesktopArtifact } from "../release/desktop-artifacts.mjs";
import { parseArguments } from "./arguments.mjs";
import { helperProgram } from "../tailnet-helper/outputs.mjs";

const repository = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const signingKeys = [
  "OMNESIS_DESKTOP_SIGNING_P12_BASE64",
  "OMNESIS_DESKTOP_SIGNING_P12_PASSWORD",
  "OMNESIS_DESKTOP_SIGNING_IDENTITY",
  "OMNESIS_DESKTOP_TEAM_ID",
  "OMNESIS_DESKTOP_NOTARY_PRIVATE_KEY",
  "OMNESIS_DESKTOP_NOTARY_KEY_ID",
  "OMNESIS_DESKTOP_NOTARY_ISSUER_ID",
];
/** Children get build tools, never the signing step's inherited secrets or GitHub credential. */
export function releaseToolEnvironment(environment = process.env) {
  return Object.fromEntries(
    ["HOME", "PATH", "TMPDIR", "LANG", "DEVELOPER_DIR"]
      .filter((key) => environment[key] !== undefined)
      .map((key) => [key, environment[key]]),
  );
}
export function assertDesktopReleaseContext(environment) {
  if (environment.GITHUB_REPOSITORY !== "omnesis-dev/Omnesis")
    throw new Error("Desktop signing requires the canonical repository");
  const tag = environment.RELEASE_TAG;
  if (!/^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/u.test(tag ?? ""))
    throw new Error("Desktop signing requires a stable product tag");
  const ref =
    environment.GITHUB_EVENT_NAME === "push"
      ? `refs/tags/${tag}`
      : environment.GITHUB_EVENT_NAME === "workflow_dispatch"
        ? "refs/heads/main"
        : null;
  if (
    !ref ||
    environment.GITHUB_REF !== ref ||
    environment.GITHUB_WORKFLOW_REF !== `omnesis-dev/Omnesis/.github/workflows/release.yml@${ref}`
  )
    throw new Error("Desktop signing requires a tag push or the main release workflow");
}
export function desktopSigningInputs(environment) {
  for (const key of signingKeys)
    if (
      typeof environment[key] !== "string" ||
      !environment[key].length ||
      environment[key].length > 2 * 1024 * 1024
    )
      throw new Error("Desktop signing configuration is incomplete");
  const input = Object.fromEntries(
    signingKeys.map((key) => [key.replace("OMNESIS_DESKTOP_", ""), environment[key]]),
  );
  const pem = input.NOTARY_PRIVATE_KEY.trim().split(/\r?\n/u),
    keyType = "PRIVATE KEY";
  const validPem =
    pem[0] === ["-----BEGIN", `${keyType}-----`].join(" ") &&
    pem.at(-1) === ["-----END", `${keyType}-----`].join(" ") &&
    /^[A-Za-z0-9+/=]+$/u.test(pem.slice(1, -1).join(""));
  if (
    !/^[a-fA-F0-9]{40}$/u.test(input.SIGNING_IDENTITY) ||
    !/^[A-Z0-9]{10}$/u.test(input.TEAM_ID) ||
    !/^[A-Z0-9]{10}$/u.test(input.NOTARY_KEY_ID) ||
    !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/iu.test(input.NOTARY_ISSUER_ID) ||
    !validPem ||
    !/^[A-Za-z0-9+/]+={0,2}$/u.test(input.SIGNING_P12_BASE64) ||
    input.SIGNING_P12_PASSWORD.length > 4096
  )
    throw new Error("Desktop signing configuration is invalid");
  return input;
}
/** Build on each native architecture, before the job exposes any signing secrets. */
export async function buildDesktopRelease({
  output,
  architecture,
  version,
  sha,
  source = repository,
  platform = process.platform,
  hostArchitecture = process.arch,
  nodeVersion = process.versions.node,
  run = execFileSync,
  prepare = prepareRuntime,
  assemble = assembleApp,
}) {
  if (
    platform !== "darwin" ||
    hostArchitecture !== architecture ||
    nodeVersion !== NODE_RUNTIME.version
  )
    throw new Error("Desktop release requires its native architecture and pinned Node");
  desktopArtifactName(version, architecture);
  if (!/^[a-f0-9]{40}$/u.test(sha)) throw new Error("Desktop release source revision is invalid");
  const invoke = (command, args, capture = false) =>
    run(command, args, {
      cwd: source,
      // XcodeGen requires USER. Derive it from the runner account without inheriting CI secrets.
      env: { ...releaseToolEnvironment(), USER: userInfo().username },
      encoding: "utf8",
      stdio: capture ? ["ignore", "pipe", "pipe"] : "inherit",
      maxBuffer: 16 * 1024 * 1024,
    });
  if (
    String(invoke("git", ["rev-parse", "HEAD"], true)).trim() !== sha ||
    JSON.parse(await readFile(join(source, "packages/core/package.json"), "utf8")).version !==
      version
  )
    throw new Error("Desktop release source differs from the verified release revision");
  if (
    !/^Xcode (?:2[6-9]|[3-9]\d)\./u.test(String(invoke("/usr/bin/xcodebuild", ["-version"], true)))
  )
    throw new Error("Desktop release requires Xcode 26 or newer");
  output = resolve(output);
  await mkdir(output, { mode: 0o700 });
  const shell = join(output, "shell");
  invoke("xcodegen", [
    "generate",
    "--spec",
    join(source, "desktop/src/Omnesis.Desktop.MacOS/project.yml"),
  ]);
  invoke("/usr/bin/xcodebuild", [
    "-project",
    join(source, "desktop/src/Omnesis.Desktop.MacOS/OmnesisDesktop.xcodeproj"),
    "-scheme",
    "OmnesisDesktop",
    "-configuration",
    "Release",
    "-destination",
    "platform=macOS",
    "-derivedDataPath",
    shell,
    `ARCHS=${architecture === "x64" ? "x86_64" : architecture}`,
    "ONLY_ACTIVE_ARCH=YES",
    "CODE_SIGNING_ALLOWED=NO",
    "CODE_SIGNING_REQUIRED=NO",
    "build",
  ]);
  const runtime = join(output, "runtime");
  await prepare({
    architecture,
    output: runtime,
    cache: join(output, "cache"),
    runtimeExec: join(shell, "Build/Products/Release/OmnesisRuntimeExec"),
  });
  invoke(process.execPath, [
    join(source, "scripts/desktop/smoke-runtime.mjs"),
    "--runtime",
    runtime,
  ]);
  const app = join(output, "Omnesis.app");
  await assemble({
    runtime,
    shellApp: join(shell, "Build/Products/Release/Omnesis.app"),
    output: app,
    architecture,
    version,
  });
  invoke(process.execPath, [
    join(source, "scripts/desktop/smoke-runtime.mjs"),
    "--runtime",
    join(app, "Contents/Resources/runtime"),
  ]);
  await assertReleaseHasTailscaleHelper(join(app, "Contents/Resources/runtime"));
  return app;
}
/** A release app ships the gateway's Tailscale helper; only development and QA builds may lack it. */
export async function assertReleaseHasTailscaleHelper(runtime) {
  const manifest = JSON.parse(await readFile(join(runtime, "desktop-runtime.json"), "utf8"));
  const present = await stat(join(runtime, helperProgram(false))).then(
    (entry) => entry.isFile(),
    () => false,
  );
  if (manifest.tailscaleHelper !== "present" || !present)
    throw new Error("Desktop release app is missing the Tailscale helper");
}
// security prints one quoted path per line. Reject unfamiliar formats before
// changing the search list. Never pass these paths through a shell.
function runnerKeychains(output) {
  const paths = String(output)
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  if (!paths.length || paths.some((line) => !/^"\/[^"\\\r\n]+"$/u.test(line)))
    throw new Error("Desktop signing could not read the runner Keychain search list");
  return paths.map((line) => line.slice(1, -1));
}

function verifyIdentity(output, input, message) {
  const matches = String(output)
    .split("\n")
    .filter((line) => {
      const match =
        /^\s*\d+\)\s+([a-f0-9]{40})\s+"Developer ID Application: .+ \(([A-Z0-9]{10})\)"\s*$/iu.exec(
          line,
        );
      return (
        match &&
        match[1].toUpperCase() === input.SIGNING_IDENTITY.toUpperCase() &&
        match[2] === input.TEAM_ID
      );
    });
  if (matches.length !== 1) throw new Error(message);
}

// Child process errors can contain credentials, including in their cause.
function sanitizedSigningError(command, args, stderr) {
  if (command === "/usr/bin/codesign" && args.includes("--sign")) {
    // Classify only known tool diagnostics. Never forward stderr or arguments.
    const diagnostic = String(stderr ?? "");
    if (/no identity found/i.test(diagnostic))
      return new Error("Desktop signing probe could not resolve the identity");
    if (/user interaction is not allowed/i.test(diagnostic))
      return new Error("Desktop signing probe requires interactive Keychain access");
    if (/timestamp service/i.test(diagnostic))
      return new Error("Desktop signing probe could not obtain a timestamp");
    return new Error("Desktop signing probe failed to sign the disposable executable");
  }
  const step = [command.split("/").at(-1), ...args.slice(0, command.endsWith("xcrun") ? 2 : 1)];
  return new Error(`Desktop signing step "${step.join(" ")}" failed`);
}

/** Only the disposable hosted runner temporarily adds the attempt Keychain to its search list. */
export async function signDesktopRelease({
  build,
  artifacts,
  architecture,
  version,
  sha,
  environment = process.env,
  platform = process.platform,
  run = execFileSync,
  packageApp = distribute,
}) {
  if (platform !== "darwin") throw new Error("Desktop signing requires macOS");
  assertDesktopReleaseContext(environment);
  const input = desktopSigningInputs(environment);
  const name = desktopArtifactName(version, architecture);
  if (
    environment.RELEASE_TAG !== `v${version}` ||
    environment.RELEASE_SHA !== sha ||
    !/^[a-f0-9]{40}$/u.test(sha)
  )
    throw new Error("Desktop signing release binding changed");
  build = await realpath(build);
  const privateRoot = await mkdtemp(join(build, "signing-"));
  const keychain = join(privateRoot, "signing.keychain-db"),
    p12 = join(privateRoot, "identity.p12"),
    apiKey = join(privateRoot, "notary.p8"),
    password = randomBytes(32).toString("hex"),
    profile = `desktop-${randomUUID()}`;
  let created = false;
  let originalKeychains;
  // Keychain and credential steps run with their output captured, because a signing tool may echo
  // its arguments. Packaging steps ask to inherit output, so codesign, notarytool and stapler show
  // the submission id and Apple's verdict in the job log.
  const invoke = (command, args, options = {}) => {
    try {
      return run(command, args, {
        env: releaseToolEnvironment(environment),
        encoding: "utf8",
        stdio:
          options.stdio === "inherit"
            ? ["ignore", "inherit", "inherit"]
            : ["ignore", "pipe", "pipe"],
        maxBuffer: 16 * 1024 * 1024,
      });
    } catch (error) {
      throw sanitizedSigningError(command, args, error?.stderr);
    }
  };
  const search = ["list-keychains", "-d", "user"];
  const find = ["find-identity", "-v", "-p", "codesigning"];
  try {
    if (environment.RUNNER_ENVIRONMENT === "github-hosted")
      originalKeychains = runnerKeychains(invoke("/usr/bin/security", search));
    await writeFile(p12, Buffer.from(input.SIGNING_P12_BASE64, "base64"), {
      flag: "wx",
      mode: 0o600,
    });
    await writeFile(apiKey, input.NOTARY_PRIVATE_KEY, { flag: "wx", mode: 0o600 });
    invoke("/usr/bin/security", ["create-keychain", "-p", password, keychain]);
    created = true;
    invoke("/usr/bin/security", ["set-keychain-settings", "-lut", "21600", keychain]);
    invoke("/usr/bin/security", ["unlock-keychain", "-p", password, keychain]);
    invoke("/usr/bin/security", [
      "import",
      p12,
      "-P",
      input.SIGNING_P12_PASSWORD,
      "-T",
      "/usr/bin/codesign",
      "-k",
      keychain,
    ]);
    invoke("/usr/bin/security", [
      "set-key-partition-list",
      "-S",
      "apple-tool:,apple:,codesign:",
      "-s",
      "-k",
      password,
      keychain,
    ]);
    verifyIdentity(
      invoke("/usr/bin/security", [...find, keychain]),
      input,
      "Desktop signing identity or team does not match",
    );
    invoke("/usr/bin/xcrun", [
      "notarytool",
      "store-credentials",
      profile,
      "--key",
      apiKey,
      "--key-id",
      input.NOTARY_KEY_ID,
      "--issuer",
      input.NOTARY_ISSUER_ID,
      "--keychain",
      keychain,
    ]);
    // codesign still consults the search list for chain construction with
    // --keychain. Keep the exact selector and the runner's existing trust chain.
    if (originalKeychains) {
      invoke("/usr/bin/security", [...search, "-s", keychain, ...originalKeychains]);
      invoke("/usr/bin/security", ["unlock-keychain", "-p", password, keychain]);
      verifyIdentity(
        invoke("/usr/bin/security", find),
        input,
        "Desktop signing identity is unavailable through the runner Keychain search list",
      );
    }
    // find-identity can succeed even when codesign cannot use the private key.
    // Exercise the same flags as a nested executable without touching the bundle.
    const probe = join(privateRoot, "signing-probe");
    await copyFile(join(build, "shell/Build/Products/Release/OmnesisRuntimeExec"), probe);
    invoke("/usr/bin/codesign", [
      "--keychain",
      keychain,
      "--force",
      "--options",
      "runtime",
      "--timestamp",
      "--sign",
      input.SIGNING_IDENTITY,
      probe,
    ]);
    try {
      invoke("/usr/bin/codesign", ["--verify", "--strict", probe]);
    } catch {
      throw new Error("Desktop signing probe failed signature verification");
    }
    await rm(probe);
    process.stdout.write("Desktop signing probe signed and verified successfully.\n");
    const output = join(privateRoot, name);
    const result = await packageApp({
      app: join(build, "Omnesis.app"),
      architecture,
      identity: input.SIGNING_IDENTITY,
      team: input.TEAM_ID,
      output,
      notaryProfile: profile,
      keychain,
      run: invoke,
      platform,
    });
    if (result.notarized !== true || result.output !== output)
      throw new Error("Desktop release notarization was not completed");
    // Copy only the finalized DMG. Keychain inputs, signing logs and the app never become workflow artifacts.
    await mkdir(artifacts, { mode: 0o700 });
    await cp(output, join(artifacts, name), { errorOnExist: true, force: false });
    return writeDesktopArtifact(artifacts, { architecture, version, sha, notarized: true });
  } finally {
    try {
      if (created) {
        try {
          if (originalKeychains)
            invoke("/usr/bin/security", [...search, "-s", ...originalKeychains]);
        } finally {
          invoke("/usr/bin/security", ["delete-keychain", keychain]);
        }
      }
    } finally {
      await rm(privateRoot, { recursive: true, force: true });
    }
  }
}

/** Last-resort cleanup for cancellation of the credentialed step, confined to this job's build. */
export async function cleanupDesktopSigning(build, run = execFileSync) {
  if (process.platform === "win32")
    throw new Error("Temporary signing Keychain cleanup is not supported on Windows");
  build = await realpath(build);
  for (const name of await readdir(build)) {
    if (!/^signing-[A-Za-z0-9]+$/u.test(name)) continue;
    const path = join(build, name),
      info = await lstat(path);
    if (
      !info.isDirectory() ||
      info.isSymbolicLink() ||
      info.uid !== process.getuid() ||
      (info.mode & 0o077) !== 0 ||
      (await realpath(path)) !== path
    )
      throw new Error("Signing cleanup path is not owned and private");
    try {
      try {
        await lstat(join(path, "signing.keychain-db"));
      } catch (error) {
        if (error.code === "ENOENT") {
          await rm(path, { recursive: true, force: true });
          continue;
        }
        throw error;
      }
      run("/usr/bin/security", ["delete-keychain", join(path, "signing.keychain-db")], {
        env: releaseToolEnvironment(),
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch {
      throw new Error("Temporary signing Keychain cleanup did not complete");
    }
    await rm(path, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  try {
    const options = parseArguments(process.argv.slice(2), {
      values: ["mode", "out", "arch", "build"],
      required: ["mode"],
    });
    const common = {
      version: (process.env.RELEASE_TAG ?? "").replace(/^v/u, ""),
      sha: process.env.RELEASE_SHA,
      architecture: options.get("arch"),
    };
    if (options.get("mode") === "preflight") {
      assertDesktopReleaseContext(process.env);
      desktopSigningInputs(process.env);
    } else if (options.get("mode") === "cleanup" && options.get("build"))
      await cleanupDesktopSigning(options.get("build"));
    else if (options.get("mode") === "build" && options.get("out") && options.get("arch"))
      await buildDesktopRelease({ ...common, output: options.get("out") });
    else if (
      options.get("mode") === "sign" &&
      options.get("out") &&
      options.get("arch") &&
      options.get("build")
    )
      await signDesktopRelease({
        ...common,
        artifacts: options.get("out"),
        build: options.get("build"),
      });
    else throw new Error("Invalid desktop release mode or missing fixed arguments");
  } catch (error) {
    // Every message this script raises is free of credentials; tool failures name only their step.
    process.stderr.write(
      `Desktop release build, signing or cleanup refused: ${error instanceof Error ? error.message : "unknown error"}. No release artifact is qualified.\n`,
    );
    process.exitCode = 1;
  }
}
