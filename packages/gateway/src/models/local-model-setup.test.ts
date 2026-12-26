// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, test, vi } from "vitest";
import { CATALOG, type AutoLocalRole } from "@omnesis/core";
import { LocalModelSetup, type LocalModelSetupDeps } from "./local-model-setup.js";

const GIB = 1024 ** 3;

function harness(saved: Partial<Record<AutoLocalRole, string | null>> = {}, memoryGb = 16) {
  const assignments = { ...saved };
  const installed = new Set<string>();
  const downloading = new Set<string>();
  const installs: string[] = [];
  const deps: LocalModelSetupDeps = {
    nativeOcr: vi.fn<LocalModelSetupDeps["nativeOcr"]>().mockResolvedValue(undefined),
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
  return {
    setup: new LocalModelSetup(deps),
    assignments,
    installed,
    downloading,
    installs,
    nativeOcr: vi.mocked(deps.nativeOcr),
  };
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

  test.each(["apple-vision", "tesseract"] as const)(
    "assigns the available %s runtime without a download and retries after unavailability",
    async (runtime) => {
      const h = harness({ transcriber: null });
      await h.setup.run();
      expect(h.setup.status().ocr?.state).toBe("unavailable");
      h.nativeOcr.mockResolvedValue(runtime);
      await h.setup.run();
      expect(h.assignments.ocr).toBe(runtime);
      expect(h.setup.status().ocr).toBeUndefined();
      expect(h.installs).toEqual([]);
    },
  );

  test.each([null, "custom/vision"])(
    "preserves an OCR choice of %s before or during setup",
    async (ocr) => {
      const existing = harness({ ocr });
      await existing.setup.run();
      expect(existing.nativeOcr).not.toHaveBeenCalled();
      expect(existing.assignments.ocr).toBe(ocr);
      const h = harness({ transcriber: null });
      h.nativeOcr.mockImplementation(async () => {
        h.assignments.ocr = ocr;
        return "apple-vision";
      });
      await h.setup.run();
      expect(h.assignments.ocr).toBe(ocr);
    },
  );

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
