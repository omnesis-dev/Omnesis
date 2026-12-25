// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { linuxDesktop } from "../../../packages/cli/src/desktop/platform/linux.js";
import { APPLICATION_ID, buildDesktopPackage, controlFile } from "./package.mjs";
import { readRuntimeManifest, writeRuntimeManifest } from "../packaged-runtime.mjs";
import { publishArguments, publishShell } from "./publish-shell.mjs";
import { listTree } from "../tree.mjs";
import { assertElfTree } from "./elf.mjs";

const repository = fileURLToPath(new URL("../../../", import.meta.url));
const data = join(repository, "desktop/packaging/linux");
const MACHINES = { x64: 62, arm64: 183, riscv: 243 };
const VERSION = "1.2.3";
let folder;

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "omnesis-linux-package-"));
  vi.stubEnv("SOURCE_DATE_EPOCH", "1767225600");
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(folder, { recursive: true, force: true });
});

function binary(architecture) {
  const bytes = Buffer.alloc(64);
  bytes.writeUInt32BE(0x7f454c46, 0);
  bytes[4] = 2;
  bytes[5] = 1;
  bytes.writeUInt16LE(MACHINES[architecture], 18);
  return bytes;
}

function write(root, path, content, mode = 0o644) {
  const target = join(root, path);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content);
  chmodSync(target, mode);
}

async function inputs(architecture = "arm64") {
  const runtime = join(folder, "runtime");
  write(runtime, "node", binary(architecture), 0o755);
  write(runtime, "omnesis", "#!/bin/sh\n", 0o755);
  write(runtime, "packages/cli/dist/index.js", "// invented\n");
  write(runtime, "lib/node_modules/npm/bin/npm-cli.js", "// invented\n");
  symlinkSync("lib/node_modules/npm/bin/npm-cli.js", join(runtime, "npm"));
  await writeRuntimeManifest(runtime, {
    format: 1,
    platform: "linux",
    architecture,
    productVersion: VERSION,
  });
  const shell = join(folder, "shell");
  write(shell, "omnesis-desktop", binary(architecture), 0o755);
  write(shell, "omnesis-desktop.dll", "invented");
  return { runtime, shell, output: join(folder, "out"), architecture };
}

const dpkg = (...args) => execFileSync("dpkg-deb", args, { encoding: "utf8" });

describe("the control file", () => {
  const fields = (architecture, revision = "1") =>
    controlFile({ version: VERSION, revision, architecture, installedKilobytes: 42 });

  test("names the package, its version, processor and size", () => {
    expect(fields("arm64")).toMatch(
      /^Package: omnesis-desktop\nVersion: 1\.2\.3-1\n[^]*^Architecture: arm64\n[^]*^Installed-Size: 42\n/mu,
    );
    expect(fields("x64", "2")).toMatch(/^Version: 1\.2\.3-2\n[^]*^Architecture: amd64\n/mu);
  });

  test("asks for the toolkit and a secret store of the oldest supported systems", () => {
    const depends = /^Depends: (.*)$/mu.exec(fields("arm64"))[1].split(", ");
    expect(depends).toEqual(
      expect.arrayContaining([
        "libgtk-4-1 (>= 4.14)",
        "libadwaita-1-0 (>= 1.5)",
        "libsecret-tools",
        "gnome-keyring | kwallet6 | libkf5wallet-bin",
      ]),
    );
  });

  test("refuses versions, revisions and processors it has no name for", () => {
    expect(() => fields("riscv")).toThrow(/architecture/u);
    expect(() => fields("toString")).toThrow(/architecture/u);
    expect(() => fields("arm64", "0")).toThrow(/revision/u);
    expect(() =>
      controlFile({ version: "1.2", revision: "1", architecture: "arm64", installedKilobytes: 1 }),
    ).toThrow(/SemVer/u);
  });
});

