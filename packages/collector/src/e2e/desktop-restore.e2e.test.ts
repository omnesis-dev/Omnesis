// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, describe, expect, test } from "vitest";
import { CAPABILITY_ROLES } from "@omnesis/core";
import { DesktopRuntimeFixture } from "./desktop-runtime-fixture.js";
import { seedRestoreHistory, restoredWorkState } from "./desktop-restore-data-fixture.js";
import { waitForCondition } from "./multi-collector-harness.js";
import { startOpenAiServer, type OpenAiServerHandle } from "./brain-bench/openai-server.js";
import {
  addRestoreMaildirSource,
  applyRestoreArchive,
  downloadRestoreArchive,
  prepareRestoreProof,
  tamperRestoreArchive,
  proofAuthority,
} from "./desktop-restore-fixture.js";

/** Actual source-distribution crypto/services/daemon/HTTP; native macOS EX and Keychain ACL proof is separate. */
describe.skipIf(process.platform !== "linux").each(["darwin", "linux"] as const)(
  "encrypted desktop backup restore composition, by the rules of %s",
  (system) => {
    let source: DesktopRuntimeFixture | undefined;
    let target: DesktopRuntimeFixture | undefined;
    let model: OpenAiServerHandle | undefined;
    let modelCalls = 0;
    afterAll(async () => {
      try {
        await target?.close();
      } finally {
        try {
          await source?.close();
        } finally {
          await model?.close();
        }
      }
    }, 180_000);

    test("actual archive import preserves target authority and completes only after explicit protected reconnect without model calls", async () => {
      model = await startOpenAiServer({
        modelId: "restore-fixture",
        respond: () => {
          modelCalls++;
          return { kind: "text", text: "No model call is expected during restore." };
        },
      });
      source = await DesktopRuntimeFixture.create({ system });
      target = await DesktopRuntimeFixture.create({ scriptedAgent: model, system });
      expect(await source.command("connect")).toMatchObject({ encrypted: true });
      expect(await target.command("connect")).toMatchObject({ encrypted: true });
      const originalIdentity = await target.request("/whoami");
      const originalConfig = (await target.request("/admin/config")) as {
        config: { inference: { assignments: { agent?: string | null } } };
      };
      expect(originalConfig.config.inference.assignments.agent).toBe("scripted/restore-fixture");
      // Filed one minute before an earlier midnight, as a run crossing midnight does: the note
      // must be read back on the day it was filed, not on the gateway's current day.
      const { day: noteDay } = (await source.request("/notes", {
        method: "POST",
        body: {
          text: "Fictional archive recovery comet marker.",
          surface: "cli",
          capturedAt: "2026-01-02T23:59:00.000Z",
          capturedTimeZoneId: "UTC",
          capturedUtcOffsetSeconds: 0,
        },
      })) as { day: string };
      expect(noteDay).toBe("2026-01-02");
      await waitForCondition(
        async () => {
          const status = (await source!.request("/status")) as { documents: { total: number } };
          return status.documents.total > 0;
        },
        60_000,
        "the source note enters its real encrypted store",
      );
      const sourceId = await addRestoreMaildirSource(source);
      const enabledSources = (await source.request("/admin/sources")) as {
        items: Array<{ id: string; enabled: boolean }>;
      };
      expect(enabledSources.items.find((source) => source.id === sourceId)).toMatchObject({
        enabled: true,
      });
      expect(await source.command("stop")).toMatchObject({ phase: "waiting" });
      await seedRestoreHistory(source, sourceId);
      expect(await source.command("connect")).toMatchObject({ encrypted: true });
      expect(await source.request("/agent/conversations/restore_history")).toMatchObject({
        title: "Fictional archived chat",
      });
      const targetSourceId = await addRestoreMaildirSource(target, {
        messageText: "Invented destination-only violet marker.",
      });
      const targetSearch = async () =>
        JSON.stringify(
          await target!.request("/search", {
            method: "POST",
            body: { text: "violet marker", limit: 20 },
          }),
        );
      await waitForCondition(
        async () => (await targetSearch()).includes("Invented destination-only violet marker."),
        30_000,
        "the populated destination has its own searchable source document",
      );
      const proof = await prepareRestoreProof(source);
      // The exact saved credential must authorize its own source before target rejection means anything.
      expect(await proofAuthority(source, proof)).toEqual({ status: 200 });
      await source.request("/admin/backup", { method: "POST", body: { includeIndex: false } });
      await waitForCondition(
        async () => {
          const status = (await source!.request("/admin/backup/status")) as {
            running: boolean;
            lastResult?: { ok: boolean };
          };
          if (!status.running && status.lastResult?.ok === false)
            throw new Error("The real source backup failed");
          return !status.running && status.lastResult?.ok === true;
        },
        90_000,
        "the actual encrypted backup completes",
      );
      const catalog = (await source.request("/admin/artifacts?kind=backup")) as {
        items: Array<{ id: string; encrypted: boolean }>;
      };
      expect(catalog.items).toHaveLength(1);
      expect(catalog.items[0]?.encrypted).toBe(true);
      const archive = await downloadRestoreArchive(source, catalog.items[0]!.id);
      const tampered = await tamperRestoreArchive(source, archive);
      const truncated = join(source.root, "truncated-backup.tar");
      const originalArchive = await readFile(archive);
      await writeFile(
        truncated,
        originalArchive.subarray(0, Math.floor(originalArchive.length / 2)),
        {
          mode: 0o600,
          flag: "wx",
        },
      );
      expect(await source.command("stop")).toMatchObject({ phase: "waiting" });
      expect(await applyRestoreArchive(target, truncated, proof, { tampered: true })).toEqual({
        tamperRefused: true,
      });
      expect(await targetSearch()).toContain("Invented destination-only violet marker.");
      expect(await applyRestoreArchive(target, tampered, proof, { tampered: true })).toEqual({
        tamperRefused: true,
      });
      expect(await target.request("/whoami")).toEqual(originalIdentity);
      expect(await proofAuthority(target, proof)).toEqual({ status: 401 });
      expect(await targetSearch()).toContain("Invented destination-only violet marker.");
      expect(await target.request("/admin/config")).toMatchObject({
        config: { inference: { assignments: { agent: "scripted/restore-fixture" } } },
      });
      expect(modelCalls).toBe(0);
      expect(await applyRestoreArchive(target, archive, proof)).toMatchObject({
        status: "committed",
        phase: "committed",
        runtimeStopped: true,
        modelRolesPaused: true,
        automaticDeletionPaused: true,
      });
      const pending = await target.command("restoreStatus");
      expect(pending).toMatchObject({ status: "pending" });
      // This literal production connect must perform real health/identity/schema/data checks.
      expect(await target.command("connect")).toMatchObject({ encrypted: true });
      expect(await target.command("restoreStatus")).toMatchObject({ status: "complete" });
      expect(await target.request("/health")).toMatchObject({ status: "ok" });
      expect(await target.request("/whoami")).toMatchObject({
        storageProtection: { version: 1, atRest: "encrypted" },
      });
      expect(await target.request("/whoami")).toEqual(originalIdentity);
      expect(await proofAuthority(target, proof)).toEqual({ status: 401 });
      const config = (await target.request("/admin/config")) as {
        config: {
          inference: { assignments: Record<string, unknown>; backends: Record<string, unknown> };
          gateway?: { storage?: { retention?: unknown[] } };
          activityRetention?: { maxAge?: string };
        };
      };
      for (const role of CAPABILITY_ROLES)
        expect(config.config.inference.assignments[role]).toBeNull();
      expect(config.config.inference.backends.scripted).toBeDefined();
      // These defaults prove post-restore readiness invariants; populated-rule transitions have unit coverage.
      expect(config.config.gateway?.storage?.retention ?? []).toEqual([]);
      expect(config.config.activityRetention?.maxAge).toBeUndefined();
      const sources = (await target.request("/admin/sources")) as {
        items: Array<{ id: string; enabled: boolean }>;
      };
      expect(sources.items.find((source) => source.id === sourceId)).toMatchObject({
        enabled: false,
      });
      expect(sources.items.every((source) => source.enabled === false)).toBe(true);
      expect(sources.items.some((source) => source.id === targetSourceId)).toBe(false);
      expect(await target.request("/status")).toMatchObject({
        lab: { brain: false, tasks: false, watches: false },
      });
      const notes = await target.request(`/notes?day=${noteDay}`);
      expect(JSON.stringify(notes)).toContain("Fictional archive recovery comet marker.");
      expect(await targetSearch()).not.toContain("Invented destination-only violet marker.");
      await waitForCondition(
        async () => {
          const found = await target!.request("/search", {
            method: "POST",
            body: { text: "comet marker", limit: 20 },
          });
          return JSON.stringify(found).includes("Fictional archive recovery comet marker.");
        },
        45_000,
        "restored note is returned by the actual search pipeline",
      );
      expect(await target.request("/agent/conversations/restore_history")).toMatchObject({
        title: "Fictional archived chat",
        messages: [
          { role: "user", parts: [{ kind: "text", text: "Invented restored chat marker." }] },
        ],
      });
      expect(JSON.stringify(await target.request("/agent/conversations"))).toContain(
        "restore_history",
      );
      expect(JSON.stringify(await target.request("/admin/instructions"))).toContain(
        "Invented restored memory marker.",
      );
      const restoredSamples = JSON.stringify(
        await target.request("/analytics/sql", {
          method: "POST",
          body: { sql: "SELECT id,amount FROM restore_samples" },
        }),
      );
      expect(restoredSamples).toContain("archive-sample");
      expect(restoredSamples).toContain("42.5");
      const review = (await target.request("/admin/recordings/restore-review")) as {
        version: string;
        reviewRequired: boolean;
        hasPendingChunks: boolean;
      };
      expect(review).toMatchObject({ reviewRequired: true, hasPendingChunks: true });
      await expect(
        target.request("/admin/recordings/restore-review/resume", {
          method: "POST",
          body: { version: review.version },
        }),
      ).rejects.toThrow(/answered 409/);
      expect(await target.request("/admin/recordings/restore-review")).toMatchObject({
        reviewRequired: true,
      });
      expect(modelCalls).toBe(0);
      expect(await target.command("stop")).toMatchObject({ phase: "waiting" });
      expect(await restoredWorkState(target, true)).toEqual({
        definition: "paused",
        active: 0,
        timers: 0,
        recordingAudioIntact: true,
      });
      expect(await target.plaintextFiles("Fictional archive recovery comet marker.")).toEqual([]);
      expect(await target.plaintextFiles("Invented restored chat marker.")).toEqual([]);
      expect(await target.plaintextFiles("Invented restored memory marker.")).toEqual([]);
      expect(await target.command("connect")).toMatchObject({ encrypted: true });
      const completed = (await target.request("/admin/recordings/restore-review")) as {
        version: string;
      };
      expect(
        await target.request("/admin/recordings/restore-review/resume", {
          method: "POST",
          body: { version: completed.version },
        }),
      ).toMatchObject({ reviewRequired: false, hasPendingChunks: false });
      expect(modelCalls).toBe(0);
    }, 360_000);
  },
);
