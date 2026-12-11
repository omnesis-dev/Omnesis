// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
  existsSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { describe, test, expect, beforeEach, afterEach, vi } from "vitest";
import { LogLevel, setLogLevel, inspectWindowsPrivatePathSync } from "@omnesis/core";
import { ConfigBootError, ConfigStore } from "./config-store.js";

const writing = vi.hoisted(() => ({
  afterPublish: undefined as (() => Promise<void>) | undefined,
}));
vi.mock("@omnesis/core", async (importOriginal) => {
  const core = await importOriginal<typeof import("@omnesis/core")>();
  return {
    ...core,
    atomicWriteFile: async (...args: Parameters<typeof core.atomicWriteFile>) => {
      await core.atomicWriteFile(...args);
      await writing.afterPublish?.();
    },
  };
});

let dir: string;
let path: string;
let store: ConfigStore;

async function wait(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

async function writeExternalCycleInterval(cycleInterval: string) {
  const deadline = Date.now() + 3000;
  // FSEvents can miss writes before its subscription is active. Retry beyond
  // the 40ms debounce until an external reload proves the watcher is ready.
  while (Date.now() < deadline && store.get().indexer?.cycleInterval !== cycleInterval) {
    writeFileSync(path, JSON.stringify({ indexer: { cycleInterval } }));
    await wait(100);
  }
  expect(store.get().indexer?.cycleInterval).toBe(cycleInterval);
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "omnesis-config-"));
  path = join(dir, "omnesis.json");
  store = new ConfigStore({ filePath: path, watchDebounceMs: 40 });
});

describe("ConfigStore — worker authority revision", () => {
  test("API changes revoke captured and structured-cloned authority; no-op and rejected changes do not", async () => {
    await store.load();
    const captured = store.captureRevisionFence();
    const cloned = structuredClone(captured);
    await store.patch({ indexer: { cycleInterval: "10m" } });
    expect(Atomics.load(new Int32Array(captured.buffer), 0)).not.toBe(captured.revision);
    expect(Atomics.load(new Int32Array(cloned.buffer), 0)).not.toBe(cloned.revision);
    const afterPatch = store.captureRevisionFence();
    await store.patch({ indexer: { cycleInterval: "10m" } });
    await store.patch({ indexer: { cycleInterval: "invalid" } });
    expect(store.captureRevisionFence().revision).toBe(afterPatch.revision);
    await store.put({ indexer: { cycleInterval: "20m" } });
    expect(store.captureRevisionFence().revision).not.toBe(afterPatch.revision);
    const afterPut = store.captureRevisionFence();
    await store.update((current) => ({ ...current, indexer: { cycleInterval: "30m" } }));
    expect(store.captureRevisionFence().revision).not.toBe(afterPut.revision);
  });

  test("loading a saved configuration advances authority", async () => {
    const before = store.captureRevisionFence();
    writeFileSync(path, JSON.stringify({ indexer: { cycleInterval: "10m" } }));
    await store.load();
    expect(Atomics.load(new Int32Array(before.buffer), 0)).not.toBe(before.revision);
  });

  test("external removal revokes authority when its empty configuration is applied", async () => {
    await store.load();
    await store.patch({ indexer: { cycleInterval: "10m" } });
    const before = store.captureRevisionFence();
    rmSync(path);
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline && store.captureRevisionFence().revision === before.revision) {
      await wait(20);
    }
    expect(store.get()).toEqual({});
    expect(Atomics.load(new Int32Array(before.buffer), 0)).not.toBe(before.revision);
  });
});

afterEach(() => {
  store.stop();
  rmSync(dir, { recursive: true, force: true });
});

