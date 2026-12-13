// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import {
  mkdtempSync,
  readFileSync,
  writeFileSync,
  lstatSync,
  readdirSync,
  rmSync,
  symlinkSync,
  chmodSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { parse as parseYaml } from "yaml";
import {
  patchDockerDaemonHomes,
  planDockerDaemonHomes,
  applyDockerDaemonHomes,
} from "./docker-home.js";

const versions = ["0.6.0", "0.7.0", "0.8.0", "0.8.1"];
const HOME = "/home/omnesis";
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function fixture(version = "0.8.1") {
  return readFileSync(new URL(`./fixtures/docker-compose-${version}.yml`, import.meta.url), "utf8");
}
// Normalize the released renderer fixtures to the JSON shape returned by Compose.
function resolved(text: string): Parameters<typeof patchDockerDaemonHomes>[1] {
  const project = parseYaml(text);
  for (const service of Object.values(project.services) as Array<Record<string, any>>) {
    if (Array.isArray(service.environment))
      service.environment = Object.fromEntries(
        service.environment.map((line: string) => {
          const index = line.indexOf("=");
          return [line.slice(0, index), line.slice(index + 1)];
        }),
      );
    if (Array.isArray(service.volumes))
      service.volumes = service.volumes.map((value: string | object) =>
        typeof value === "string"
          ? { type: "bind", source: value.split(":")[0], target: value.split(":")[1] }
          : value,
      );
  }
  return project;
}
function file(text = fixture()) {
  const dir = mkdtempSync(join(tmpdir(), "omnesis-compose-home-"));
  dirs.push(dir);
  const path = join(dir, "docker-compose.yml");
  writeFileSync(path, text, { mode: 0o640 });
  return path;
}
function runner(path: string) {
  return {
    run: vi.fn(async () => ({
      code: 0,
      stdout: JSON.stringify(resolved(readFileSync(path, "utf8"))),
    })),
  };
}

test.each(versions)(
  "migrates released %s daemon renderers without using the updater identity",
  (version) => {
    const text = fixture(version),
      project = resolved(text);
    const result = patchDockerDaemonHomes(text, project)!;
    expect(result.services).toEqual(["gateway", "collector"]);
    const parsed = parseYaml(result.text);
    for (const name of result.services)
      expect(parsed.services[name].tmpfs).toEqual([
        `${HOME}:uid=12345,gid=23456,mode=0700,size=16m`,
      ]);
    const before = parseYaml(text);
    for (const name of result.services) delete parsed.services[name].tmpfs;
    expect(parsed).toEqual(before);
    expect(result.text).toContain("# Mounted at the same absolute path");
    expect(patchDockerDaemonHomes(result.text, resolved(result.text))).toBeNull();
  },
);

test.each(versions)(
  "repairs released %s homes while preserving their ordinary nested config bind",
  (version) => {
    const configRoot = `${HOME}/.config/omnesis`;
    const text = fixture(version).replaceAll("/srv/fixture-omnesis", configRoot);
    const project = resolved(text);
    expect(project.services.gateway!.environment!.OMNESIS_CONFIG_DIR).toBe(configRoot);
    expect(project.services.collector!.environment!.OMNESIS_CONFIG_DIR).toBe(
      `${configRoot}/collector`,
    );
    const result = patchDockerDaemonHomes(text, project)!;
    expect(result?.services).toEqual(["gateway", "collector"]);
    const before = parseYaml(text);
    const after = parseYaml(result.text);
    for (const name of result.services) {
      expect(after.services[name].tmpfs).toEqual([
        `${HOME}:uid=12345,gid=23456,mode=0700,size=16m`,
      ]);
      expect(after.services[name].volumes).toEqual(before.services[name].volumes);
      delete after.services[name].tmpfs;
    }
    expect(after).toEqual(before);
    expect(patchDockerDaemonHomes(result.text, resolved(result.text))).toBeNull();
  },
);

test.each([
  "different bind source",
  "named volume",
  "unknown mount kind",
  "home mount",
  "parent mount",
  "unrelated child mount",
  "neighboring config path",
  "missing config path",
  "additional custom child mount",
  "additional custom tmpfs",
])("preserves the custom home arrangement: %s", (kind) => {
  const configRoot = `${HOME}/.config/omnesis`;
  const text = fixture().replaceAll("/srv/fixture-omnesis", configRoot);
  const project = resolved(text);
  for (const service of Object.values(project.services)) {
    if (!service.volumes?.length) continue;
    const mount = service.volumes[0]!;
    switch (kind) {
      case "different bind source":
        mount.source = "/srv/other-config";
        break;
      case "named volume":
        mount.type = "volume";
        mount.source = "fixture_config";
        break;
      case "unknown mount kind":
        delete mount.type;
        break;
      case "home mount":
        mount.source = mount.target = HOME;
        break;
      case "parent mount":
        mount.source = mount.target = "/home";
        break;
      case "unrelated child mount":
        mount.source = mount.target = `${HOME}/.ssh`;
        break;
      case "neighboring config path":
        service.environment!.OMNESIS_CONFIG_DIR = `${configRoot}-other`;
        break;
      case "missing config path":
        delete service.environment!.OMNESIS_CONFIG_DIR;
        break;
      case "additional custom child mount":
        service.volumes.push({
          type: "bind",
          source: `${HOME}/.ssh`,
          target: `${HOME}/.ssh`,
        });
        break;
      case "additional custom tmpfs":
        service.tmpfs = [`${HOME}/.cache:size=64m`];
        break;
    }
  }
  expect(patchDockerDaemonHomes(text, project)).toBeNull();
});