describe.runIf(process.platform === "linux")("the package", () => {
  test("has the name the updater downloads and puts every file in its place", async () => {
    const built = await buildDesktopPackage(await inputs());
    expect(built.name).toBe(linuxDesktop.releaseArtifact(VERSION, "arm64"));
    expect(built.sha256).toMatch(/^[a-f0-9]{64}$/u);
    const root = join(folder, "unpacked");
    dpkg("--raw-extract", built.path, root);
    const files = new Map(listTree(root).map((entry) => [entry.path, entry]));
    expect([...files.keys()]).toEqual([
      "DEBIAN/control",
      "DEBIAN/md5sums",
      "usr/bin/omnesis-desktop",
      "usr/lib/omnesis-desktop/omnesis-desktop",
      "usr/lib/omnesis-desktop/omnesis-desktop.dll",
      "usr/lib/omnesis-desktop/runtime/desktop-runtime.json",
      "usr/lib/omnesis-desktop/runtime/lib/node_modules/npm/bin/npm-cli.js",
      "usr/lib/omnesis-desktop/runtime/node",
      "usr/lib/omnesis-desktop/runtime/npm",
      "usr/lib/omnesis-desktop/runtime/omnesis",
      "usr/lib/omnesis-desktop/runtime/packages/cli/dist/index.js",
      `usr/share/applications/${APPLICATION_ID}.desktop`,
      `usr/share/dbus-1/services/${APPLICATION_ID}.SearchProvider.service`,
      `usr/share/dbus-1/services/${APPLICATION_ID}.service`,
      "usr/share/doc/omnesis-desktop/changelog.Debian.gz",
      "usr/share/doc/omnesis-desktop/copyright",
      `usr/share/gnome-shell/search-providers/${APPLICATION_ID}.search-provider.ini`,
      `usr/share/icons/hicolor/scalable/apps/${APPLICATION_ID}.svg`,
      `usr/share/icons/hicolor/symbolic/apps/${APPLICATION_ID}-symbolic.svg`,
      "usr/share/lintian/overrides/omnesis-desktop",
      "usr/share/man/man1/omnesis-desktop.1.gz",
      `usr/share/metainfo/${APPLICATION_ID}.metainfo.xml`,
    ]);
    // `omnesis` stays the name of the command line of a headless installation.
    expect(files.get("usr/bin/omnesis-desktop").link).toBe(
      "../lib/omnesis-desktop/omnesis-desktop",
    );
    const metainfo = readFileSync(join(root, `usr/share/metainfo/${APPLICATION_ID}.metainfo.xml`));
    expect(metainfo.toString()).toContain(`<release version="${VERSION}" date="2026-01-01">`);
    const changelog = readFileSync(join(root, "usr/share/doc/omnesis-desktop/changelog.Debian.gz"));
    expect(gunzipSync(changelog).toString()).toMatch(/^omnesis-desktop \(1\.2\.3-1\) stable;/u);
    expect(() =>
      execFileSync("md5sum", ["--check", "--quiet", "DEBIAN/md5sums"], { cwd: root }),
    ).not.toThrow();
  });

  test("runs no scripts as root and belongs to root whatever the build account's umask", async () => {
    const built = await buildDesktopPackage(await inputs());
    expect(dpkg("--ctrl-tarfile", built.path)).not.toMatch(/(?:pre|post)(?:inst|rm)/u);
    const listing = dpkg("--contents", built.path).trim().split("\n");
    for (const line of listing)
      expect(line).toMatch(/^(?:drwxr-xr-x|-rw[x-]r-[x-]r-[x-]|l.{9}) root\/root /u);
  });

  test("is the same file for the same inputs", async () => {
    const given = await inputs();
    const one = await buildDesktopPackage(given);
    const two = await buildDesktopPackage({ ...given, output: join(folder, "again") });
    expect(two.sha256).toBe(one.sha256);
    await expect(buildDesktopPackage(given)).rejects.toThrow(/already exist/u);
  });

  test("refuses code for another processor in either half", async () => {
    const given = await inputs("arm64");
    await expect(buildDesktopPackage({ ...given, architecture: "x64" })).rejects.toThrow(
      /runtime is for arm64/u,
    );
    write(given.shell, "libinvented.so", binary("x64"));
    await expect(buildDesktopPackage(given)).rejects.toThrow(/libinvented\.so is built for x64/u);
  });
});

describe("a tree of files", () => {
  test("may not hold links that leave it, or no binary at all", () => {
    write(folder, "tree/readme", "invented");
    write(folder, "outside", "invented");
    expect(() => assertElfTree(join(folder, "tree"), "arm64")).toThrow(/No arm64/u);
    symlinkSync("../outside", join(folder, "tree/link"));
    expect(() => listTree(join(folder, "tree"))).toThrow(/leaves the package: link/u);
  });

  test("names a processor nobody ships for", () => {
    write(folder, "tree/lib.so", binary("riscv"));
    expect(() => assertElfTree(join(folder, "tree"), "arm64")).toThrow(/unsupported-243/u);
  });
});