describe("ConfigStore — load", () => {
  test("missing file starts empty and is OK", async () => {
    await store.load();
    expect(store.get()).toEqual({});
    expect(store.getStatus().ok).toBe(true);
  });

  test("valid file loads and parses", async () => {
    writeFileSync(path, JSON.stringify({ indexer: { cycleInterval: "5m" } }));
    await store.load();
    expect(store.get()).toEqual({ indexer: { cycleInterval: "5m" } });
  });

  test("invalid JSON on boot fails loud (refuses to start on defaults)", async () => {
    // A non-empty file with unparseable content must NOT degrade to {} on boot:
    // running on defaults (wrong embedder, no inference backends) and then
    // persisting that emptiness over the real config is exactly how a config
    // gets wiped. Refuse to start instead.
    writeFileSync(path, "{ not json");
    await expect(store.load()).rejects.toBeInstanceOf(ConfigBootError);
  });

  test("genuinely-invalid config on boot fails loud", async () => {
    // A real validation error (bad range) that stripping can't repair must
    // halt startup, not silently keep an empty config.
    writeFileSync(path, JSON.stringify({ sources: { default: { syncInterval: "invalid" } } }));
    await expect(store.load()).rejects.toBeInstanceOf(ConfigBootError);
  });

  test("empty file on boot starts empty (genuinely no config)", async () => {
    writeFileSync(path, "   \n");
    await store.load();
    expect(store.get()).toEqual({});
    expect(store.getStatus().ok).toBe(true);
  });

  test("an existing-but-unreadable config file on boot fails loud", async () => {
    // Make the config path a directory so readFileSync throws EISDIR. An
    // existing-but-unreadable file (permissions, EISDIR, I/O error) must halt
    // boot rather than degrade to defaults and persist the loss.
    mkdirSync(path);
    await expect(store.load()).rejects.toBeInstanceOf(ConfigBootError);
  });
});

describe("ConfigStore — lenient unknown-key strip on load (config-wipe regression)", () => {
  test("a since-removed key is stripped on load; the rest of the config survives", async () => {
    // Reproduces the incident: a config written by an older build still
    // carries a setting removed from the schema. The strict
    // schema rejects that whole document — pre-fix, the gateway booted on {},
    // losing the inference backends + assignments + source overrides. The
    // load path must strip the dead key and keep everything else.
    const legacy = {
      indexer: { cycleInterval: "5m" },
      inference: { allowRemoteInference: true },
      sources: { web: { removedSetting: true, syncInterval: "10m" } },
    };
    writeFileSync(path, JSON.stringify(legacy));
    await store.load();

    expect(store.getStatus().ok).toBe(true);
    const cfg = store.get();
    // Everything that is still valid is preserved untouched.
    expect(cfg.indexer?.cycleInterval).toBe("5m");
    expect(cfg.inference?.allowRemoteInference).toBe(true);
    expect(cfg.sources?.web?.syncInterval).toBe("10m");
    // The removed key is gone.
    expect((cfg.sources?.web as Record<string, unknown>).removedSetting).toBeUndefined();
  });

  test("a later patch persists the full config, not just the patched subtree", async () => {
    // The second half of the catastrophe: after booting on {}, the collector's
    // per-source registration patch wrote `{sources:{…}}` over the file,
    // permanently dropping inference. With the config loaded intact, the same
    // patch must merge onto it and persist inference unchanged.
    const legacy = {
      inference: { allowRemoteInference: true },
      sources: { web: { removedSetting: true } },
    };
    writeFileSync(path, JSON.stringify(legacy));
    await store.load();

    const res = await store.patch({ sources: { app: { syncInterval: "15m" } } });
    expect(res.ok).toBe(true);

    const persisted = JSON.parse(readFileSync(path, "utf-8"));
    expect(persisted.inference?.allowRemoteInference).toBe(true);
    expect(persisted.sources?.app?.syncInterval).toBe("15m");
    // The removed setting never comes back, on disk either.
    expect(persisted.sources?.web?.removedSetting).toBeUndefined();
  });

  test("a config of only since-removed keys strips to {} and boots — does not fail loud", async () => {
    // The strip and the fail-loud branches interact: a file that reduces to {}
    // after stripping must succeed (it's effectively an empty config), not trip
    // the boot guard.
    writeFileSync(path, JSON.stringify({ goneTopLevelKnob: true, alsoGone: { x: 1 } }));
    await store.load();
    expect(store.getStatus().ok).toBe(true);
    expect(store.get()).toEqual({});
  });

  test("the API mutation path stays strict — unknown keys are rejected, not stripped", async () => {
    // Lenience is load-only. An interactive PATCH adding an unrecognized key is
    // a typo and must fail, preserving the strict-schema safety net.
    await store.load();
    const res = await store.patch({ sources: { web: { removedSetting: true } } });
    expect(res.ok).toBe(false);
  });
});

