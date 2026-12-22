// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import { access, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { MANAGED_CODEX_QUALIFIED_VERSION } from "./codex-managed-policy-version.js";
import {
  prepareManagedCodexModelCatalog,
  assertManagedCodexStaticCatalog,
  type ManagedCatalogPlatform,
} from "./codex-managed-model-discovery.js";

const nativePosix = process.platform === "darwin" || process.platform === "linux";
const platformTestNames = {
  publication: nativePosix
    ? "POSIX catalog publication waits for physical discovery disposal"
    : "Windows refuses unsupported managed discovery before opening or publishing a catalog",
  existingCache: nativePosix
    ? "POSIX discovery retries unchanged cache only after disposal"
    : "Windows refuses managed discovery without deleting an existing vendor cache",
};

async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), "omnesis-model-discovery-")));
  const configDir = join(root, "library"),
    instance = "desktop-" + "a".repeat(16);
  const home = join(configDir, "codex-home", instance),
    state = join(root, "worker");
  await mkdir(home, { recursive: true, mode: 0o700 });
  await mkdir(state, { mode: 0o700 });
  const model = {
    slug: "fixture-model",
    display_name: "Fixture model",
    description: null,
    supported_reasoning_levels: [],
    shell_type: "unified_exec",
    visibility: "list",
    supported_in_api: true,
    priority: 1,
    support_verbosity: false,
    truncation_policy: { mode: "bytes", limit: 10000 },
    experimental_supported_tools: ["clock"],
    apply_patch_tool_type: "freeform",
    tool_mode: "code_mode_only",
    model_messages: { instructions_template: "Invented vendor instructions" },
    context_window: 123456,
  };
  const bytes = Buffer.from(
    JSON.stringify({
      client_version: MANAGED_CODEX_QUALIFIED_VERSION,
      fetched_at: new Date().toISOString(),
      identity: "a".repeat(64),
      models: [model],
    }),
  );
  return {
    root,
    home,
    state,
    bytes,
    cache: join(home, "models_cache.json"),
    options: {
      scope: { configDir, instance, secretService: "dev.omnesis.desktop." + "a".repeat(64) },
      codexHome: home,
      stateHome: state,
      command: "/example/sdk",
      args: ["app-server"],
      version: MANAGED_CODEX_QUALIFIED_VERSION,
      timeoutMs: 5000,
    },
  };
}

test(platformTestNames.publication, async () => {
  const f = await fixture();
  try {
    let disposed = false,
      opened = 0;
    const platform: ManagedCatalogPlatform = {
      invocation: (command, args) => ({ command, args: [...args] }),
      previousSha256: async () => {
        expect(disposed).toBe(true);
        return null;
      },
    };
    const pending = prepareManagedCodexModelCatalog({
      ...f.options,
      platform,
      open: async () => {
        opened++;
        return {
          request: async () => {
            await writeFile(f.cache, f.bytes, { mode: 0o600 });
            return { data: [{ model: "fixture-model" }] };
          },
          dispose: async () => {
            disposed = true;
          },
        };
      },
    });
    if (!nativePosix) {
      await expect(pending).rejects.toThrow(/model discovery could not be isolated/u);
      expect(opened).toBe(0);
      expect(disposed).toBe(false);
      await expect(access(f.cache)).rejects.toMatchObject({ code: "ENOENT" });
      await expect(access(join(f.state, "model-catalogs"))).rejects.toMatchObject({
        code: "ENOENT",
      });
      return;
    }
    const descriptor = await pending;
    const value = JSON.parse(await readFile(descriptor.path, "utf8"));
    expect(value.models[0]).toMatchObject({
      slug: "fixture-model",
      tool_mode: "direct",
      apply_patch_tool_type: null,
      context_window: 123456,
    });
    expect(value.identity).toBeUndefined();
    const readback = {
      layers: [{ name: { type: "sessionFlags" }, config: { model_catalog_json: descriptor.path } }],
    };
    await expect(
      assertManagedCodexStaticCatalog(descriptor, readback, "fixture-model"),
    ).resolves.toBeUndefined();
    await expect(
      assertManagedCodexStaticCatalog(descriptor, readback, "missing-model"),
    ).rejects.toThrow(/model discovery/u);
    await expect(assertManagedCodexStaticCatalog(descriptor, { layers: [] })).rejects.toThrow(
      /model discovery/u,
    );
    await expect(assertManagedCodexStaticCatalog({ ...descriptor }, readback)).rejects.toThrow(
      /model discovery/u,
    );

    await expect(access(f.cache)).rejects.toMatchObject({ code: "ENOENT" });
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test(platformTestNames.existingCache, async () => {
  const f = await fixture();
  try {
    await writeFile(f.cache, f.bytes, { mode: 0o600 });
    let attempt = 0,
      disposed = 0;
    const previous = createHash("sha256").update(f.bytes).digest("hex");
    const platform: ManagedCatalogPlatform = {
      invocation: (command, args) => ({ command, args: [...args] }),
      previousSha256: async () => {
        expect(disposed).toBe(attempt);
        return attempt === 1 ? previous : null;
      },
    };
    const pending = prepareManagedCodexModelCatalog({
      ...f.options,
      platform,
      open: async () => {
        attempt++;
        if (attempt === 2) await expect(access(f.cache)).rejects.toMatchObject({ code: "ENOENT" });
        return {
          request: async () => {
            if (attempt === 2) await writeFile(f.cache, f.bytes, { mode: 0o600 });
            return { data: [{ model: "fixture-model" }] };
          },
          dispose: async () => {
            disposed++;
          },
        };
      },
    });
    if (!nativePosix) {
      await expect(pending).rejects.toThrow(/model discovery could not be isolated/u);
      expect(attempt).toBe(0);
      expect(disposed).toBe(0);
      expect(await readFile(f.cache)).toEqual(f.bytes);
      await expect(access(join(f.state, "model-catalogs"))).rejects.toMatchObject({
        code: "ENOENT",
      });
      return;
    }
    const descriptor = await pending;
    expect(attempt).toBe(2);
    expect(descriptor.slugs).toEqual(["fixture-model"]);
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test.runIf(process.platform === "linux")(
  "without a native launcher the SDK starts directly and an unchanged cache is still discovered again",
  async () => {
    const f = await fixture();
    try {
      await writeFile(f.cache, f.bytes, { mode: 0o600 });
      const opened: unknown[] = [];
      const descriptor = await prepareManagedCodexModelCatalog({
        ...f.options,
        open: async (invocation) => {
          opened.push(invocation);
          return {
            request: async () => {
              if (opened.length === 2) await writeFile(f.cache, f.bytes, { mode: 0o600 });
              return { data: [{ model: "fixture-model" }] };
            },
            dispose: async () => {},
          };
        },
      });
      expect(opened).toEqual(Array(2).fill({ command: "/example/sdk", args: ["app-server"] }));
      expect(descriptor.slugs).toEqual(["fixture-model"]);
    } finally {
      await rm(f.root, { recursive: true, force: true });
    }
  },
);