test.each(["10001:10001", "10001:34567", undefined])(
  "preserves an already-working default image identity (%s)",
  (identity) => {
    const text = fixture(),
      project = resolved(text);
    project.services.gateway!.user = identity;
    project.services.collector!.user = "10001:10001";
    expect(patchDockerDaemonHomes(text, project)).toBeNull();
  },
);

test("uses independently resolved daemon identities, including root and combined mode", () => {
  const text = fixture().replace("omnesis-gateway:", "omnesis-combined:");
  const project = resolved(text);
  project.services.gateway!.user = "0:0";
  project.services.collector!.user = "22222:33333";
  const result = patchDockerDaemonHomes(text, project)!;
  const parsed = parseYaml(result.text);
  expect(parsed.services.gateway.tmpfs[0]).toContain("uid=0,gid=0");
  expect(parsed.services.collector.tmpfs[0]).toContain("uid=22222,gid=33333");
});

test.each(["/custom-home", HOME])(
  "honors explicit HOME=%s, including env-file values in resolved config",
  (home) => {
    const text = fixture(),
      project = resolved(text);
    project.services.gateway!.environment!.HOME = home;
    project.services.collector!.environment!.HOME = home;
    expect(patchDockerDaemonHomes(text, project)).toBeNull();
  },
);

test.each([HOME, "/home", "/", `${HOME}/.smart-whisper`])(
  "honors custom mounts overlapping %s",
  (target) => {
    const text = fixture(),
      project = resolved(text);
    project.services.gateway!.volumes!.push({ target });
    project.services.collector!.tmpfs = [`${target}:size=64m`];
    expect(patchDockerDaemonHomes(text, project)).toBeNull();
  },
);

test("appends to existing tmpfs without dropping custom services, environment or comments", () => {
  let text = fixture().replace(
    "    hostname: gateway",
    "    tmpfs:\n      - /tmp:size=32m # keep temporary workspace\n    hostname: gateway",
  );
  text +=
    '  sidecar:\n    image: example/sidecar:1\n    environment:\n      FOO: "keep this" # sidecar note\n';
  const result = patchDockerDaemonHomes(text, resolved(text))!;
  expect(parseYaml(result.text).services.gateway.tmpfs).toEqual([
    "/tmp:size=32m",
    `${HOME}:uid=12345,gid=23456,mode=0700,size=16m`,
  ]);
  expect(result.text).toContain("# keep temporary workspace");
  expect(result.text).toContain("# sidecar note");
  expect(parseYaml(result.text).services.sidecar).toEqual(parseYaml(text).services.sidecar);
});

test("preserves a scalar tmpfs and its comment", () => {
  const text = fixture().replace(
    "    hostname: gateway",
    "    tmpfs: /tmp:size=32m # keep workspace\n    hostname: gateway",
  );
  const result = patchDockerDaemonHomes(text, resolved(text))!;
  expect(parseYaml(result.text).services.gateway.tmpfs[0]).toBe("/tmp:size=32m");
  expect(result.text).toContain("# keep workspace");
});

