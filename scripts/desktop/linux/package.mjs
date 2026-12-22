#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { DEBIAN_MAINTAINER } from "../../distribution/debian.mjs";
import { desktopArtifactName } from "../../release/desktop-artifacts.mjs";
import { assertStrictSemver } from "../../release/native-versions.mjs";
import { parseArguments } from "../arguments.mjs";
import { hashFile } from "../native-inventory.mjs";
import { readRuntimeManifest } from "../packaged-runtime.mjs";
import { listTree } from "../tree.mjs";
import { assertElfTree } from "./elf.mjs";
import { SHELL_PROGRAM } from "./publish-shell.mjs";

const repository = fileURLToPath(new URL("../../../", import.meta.url));
const data = join(repository, "desktop/packaging/linux");
export const PACKAGE = "omnesis-desktop";
export const APPLICATION_ID = "dev.omnesis.Omnesis";
const DEBIAN = { arm64: "arm64", x64: "amd64" };

/**
 * Libraries the binaries name themselves, then those .NET and Gir.Core load by name while running,
 * which no tool can read from the files. The oldest systems are Ubuntu 24.04 and Debian 13.
 */
const DEPENDS = [
  "libc6 (>= 2.39)",
  "libgcc-s1",
  "libstdc++6 (>= 13)",
  "libatomic1",
  "libssl3t64",
  "libicu74 | libicu76 | libicu77 | libicu78",
  "libgtk-4-1 (>= 4.14)",
  "libadwaita-1-0 (>= 1.5)",
  // `secret-tool` keeps the library's key in the owner's login keyring.
  "libsecret-tools",
  "gnome-keyring | kwallet6 | libkf5wallet-bin",
  "ca-certificates",
  "tzdata",
];

/** The service of the owner's account, and a program that records speech. */
const RECOMMENDS = ["dbus-user-session", "systemd", "pulseaudio-utils | alsa-utils"];

export function debianArchitecture(architecture) {
  if (!Object.hasOwn(DEBIAN, architecture)) throw new Error("Unsupported Debian architecture");
  return DEBIAN[architecture];
}

export function controlFile({ version, revision, architecture, installedKilobytes }) {
  assertStrictSemver(version);
  if (!/^[1-9]\d*$/u.test(revision)) throw new Error("Use a positive integer Debian revision");
  return `Package: ${PACKAGE}
Version: ${version}-${revision}
Section: utils
Priority: optional
Architecture: ${debianArchitecture(architecture)}
Maintainer: ${DEBIAN_MAINTAINER}
Installed-Size: ${installedKilobytes}
Depends: ${DEPENDS.join(", ")}
Recommends: ${RECOMMENDS.join(", ")}
Homepage: https://omnesis.dev
Description: private library of your own data, for the desktop
 Omnesis collects mail, messages, notes, calendars and files from the
 accounts and folders you choose into an encrypted library on this computer.
 Search it, ask questions about it, and decide which assistants and devices
 may use it.
 .
 A background service of your own account keeps the library up to date.
 Removing this package stops that service and leaves the library in place.
`;
}

/** Copies one input and checks that every binary in it runs on the package's processor. */
function copyCode(source, target, architecture) {
  assertElfTree(source, architecture);
  mkdirSync(dirname(target), { recursive: true });
  cpSync(source, target, { recursive: true, verbatimSymlinks: true });
}

const compressed = (text) => gzipSync(text, { level: 9 });

function copyright() {
  const indented = readFileSync(join(repository, "LICENSE"), "utf8")
    .trimEnd()
    .split("\n")
    .map((line) => (line.trim() === "" ? " ." : ` ${line}`))
    .join("\n");
  return `Format: https://www.debian.org/doc/packaging-manuals/copyright-format/1.0/
Upstream-Name: Omnesis
Upstream-Contact: ${DEBIAN_MAINTAINER}
Source: https://github.com/omnesis-dev/Omnesis
Comment:
 The application carries Node.js, .NET and libraries under their own terms.
 These are in /usr/lib/${PACKAGE}/licenses and, in
 /usr/lib/${PACKAGE}/runtime, in NODE_LICENSE, THIRD_PARTY_NOTICES.md and
 beside each library. The name and the logo are reserved: see TRADEMARKS.md
 in the same folder.

Files: *
Copyright: 2026 Adrien Conrath
License: AGPL-3.0-or-later

License: AGPL-3.0-or-later
${indented}
`;
}

