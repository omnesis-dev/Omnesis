#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Makes the copy of the Mac application that `macos-journeys.mts` drives, from a shell built with
 * `desktop/src/Omnesis.Desktop.MacOS/Journeys/TestAuthority.xcconfig` and an ordinary runtime. It differs from what
 * people install in two ways: `roles-interface.mts` stands in for the runtime's interface, so that the
 * application meets the journeys' relay and certificate authority, and its signature comes from an
 * authority made here instead of Apple's. It changes whom the computer trusts, so it only runs on a
 * hosted runner, which is thrown away.
 */
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import * as ts from "typescript";
import { isEntryScript } from "../lib/is-entry-script.mjs";
import { parseArguments } from "./arguments.mjs";
import { assembleApp } from "./assemble-app.mjs";
import { nestedCodeBundles, TOOL_IDENTIFIERS } from "./distribute.mjs";
import { inventoryBundle, refreshRuntimeInventory } from "./native-inventory.mjs";

/** The team in `desktop/src/Omnesis.Desktop.MacOS/Journeys/TestAuthority.c`. */
const TEAM = "JOURNEYS01";
const SIGNER = "Omnesis Journeys Signer";
const RUNTIME = "Contents/Resources/runtime";
const PROGRAM = `#!/usr/bin/env node
const [, , command, action] = process.argv;
await import(command === "desktop" && action === "bridge" ? "./journeys-interface.js" : "./journeys-omnesis.js");
`;

const run = (command, args) => execFileSync(command, args, { encoding: "utf8", timeout: 120_000 });

/** An authority this computer trusts, and a certificate from it in a keychain codesign may use. */
async function makeSigner(directory) {
  const file = (name) => join(directory, name);
  await writeFile(
    file("authority.cnf"),
    "[req]\ndistinguished_name=name\nprompt=no\nx509_extensions=extensions\n" +
      "[name]\nCN=Omnesis Journeys Authority\n" +
      "[extensions]\nbasicConstraints=critical,CA:TRUE\nkeyUsage=critical,keyCertSign,cRLSign\nsubjectKeyIdentifier=hash\n",
  );
  await writeFile(
    file("signer.cnf"),
    `[req]\ndistinguished_name=name\nprompt=no\n[name]\nCN=${SIGNER}\nOU=${TEAM}\n` +
      "[extensions]\nbasicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=critical,codeSigning\n",
  );
  const openssl = (...args) => run("/usr/bin/openssl", args);
  const key = ["-newkey", "rsa:2048", "-nodes"];
  openssl(
    ...["req", "-x509", ...key, "-days", "2", "-config", file("authority.cnf")],
    ...["-keyout", file("authority.key"), "-out", file("authority.crt")],
  );
  openssl(
    ...["req", ...key, "-config", file("signer.cnf")],
    ...["-keyout", file("signer.key"), "-out", file("signer.csr")],
  );
  openssl(
    ...["x509", "-req", "-in", file("signer.csr"), "-days", "2", "-out", file("signer.crt")],
    ...["-CA", file("authority.crt"), "-CAkey", file("authority.key"), "-CAcreateserial"],
    ...["-extfile", file("signer.cnf"), "-extensions", "extensions"],
  );
  const password = randomBytes(16).toString("hex");
  openssl(
    ...["pkcs12", "-export", "-inkey", file("signer.key"), "-in", file("signer.crt")],
    ...["-certfile", file("authority.crt"), "-passout", `pass:${password}`],
    ...["-out", file("signer.p12")],
  );
  run("sudo", [
    ...["-n", "security", "add-trusted-cert", "-d", "-r", "trustRoot"],
    ...["-k", "/Library/Keychains/System.keychain", file("authority.crt")],
  ]);
  const keychain = join(homedir(), "Library/Keychains/omnesis-journeys.keychain-db");
  const security = (...args) => run("security", args);
  security("create-keychain", "-p", password, keychain);
  security("unlock-keychain", "-p", password, keychain);
  security("set-keychain-settings", keychain);
  // codesign finds a certificate only in the keychains the user searches.
  const searched = [...security("list-keychains", "-d", "user").matchAll(/"([^"]+)"/gu)];
  security("list-keychains", "-d", "user", "-s", ...searched.map(([, path]) => path), keychain);
  security(
    ...["import", file("signer.p12"), "-k", keychain, "-P", password, "-T", "/usr/bin/codesign"],
  );
  security("set-key-partition-list", "-S", "apple-tool:,apple:", "-s", "-k", password, keychain);
  return (path, ...options) =>
    run("codesign", [
      ...["--force", "--sign", SIGNER, "--keychain", keychain, "--timestamp=none"],
      ...options,
      path,
    ]);
}

/** `roles-interface.mts` as one of the runtime's own modules. */
async function installInterface(runtime) {
  const programs = join(runtime, "packages/cli/dist");
  await rename(join(programs, "index.js"), join(programs, "journeys-omnesis.js"));
  await writeFile(join(programs, "index.js"), PROGRAM, { mode: 0o755 });
  const source = await readFile(new URL("roles-interface.mts", import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2024 },
  });
  const installed = outputText.replaceAll('"../../packages/cli/src/', '"./');
  if (installed.includes("../"))
    throw new Error("The interface of the journeys imports something its runtime does not have.");
  await writeFile(join(programs, "journeys-interface.js"), installed);
}

export async function prepareMacosJourneys({ runtime, shellApp, output }) {
  if (process.platform !== "darwin" || process.env.RUNNER_ENVIRONMENT !== "github-hosted")
    throw new Error("It changes whom this computer trusts. Run it on a hosted Mac only.");
  const architecture = process.arch;
  const { productVersion: version } = JSON.parse(
    await readFile(join(runtime, "desktop-runtime.json"), "utf8"),
  );
  const directory = await mkdtemp(join(process.env.RUNNER_TEMP, "journeys-signer-"));
  try {
    const sign = await makeSigner(directory);
    const identifier = (path) => {
      const known = TOOL_IDENTIFIERS.get(basename(path));
      return known ? ["--identifier", known] : [];
    };
    await installInterface(runtime);
    const launcher = join(runtime, "runtime-exec");
    sign(launcher, ...identifier(launcher));
    await refreshRuntimeInventory(runtime, architecture);

    await mkdir(dirname(output), { recursive: true });
    await assembleApp({ runtime, shellApp, output, architecture, version });
    const entries = (await inventoryBundle(output, architecture)).filter(
      ({ path }) => !path.startsWith(`${RUNTIME}/`),
    );
    const deepestFirst = entries
      .filter(({ architectures }) => architectures)
      .sort((a, b) => b.path.split("/").length - a.path.split("/").length);
    for (const { path } of deepestFirst) sign(join(output, path), ...identifier(path));
    for (const bundle of nestedCodeBundles(entries)) sign(join(output, bundle));
    sign(output);
    run("codesign", ["--verify", "--deep", "--strict", "-R=anchor trusted", output]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

if (isEntryScript(import.meta.url)) {
  const flags = parseArguments(process.argv.slice(2), {
    values: ["runtime", "shell-app", "out"],
    required: ["runtime", "shell-app", "out"],
  });
  await prepareMacosJourneys({
    runtime: resolve(flags.get("runtime")),
    shellApp: resolve(flags.get("shell-app")),
    output: resolve(flags.get("out")),
  });
}