describe("ConfigStore — patch / put", () => {
  beforeEach(async () => {
    await store.load();
  });

  test("patch merges and persists to disk", async () => {
    const res = await store.patch({ indexer: { cycleInterval: "10m" } });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.version).toBe(1);
      expect(res.changedPaths).toEqual(["/indexer/cycleInterval"]);
      expect(res.config.indexer?.cycleInterval).toBe("10m");
    }
    const persisted = JSON.parse(readFileSync(path, "utf-8"));
    expect(persisted.indexer.cycleInterval).toBe("10m");
  });

  test("patch rejects on schema error without touching disk", async () => {
    const res = await store.patch({ sources: { default: { syncInterval: "invalid" } } });
    expect(res.ok).toBe(false);
    expect(existsSync(path)).toBe(false); // file never created
  });

  test("null in patch deletes keys", async () => {
    await store.patch({ indexer: { cycleInterval: "10m" } });
    const res = await store.patch({ indexer: { cycleInterval: null } });
    expect(res.ok).toBe(true);
    expect(store.get().indexer).toEqual({});
  });

  test("put replaces wholesale", async () => {
    await store.patch({
      indexer: { cycleInterval: "10m" },
      search: { params: { rrfK: 60 } },
    });
    const res = await store.put({ search: { params: { rrfK: 42 } } });
    expect(res.ok).toBe(true);
    expect(store.get().indexer).toBeUndefined();
    expect(store.get().search?.params?.rrfK).toBe(42);
  });

  test("no-op patch returns changedPaths=[] and doesn't bump version", async () => {
    await store.patch({ indexer: { cycleInterval: "10m" } });
    const beforeVersion = store.getStatus().version;
    const res = await store.patch({ indexer: { cycleInterval: "10m" } });
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.changedPaths).toEqual([]);
    expect(store.getStatus().version).toBe(beforeVersion);
  });

  test("concurrent patches serialize (no lost update)", async () => {
    const results = await Promise.all([
      store.patch({ indexer: { cycleInterval: "15m" } }),
      store.patch({ search: { params: { rrfK: 42 } } }),
      store.patch({ indexer: { cycleInterval: "20m" } }),
    ]);
    expect(results.every((r) => r.ok)).toBe(true);
    const final = store.get();
    // The three patches applied in order, so the winning value is "20m".
    expect(final.indexer?.cycleInterval).toBe("20m");
    expect(final.search?.params?.rrfK).toBe(42);
    // File on disk matches in-memory state.
    const persisted = JSON.parse(readFileSync(path, "utf-8"));
    expect(persisted.indexer.cycleInterval).toBe("20m");
  });
});