/** The tree the package installs, without its control files. */
function stageFiles(root, { runtime, shell, architecture, version, revision, date }) {
  const code = join(root, "usr/lib", PACKAGE);
  copyCode(shell, code, architecture);
  // The application starts `runtime/omnesis` beside itself.
  copyCode(runtime, join(code, "runtime"), architecture);
  const folder = (path) => {
    const target = join(root, path);
    mkdirSync(target, { recursive: true });
    return target;
  };
  symlinkSync(`../lib/${PACKAGE}/${SHELL_PROGRAM}`, join(folder("usr/bin"), PACKAGE));
  for (const [path, name] of [
    ["usr/share/applications", `${APPLICATION_ID}.desktop`],
    // The desktop starts the application by its bus name, also for actions and notifications.
    ["usr/share/dbus-1/services", `${APPLICATION_ID}.service`],
    ["usr/share/dbus-1/services", `${APPLICATION_ID}.SearchProvider.service`],
    ["usr/share/gnome-shell/search-providers", `${APPLICATION_ID}.search-provider.ini`],
  ])
    cpSync(join(data, name), join(folder(path), name));
  cpSync(join(data, "icons"), folder("usr/share/icons"), { recursive: true });
  const day = date.toISOString().slice(0, 10);
  writeFileSync(
    join(folder("usr/share/metainfo"), `${APPLICATION_ID}.metainfo.xml`),
    readFileSync(join(data, `${APPLICATION_ID}.metainfo.xml`), "utf8")
      .replaceAll("@VERSION@", version)
      .replaceAll("@DATE@", day),
  );
  writeFileSync(
    join(folder("usr/share/man/man1"), `${PACKAGE}.1.gz`),
    compressed(readFileSync(join(data, `${PACKAGE}.1`))),
  );
  const doc = folder(`usr/share/doc/${PACKAGE}`);
  writeFileSync(join(doc, "copyright"), copyright());
  writeFileSync(
    join(doc, "changelog.Debian.gz"),
    compressed(`${PACKAGE} (${version}-${revision}) stable; urgency=medium

  * Omnesis ${version}. The changes are listed at
    https://github.com/omnesis-dev/Omnesis/releases/tag/v${version}

 -- ${DEBIAN_MAINTAINER}  ${date.toUTCString().replace("GMT", "+0000")}
`),
  );
  const overrides = folder("usr/share/lintian/overrides");
  cpSync(join(data, `${PACKAGE}.lintian-overrides`), join(overrides, PACKAGE));
}

/** Set by the build so that two packages of one commit are the same file. */
function sourceDate() {
  const seconds =
    process.env.SOURCE_DATE_EPOCH ??
    execFileSync("git", ["-C", repository, "log", "-1", "--format=%ct"], { encoding: "utf8" });
  if (!/^\d+\s*$/u.test(seconds)) throw new Error("SOURCE_DATE_EPOCH must be a Unix time");
  return Number(seconds);
}

/**
 * Turns a prepared runtime and a published application into one Debian package. It has no
 * maintainer scripts: dpkg's own triggers register the desktop files, and the background service
 * belongs to each owner's account, which root does not touch. A running service watches the
 * runtime's manifest, moves to new code by itself and stops when the code is gone.
 */
export async function buildDesktopPackage({
  runtime,
  shell,
  output,
  architecture,
  revision = "1",
}) {
  debianArchitecture(architecture);
  const manifest = await readRuntimeManifest(runtime, "linux");
  if (manifest.architecture !== architecture)
    throw new Error(`The runtime is for ${manifest.architecture}, not for ${architecture}`);
  const version = manifest.productVersion;
  if (!existsSync(join(shell, SHELL_PROGRAM)))
    throw new Error("The application program is missing");
  mkdirSync(output, { recursive: true });
  const name = desktopArtifactName(version, architecture, "linux");
  const destination = join(output, name);
  if (existsSync(destination)) throw new Error("The package output must not already exist");
  const seconds = sourceDate();
  const scratch = mkdtempSync(join(output, ".package-"));
  try {
    const root = join(scratch, "root");
    mkdirSync(root);
    stageFiles(root, {
      runtime,
      shell,
      architecture,
      version,
      revision,
      date: new Date(seconds * 1000),
    });
    const files = listTree(root);
    const control = join(root, "DEBIAN");
    mkdirSync(control);
    const kilobytes = files.reduce(
      (total, { path }) => total + Math.max(1, Math.ceil(lstatSync(join(root, path)).size / 1024)),
      0,
    );
    writeFileSync(
      join(control, "control"),
      controlFile({ version, revision, architecture, installedKilobytes: kilobytes }),
    );
    const sums = files
      .filter(({ link }) => link === undefined)
      .map(({ path }) => {
        const sum = createHash("md5")
          .update(readFileSync(join(root, path)))
          .digest("hex");
        return `${sum}  ${path}\n`;
      });
    writeFileSync(join(control, "md5sums"), sums.join(""));
    // The build account can have a private umask, and every account must be able to run the code.
    execFileSync("chmod", ["-R", "u=rwX,go=rX", root]);
    chmodSync(control, 0o755);
    const built = join(scratch, name);
    execFileSync(
      "dpkg-deb",
      ["--build", "--root-owner-group", "-Zxz", "--threads-max=4", root, built],
      { stdio: "inherit", env: { ...process.env, SOURCE_DATE_EPOCH: String(seconds) } },
    );
    renameSync(built, destination);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
  return { path: destination, name, version, architecture, sha256: await hashFile(destination) };
}

if (import.meta.main) {
  const args = parseArguments(process.argv.slice(2), {
    values: ["runtime", "shell", "out", "arch", "revision"],
    required: ["runtime", "shell", "out"],
  });
  const built = await buildDesktopPackage({
    runtime: resolve(args.get("runtime")),
    shell: resolve(args.get("shell")),
    output: resolve(args.get("out")),
    architecture: args.get("arch") ?? process.arch,
    revision: args.get("revision"),
  });
  process.stdout.write(`${built.sha256}  ${built.path}\n`);
}