test("leaves manually maintained projects and custom images untouched", () => {
  const text = fixture();
  expect(patchDockerDaemonHomes(text.replace(/^# Generated.*\n/, ""), resolved(text))).toBeNull();
  const project = resolved(text);
  for (const service of Object.values(project.services)) service.image = "example/custom:1";
  expect(patchDockerDaemonHomes(text, project)).toBeNull();
});

test("plans read-only through actual compose config arguments, then backs up exact original bytes", async () => {
  const path = file(),
    original = readFileSync(path, "utf8"),
    before = lstatSync(path),
    deps = runner(path);
  const plan = await planDockerDaemonHomes(path, deps);
  expect(readFileSync(path, "utf8")).toBe(original);
  expect(deps.run).toHaveBeenCalledWith({
    command: "docker",
    args: ["compose", "-f", path, "config", "--format", "json"],
  });
  const backup = applyDockerDaemonHomes(plan!);
  expect(readFileSync(backup, "utf8")).toBe(original);
  const after = lstatSync(path);
  expect(after.mode & 0o777).toBe(before.mode & 0o777);
  expect(after.uid).toBe(before.uid);
  expect(after.gid).toBe(before.gid);
  expect(await planDockerDaemonHomes(path, deps)).toBeNull();
  expect(
    readdirSync(join(path, "..")).filter((name) => name.includes("before-writable-home")),
  ).toHaveLength(1);
});

test("a concurrent owner edit refuses replacement and creates no backup", async () => {
  const path = file(),
    plan = await planDockerDaemonHomes(path, runner(path));
  writeFileSync(path, "# changed by owner\n");
  expect(() => applyDockerDaemonHomes(plan!)).toThrow("changed");
  expect(readFileSync(path, "utf8")).toBe("# changed by owner\n");
  expect(readdirSync(join(path, ".."))).toEqual(["docker-compose.yml"]);
});

test("refuses symlink projects and never rewrites files when compose resolution fails", async () => {
  const path = file(),
    link = join(path, "..", "link.yml");
  symlinkSync(path, link);
  await expect(planDockerDaemonHomes(link, runner(path))).rejects.toThrow("non-regular");
  const original = readFileSync(path, "utf8");
  await expect(
    planDockerDaemonHomes(path, { run: async () => ({ code: 1, stdout: "" }) }),
  ).rejects.toThrow("Could not resolve");
  expect(readFileSync(path, "utf8")).toBe(original);
  expect(readdirSync(join(path, ".."))).toEqual(["docker-compose.yml", "link.yml"]);
});

test.skipIf(process.platform === "win32")(
  "a concurrent permission change is preserved rather than widened by replacement",
  async () => {
    const path = file();
    // Explicitly establish the starting mode even under a private process umask.
    chmodSync(path, 0o640);
    const original = readFileSync(path, "utf8"),
      plan = await planDockerDaemonHomes(path, runner(path));
    expect(plan!.mode).toBe(0o640);
    chmodSync(path, 0o600);
    expect(() => applyDockerDaemonHomes(plan!)).toThrow("changed");
    expect(lstatSync(path).mode & 0o777).toBe(0o600);
    expect(readFileSync(path, "utf8")).toBe(original);
  },
);

test("malformed resolved output never leaks resolved values or rewrites configuration", async () => {
  const path = file(),
    original = readFileSync(path, "utf8");
  await expect(
    planDockerDaemonHomes(path, {
      run: async () => ({ code: 0, stdout: "invented-private-token" }),
    }),
  ).rejects.toThrow("Could not parse resolved compose configuration");
  expect(readFileSync(path, "utf8")).toBe(original);
});

test("preserves working legacy root services that retain Docker's default DAC capability", () => {
  const text = fixture("0.6.0"),
    project = resolved(text);
  project.services.gateway!.user = "0:0";
  project.services.collector!.user = "0:0";
  expect(patchDockerDaemonHomes(text, project)).toBeNull();
});

test("does not mutate shared YAML anchors used by custom services", () => {
  const text =
    fixture().replace(
      "    hostname: gateway",
      "    tmpfs: &shared_tmpfs\n      - /tmp:size=32m\n    hostname: gateway",
    ) + "  sidecar:\n    image: example/sidecar:1\n    tmpfs: *shared_tmpfs\n";
  const project = resolved(text),
    result = patchDockerDaemonHomes(text, project)!;
  expect(result.services).toEqual(["collector"]);
  expect(parseYaml(result.text).services.gateway).toEqual(parseYaml(text).services.gateway);
  expect(parseYaml(result.text).services.sidecar).toEqual(parseYaml(text).services.sidecar);
});

test.each(["merge", "extends"])(
  "preserves inherited tmpfs and future interpolation from %s",
  (kind) => {
    let text = fixture();
    if (kind === "merge")
      text = text
        .replace(
          "services:\n",
          "x-daemon-defaults: &daemon-defaults\n  tmpfs:\n    - /tmp:size=${CACHE_SIZE} # inherited workspace\nservices:\n",
        )
        .replace("  gateway:\n", "  gateway:\n    <<: *daemon-defaults\n");
    else
      text = text.replace(
        "  gateway:\n",
        "  gateway:\n    extends:\n      file: ./custom-defaults.yml # keep custom defaults\n      service: daemon\n",
      );
    const project = resolved(text);
    project.services.gateway!.tmpfs = ["/tmp:size=32m"];
    const result = patchDockerDaemonHomes(text, project)!;
    expect(result.services).toEqual(["collector"]);
    expect(parseYaml(result.text, { merge: true }).services.gateway).toEqual(
      parseYaml(text, { merge: true }).services.gateway,
    );
    if (kind === "merge") {
      expect(result.text).toContain("${CACHE_SIZE}");
      expect(result.text).toContain("# inherited workspace");
    } else expect(result.text).toContain("# keep custom defaults");
  },
);