describe("ConfigStore — listeners + file watcher", () => {
  beforeEach(async () => {
    await store.load();
  });

  test("listener fires on patch with changedPaths", async () => {
    let captured: string[] | null = null;
    store.onChange((_b, _a, paths) => {
      captured = paths;
    });
    await store.patch({ search: { params: { rrfK: 42 } } });
    expect(captured).toEqual(["/search/params/rrfK"]);
  });

  test("a commit listener hears each change as it takes effect, even while change listeners wait", async () => {
    let release!: () => void;
    const slow = new Promise<void>((resolve) => (release = resolve));
    store.onChange(() => slow);
    const heard: (string | undefined)[] = [];
    store.onChange((_b, after) => {
      heard.push(after.indexer?.cycleInterval);
    });
    const committed: (string | undefined)[] = [];
    store.onCommit((before, after, paths) => {
      expect(store.get()).toBe(after);
      expect(paths).toEqual(["/indexer/cycleInterval"]);
      committed.push(`${before.indexer?.cycleInterval}>${after.indexer?.cycleInterval}`);
    });
    const stop = store.onCommit(() => {
      throw new Error("a listener that throws");
    });
    await store.patch({ indexer: { cycleInterval: "15m" } });
    await store.patch({ indexer: { cycleInterval: "20m" } });
    expect(committed).toEqual(["undefined>15m", "15m>20m"]);
    expect(heard).toEqual([]);
    release();
    await vi.waitFor(() => expect(heard).toHaveLength(2));
    stop();
    await store.patch({ indexer: { cycleInterval: "25m" } });
    expect(committed).toHaveLength(3);
  });

  test("settled waits until every change listener has run for the changes made so far", async () => {
    let release!: () => void;
    const slow = new Promise<void>((resolve) => (release = resolve));
    const heard: string[] = [];
    store.onChange(async (_b, after) => {
      await slow;
      heard.push(after.indexer?.cycleInterval ?? "");
    });
    await store.patch({ indexer: { cycleInterval: "15m" } });
    let settled = false;
    const waiting = store.settled().then(() => (settled = true));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(settled).toBe(false);
    release();
    await waiting;
    expect(heard).toEqual(["15m"]);
    await store.settled();
  });

  test("listener unsubscribe stops receiving updates", async () => {
    let count = 0;
    const stop = store.onChange(() => {
      count += 1;
    });
    await store.patch({ indexer: { cycleInterval: "15m" } });
    stop();
    await store.patch({ indexer: { cycleInterval: "20m" } });
    expect(count).toBe(1);
  });

  test("external file edit triggers reload + listener", async () => {
    const authority = store.captureRevisionFence();
    let changed: string[] | null = null;
    store.onChange((_b, _a, paths) => {
      changed = paths;
    });
    await writeExternalCycleInterval("30m");
    expect(changed).toContain("/indexer/cycleInterval");
    expect(Atomics.load(new Int32Array(authority.buffer), 0)).not.toBe(authority.revision);
  });

  test("our own writes don't re-trigger listeners (hash-dedup)", async () => {
    let count = 0;
    store.onChange(() => {
      count += 1;
    });
    await store.patch({ indexer: { cycleInterval: "10m" } }); // count → 1 from patch
    // Give the file watcher a chance to fire on our own write and prove it's ignored.
    await wait(120);
    expect(count).toBe(1);
  });

  test("a watcher waits for async publication to commit before considering its own write", async () => {
    await writeExternalCycleInterval("5m");
    const beforeVersion = store.getStatus().version;
    let count = 0;
    store.onChange(() => {
      count += 1;
    });
    let published!: () => void;
    let release!: () => void;
    const publication = new Promise<void>((resolve) => {
      published = resolve;
    });
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    writing.afterPublish = async () => {
      published();
      await held;
    };
    const pending = store.patch({ indexer: { cycleInterval: "10m" } });
    try {
      await Promise.race([
        publication,
        pending.then(() => {
          throw new Error("Missing publication rendezvous");
        }),
      ]);
      await wait(120);
      expect(store.get().indexer?.cycleInterval).toBe("5m");
      expect(count).toBe(0);
      release();
      await pending;
      await wait(120);
      expect(store.get().indexer?.cycleInterval).toBe("10m");
      expect(store.getStatus().version).toBe(beforeVersion + 1);
      expect(count).toBe(1);
    } finally {
      writing.afterPublish = undefined;
      release();
      await pending;
    }
  });

  test("failed publication keeps memory and the next mutation's mutex usable", async () => {
    const before = store.get();
    const beforeVersion = store.getStatus().version;
    mkdirSync(path);
    await expect(store.patch({ indexer: { cycleInterval: "10m" } })).rejects.toThrow();
    expect(store.get()).toEqual(before);
    expect(store.getStatus().version).toBe(beforeVersion);
    expect(readdirSync(dir)).toEqual(["omnesis.json"]);
    rmSync(path, { recursive: true });
    expect((await store.patch({ indexer: { cycleInterval: "15m" } })).ok).toBe(true);
    expect(store.get().indexer?.cycleInterval).toBe("15m");
  });

  test("invalid external edit leaves config + sets lastError", async () => {
    await store.patch({ indexer: { cycleInterval: "30m" } });
    await writeExternalCycleInterval("45m");
    writeFileSync(path, "{ bogus");
    {
      const deadline = Date.now() + 2000;
      while (Date.now() < deadline && store.getStatus().ok) await wait(20);
    }
    expect(store.get().indexer?.cycleInterval).toBe("45m");
    expect(store.getStatus().ok).toBe(false);
    // A subsequent valid edit clears lastError.
    writeFileSync(path, JSON.stringify({ indexer: { cycleInterval: "60m" } }));
    {
      const deadline = Date.now() + 2000;
      while (Date.now() < deadline && store.get().indexer?.cycleInterval !== "60m") await wait(20);
    }
    expect(store.getStatus().ok).toBe(true);
    expect(store.get().indexer?.cycleInterval).toBe("60m");
  });
});