describe("the runtime manifest", () => {
  test("changes with any file, so a running service notices an upgrade of the same version", async () => {
    const { runtime } = await inputs();
    const before = await readRuntimeManifest(runtime, "linux");
    write(runtime, "packages/cli/dist/index.js", "// invented, changed\n");
    await expect(readRuntimeManifest(runtime, "linux")).rejects.toThrow(
      /changed after it was built/u,
    );
    rmSync(join(runtime, "desktop-runtime.json"));
    const details = {
      format: 1,
      platform: "linux",
      architecture: "arm64",
      productVersion: VERSION,
    };
    await writeRuntimeManifest(runtime, details);
    const after = await readRuntimeManifest(runtime, "linux");
    expect(after.contentSha256).not.toBe(before.contentSha256);
  });

  test.runIf(process.platform === "linux")(
    "the launcher runs the code beside it through any link",
    async () => {
      const { runtime } = await inputs();
      write(runtime, "node", '#!/bin/sh\nprintf "%s\\n" "$@"\n', 0o755);
      const launcher = readFileSync(new URL("runtime-launcher.sh", import.meta.url));
      write(runtime, "omnesis", launcher, 0o755);
      symlinkSync(join(runtime, "omnesis"), join(folder, "elsewhere"));
      const result = spawnSync(join(folder, "elsewhere"), ["desktop", "two words"], {
        encoding: "utf8",
      });
      expect(result.stdout).toBe(
        `${join(runtime, "packages/cli/dist/index.js")}\ndesktop\ntwo words\n`,
      );
    },
  );
});

describe("publishing the application", () => {
  test("brings its own .NET and keeps the build machine's paths out", () => {
    const given = publishArguments({ architecture: "x64", version: VERSION, output: "/invented" });
    expect(given).toEqual(
      expect.arrayContaining(["linux-x64", "--self-contained", `-p:Version=${VERSION}`]),
    );
    expect(given.some((argument) => argument.startsWith("-p:PathMap="))).toBe(true);
    expect(given.join(" ")).not.toContain("OmnesisAutomation");
    expect(
      publishArguments({
        architecture: "x64",
        version: VERSION,
        output: "/invented",
        automation: true,
      }),
    ).toEqual([...given, "-p:OmnesisAutomation=true"]);
    expect(() =>
      publishArguments({ architecture: "riscv", version: VERSION, output: "/invented" }),
    ).toThrow(/architecture/u);
  });

  test("never adds to an earlier output", () => {
    const run = vi.fn();
    expect(() =>
      publishShell({ architecture: "arm64", version: VERSION, output: folder, run }),
    ).toThrow(/must not already exist/u);
    expect(run).not.toHaveBeenCalled();
  });
});

describe("the desktop files", () => {
  const text = (name) => readFileSync(join(data, name), "utf8");
  const value = (content, key) => new RegExp(`^${key}=(.*)$`, "mu").exec(content)?.[1];

  test("name one application everywhere", () => {
    const entry = text(`${APPLICATION_ID}.desktop`);
    expect(value(entry, "Icon")).toBe(APPLICATION_ID);
    expect(value(entry, "StartupWMClass")).toBe(APPLICATION_ID);
    // The shared interface answers no addresses, so the application must not claim any.
    expect(value(entry, "MimeType")).toBeUndefined();
    expect(value(entry, "Exec")).toBe("omnesis-desktop");
    expect(value(text(`${APPLICATION_ID}.service`), "Name")).toBe(APPLICATION_ID);
    const provider = text(`${APPLICATION_ID}.search-provider.ini`);
    expect(value(provider, "DesktopId")).toBe(`${APPLICATION_ID}.desktop`);
    expect(value(provider, "BusName")).toBe(
      value(text(`${APPLICATION_ID}.SearchProvider.service`), "Name"),
    );
    expect(text(`${APPLICATION_ID}.metainfo.xml`)).toContain(`<id>${APPLICATION_ID}</id>`);
  });

  test("offer each action by its name on the bus", () => {
    const entry = text(`${APPLICATION_ID}.desktop`);
    const actions = value(entry, "Actions").split(";").filter(Boolean);
    expect(actions).toEqual(["new-conversation", "tell", "find", "settings"]);
    const sections = [...entry.matchAll(/^\[.* Action (.+)\]$/gmu)].map((match) => match[1]);
    expect(sections).toEqual(actions);
    for (const action of actions)
      expect(entry).toContain(`Exec=gapplication action ${APPLICATION_ID} ${action}\n`);
  });

  test("draw the mark of the brand", () => {
    const mark = readFileSync(join(repository, "assets/brand/omnesis-mark.svg"), "utf8");
    const drawings = [...mark.matchAll(/\sd="([^"]+)"/gu)].map((match) => match[1]);
    expect(drawings.length).toBeGreaterThan(0);
    for (const icon of [
      `scalable/apps/${APPLICATION_ID}.svg`,
      `symbolic/apps/${APPLICATION_ID}-symbolic.svg`,
    ])
      for (const drawing of drawings) expect(text(`icons/hicolor/${icon}`)).toContain(drawing);
  });
});

// The runtime copies the launcher with its mode, so the mode Git records is the
// one every Linux checkout gives it; Windows file systems keep no execute bits.
test("the launcher of the runtime can be started", () => {
  const entry = execFileSync(
    "git",
    ["ls-files", "--stage", "--", "scripts/desktop/linux/runtime-launcher.sh"],
    { cwd: repository, encoding: "utf8" },
  );
  expect(entry.split(" ")[0]).toBe("100755");
});
