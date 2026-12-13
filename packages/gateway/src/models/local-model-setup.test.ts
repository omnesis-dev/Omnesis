// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, test } from "vitest";
import { CATALOG, type AutoLocalRole } from "@omnesis/core";
import { LocalModelSetup, type LocalModelSetupDeps } from "./local-model-setup.js";

const GIB = 1024 ** 3;

function harness(saved: Partial<Record<AutoLocalRole, string | null>> = {}, memoryGb = 16) {
  const assignments = { ...saved };
  const installed = new Set<string>();
  const downloading = new Set<string>();
  const installs: string[] = [];
  const deps: LocalModelSetupDeps = {
    assignment: (role) => assignments[role],
    assignIfUnassigned: (role, value) => {
      if (assignments[role] !== undefined) return Promise.resolve(false);
      assignments[role] = value;
      return Promise.resolve(true);
    },
    resources: () => ({
      totalMemoryBytes: memoryGb * GIB,
      freeDiskBytes: 200 * GIB,
      appleSilicon: true,
    }),
    catalog: () => CATALOG,
    isInstalled: (id) => installed.has(id),
    isDownloading: (id) => downloading.has(id),
    install: (id) => {
      installs.push(id);
      downloading.add(id);
    },
  };
  return { setup: new LocalModelSetup(deps), assignments, installed, downloading, installs };
}

describe("automatic private models", () => {
  test("an unassigned role downloads the sized model in the background, then uses it", async () => {
    const h = harness();
    await h.setup.run();
    expect(h.installs).toEqual(["whisper-large-v3-turbo"]);
    expect(h.setup.status().transcriber).toMatchObject({
      state: "downloading",
      modelId: "whisper-large-v3-turbo",
      sizeBytes: expect.any(Number),
    });
    expect(h.setup.status().ocr).toEqual({
      state: "unavailable",
      reason: "No private model can do this on this computer yet.",
    });
    expect(h.assignments.transcriber).toBeUndefined();

    h.setup.onDownloadEvent({
      kind: "completed",
      downloadId: "d1",
      modelId: "whisper-large-v3-turbo",
      manifest: {
        id: "whisper-large-v3-turbo",
        filename: "f",
        sizeBytes: 1,
        sha256: "x",
        downloadedAt: "",
        downloadedFrom: "",
      },
    });
    await Promise.resolve();
    expect(h.assignments.transcriber).toBe("local/whisper-large-v3-turbo");
    expect(h.setup.status().transcriber).toBeUndefined();
  });

  test("an 8 GB Mac sets up the smaller model", async () => {
    const h = harness({}, 8);
    await h.setup.run();
    expect(h.installs).toEqual(["whisper-small"]);
  });

  test("never overrides a role the owner turned off or chose a model for", async () => {
    for (const saved of [null, "remote/fictional-voice"]) {
      const h = harness({ transcriber: saved });
      await h.setup.run();
      expect(h.installs).toEqual([]);
      expect(h.assignments.transcriber).toBe(saved);
      expect(h.setup.status().transcriber).toBeUndefined();
      expect(h.setup.plannedModelIds().size).toBe(0);
    }
  });

  test("a choice the owner makes while the download runs is kept when it completes", async () => {
    const h = harness();
    await h.setup.run();
    h.assignments.transcriber = null;
    h.setup.onDownloadEvent({
      kind: "completed",
      downloadId: "d1",
      modelId: "whisper-large-v3-turbo",
      manifest: {
        id: "whisper-large-v3-turbo",
        filename: "f",
        sizeBytes: 1,
        sha256: "x",
        downloadedAt: "",
        downloadedFrom: "",
      },
    });
    await Promise.resolve();
    expect(h.assignments.transcriber).toBeNull();
  });

  test("an installed model is used at once, and a failed download is retried by the next pass", async () => {
    const installedAlready = harness();
    installedAlready.installed.add("whisper-large-v3-turbo");
    await installedAlready.setup.run();
    expect(installedAlready.installs).toEqual([]);
    expect(installedAlready.assignments.transcriber).toBe("local/whisper-large-v3-turbo");

    const h = harness();
    await h.setup.run();
    h.downloading.clear();
    h.setup.onDownloadEvent({
      kind: "failed",
      downloadId: "d1",
      modelId: "whisper-large-v3-turbo",
      code: "network",
      message: "offline",
    });
    expect(h.setup.status().transcriber).toMatchObject({ state: "failed" });
    await h.setup.run();
    expect(h.installs).toEqual(["whisper-large-v3-turbo", "whisper-large-v3-turbo"]);
    expect(h.setup.status().transcriber).toMatchObject({ state: "downloading" });
  });

  test("keeps the partial download of every planned model", () => {
    expect([...harness().setup.plannedModelIds()]).toEqual(["whisper-large-v3-turbo"]);
  });
});