describe("speech-to-speech assignment mutations", () => {
  test("accepts only a declared actual OpenAI Live assignment without changing the agent", async () => {
    await store.load();
    expect(
      (
        await store.patch({
          inference: {
            backends: {
              cloud: { type: "http", url: "https://api.openai.com", apiKey: "fixture-key" },
            },
            assignments: { agent: "replay", "speech-to-speech": "cloud/gpt-live-1" },
          },
        })
      ).ok,
    ).toBe(true);
    expect(store.get().inference?.assignments?.agent).toBe("replay");
    expect(
      (await store.patch({ inference: { assignments: { "speech-to-speech": "cloud/gpt-4.1" } } }))
        .ok,
    ).toBe(false);
    expect(
      (await store.patch({ inference: { backends: { cloud: { url: "https://example.org" } } } }))
        .ok,
    ).toBe(false);
    expect(store.get().inference?.backends?.cloud?.url).toBe("https://api.openai.com");
    expect(
      (await store.patch({ inference: { assignments: { "speech-to-speech": null } } })).ok,
    ).toBe(true);
  });
});

describe("ConfigStore — settings kept across a downgrade", () => {
  // What a newer updater saves beside the config before an older release
  // takes it over: that release drops the keys it does not know on its next
  // config write.
  const saved = {
    release: "0.7.0",
    config: {
      agent: { noteAgent: false },
      brain: { excludedSources: ["codex"] },
      inference: { allowRemoteInference: false, transcriptionVocabulary: { enabled: false } },
      indexer: { cycleInterval: "5m" },
    },
  };

  test("boot restores what the older release dropped and keeps what was changed there", async () => {
    writeFileSync(`${path}.newer-settings`, JSON.stringify(saved));
    // The older release rewrote the file without the keys it did not know,
    // after the operator changed two settings it did.
    writeFileSync(
      path,
      JSON.stringify({
        inference: { allowRemoteInference: true },
        indexer: { cycleInterval: "15m" },
      }),
    );
    // The unit runner sets OMNESIS_LOG_LEVEL=warn; the restore line is info.
    setLogLevel(LogLevel.INFO);
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    store = new ConfigStore({ filePath: path, watchDebounceMs: 40, release: "0.7.0" });
    let lines: string;
    try {
      await store.load();
      lines = stderr.mock.calls.map(([chunk]) => String(chunk)).join("");
    } finally {
      stderr.mockRestore();
      setLogLevel(LogLevel.WARN);
    }

    const expected = {
      inference: { allowRemoteInference: true, transcriptionVocabulary: { enabled: false } },
      indexer: { cycleInterval: "15m" },
      agent: { noteAgent: false },
      brain: { excludedSources: ["codex"] },
    };
    expect(store.get()).toMatchObject(expected);
    expect(JSON.parse(readFileSync(path, "utf-8"))).toEqual(expected);
    if (process.platform === "win32")
      expect(inspectWindowsPrivatePathSync(path, "file").private).toBe(true);
    else expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(existsSync(`${path}.newer-settings`)).toBe(false);
    expect(lines).toContain(
      "Restored 3 setting(s) an older release had dropped from omnesis.json: " +
        "/agent, /brain, /inference/transcriptionVocabulary",
    );
    expect(lines).not.toContain("codex");
  });

  test("a saved copy that cannot be read is ignored with a warning, and the config loads as it is", async () => {
    writeFileSync(`${path}.newer-settings`, "{ truncated");
    writeFileSync(path, JSON.stringify({ indexer: { cycleInterval: "15m" } }));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    store = new ConfigStore({ filePath: path, watchDebounceMs: 40, release: "0.7.0" });
    let warned: string;
    try {
      await store.load();
      warned = warn.mock.calls.flat().join(" ");
    } finally {
      warn.mockRestore();
    }

    expect(store.get()).toEqual({ indexer: { cycleInterval: "15m" } });
    expect(readFileSync(`${path}.newer-settings`, "utf-8")).toBe("{ truncated");
    expect(warned).toMatch(/Ignoring .*omnesis\.json\.newer-settings: not valid JSON/);
  });
});

test("recording restore review survives legacy replacements and restart; only explicit false acknowledges review", async () => {
  await store.load();
  await store.patch({ inference: { recordings: { restoreReviewRequired: true } } });
  for (const apply of [
    () => store.put({ inference: { assignments: { transcriber: null } } }),
    () => store.patch({ inference: null }),
    () => store.update(() => ({ indexer: { cycleInterval: "10m" } })),
  ]) {
    expect((await apply()).ok).toBe(true);
    expect(store.get().inference?.recordings?.restoreReviewRequired).toBe(true);
    expect(store.get().inference?.entailment).toEqual({ promptStyle: "judge" });
  }
  const restarted = new ConfigStore({ filePath: path });
  try {
    await restarted.load();
    expect(restarted.get().inference?.recordings?.restoreReviewRequired).toBe(true);
  } finally {
    restarted.stop();
  }
  await store.patch({ inference: { recordings: { restoreReviewRequired: false } } });
  expect(store.get().inference?.recordings?.restoreReviewRequired).toBe(false);
});

test("review preservation does not repair invalid input shapes or mutate a caller's raw replacement", async () => {
  await store.load();
  await store.patch({ inference: { recordings: { restoreReviewRequired: true } } });
  for (const candidate of [
    null,
    [],
    7,
    { inference: null },
    { inference: [] },
    { inference: { recordings: null } },
    { inference: { recordings: [] } },
    { inference: { recordings: { restoreReviewRequired: "false" } } },
  ]) {
    expect((await store.put(candidate)).ok).toBe(false);
    expect(store.get().inference?.recordings?.restoreReviewRequired).toBe(true);
  }
  const candidate = { indexer: { cycleInterval: "10m" } };
  const before = structuredClone(candidate);
  expect((await store.put(candidate)).ok).toBe(true);
  expect(candidate).toEqual(before);
  expect(store.get().inference).toMatchObject({
    entailment: { promptStyle: "judge" },
    recordings: { restoreReviewRequired: true },
  });
});
