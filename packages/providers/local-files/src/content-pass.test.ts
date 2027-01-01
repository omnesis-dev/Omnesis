// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { fakeSourceHost } from "@omnesis/source-sdk/testing";
import { ProviderId, SourceId, SyncError } from "@omnesis/types";
import definition from "./index.js";
import type { AttachmentExtractFn } from "@omnesis/core";
import type { SyncCursor } from "@omnesis/source-sdk";
import type { DocumentInput } from "@omnesis/types";

describe("local-files, a resync limited to PDFs", () => {
  const signal = new AbortController().signal;
  const options = { content: "pdfs", signal } as const;
  let tmpDir: string;
  let root: string;
  let roots: string[];
  let clock: number;

  beforeEach(() => {
    const base = process.platform === "win32" ? homedir() : tmpdir();
    tmpDir = realpathSync(mkdtempSync(join(base, "local-files-pass-")));
    root = join(tmpDir, "Docs");
    mkdirSync(root);
    roots = [root];
    clock = 1_700_000_000;
  });
  afterEach(() => rmSync(tmpDir, { recursive: true, force: true }));

  function write(name: string, content: string): void {
    writeFileSync(join(root, name), content);
    clock += 10;
    utimesSync(join(root, name), clock, clock);
  }
  function create(extractAttachment?: AttachmentExtractFn) {
    return definition.create!({
      accountId: "host",
      sourceId: SourceId("local-files:host"),
      providerId: ProviderId("local-files:host"),
      config: { roots, exclude: [] },
      host: fakeSourceHost({
        stateDir: join(tmpDir, "state"),
        ...(extractAttachment ? { extractAttachment } : {}),
      }),
    });
  }
  const asText: AttachmentExtractFn = async (data) => ({
    text: new TextDecoder().decode(data),
    truncated: false,
  });
  const noText: AttachmentExtractFn = async () => ({ text: "", truncated: false, noText: true });
  const titles = (docs: readonly DocumentInput[]) => docs.map((d) => d.title);

  test("reads PDFs alone, and the next sync neither drops nor repeats what it added", async () => {
    write("lease.pdf", "Invented lease for a garden plot");
    write("notes.txt", "A fictional note about nothing in particular.");
    write("minutes.docx", "Invented minutes");
    // The first sync could not read any of them but the note.
    const first = await (await create(noText)).sync(null);
    expect(titles(first.documents)).toEqual(["notes.txt"]);

    const extract = vi.fn(asText);
    const instance = await create(extract);
    const page = await instance.syncContent!(null, options);
    expect(extract.mock.calls.map(([, mimeType]) => mimeType)).toEqual(["application/pdf"]);
    expect(page).toMatchObject({ hasMore: false, seen: 1, failed: 0 });
    expect(titles(page.documents)).toEqual(["lease.pdf"]);
    const [lease] = page.documents;
    expect(lease!.partitionKey).toBeDefined();

    const next = await instance.sync(first.cursor);
    expect(next.documents).toEqual([]);
    expect(next.presentExternalIds).toContain(lease!.externalId);

    // It is the document an ordinary read of the same file gives.
    utimesSync(join(root, "lease.pdf"), clock + 100, clock + 100);
    const touched = await instance.sync(next.cursor);
    expect(touched.documents.map((d) => d.externalId)).toEqual([lease!.externalId]);
    expect(touched.documents[0]!.contentHash).toBe(lease!.contentHash);
  });

  test("a PDF that went, moved or changed since the last sync is left to the next one", async () => {
    for (const name of ["gone", "moved", "changed", "kept"])
      write(`${name}.pdf`, `Text of ${name}`);
    const instance = await create(asText);
    await instance.sync(null);
    unlinkSync(join(root, "gone.pdf"));
    renameSync(join(root, "moved.pdf"), join(root, "elsewhere.pdf"));
    write("changed.pdf", "Another text altogether");
    const page = await instance.syncContent!(null, options);
    expect(titles(page.documents)).toEqual(["kept.pdf"]);
    expect(page).toMatchObject({ seen: 1, failed: 0 });
  });

  test("counts a PDF that cannot be read, and stops where it is when the reader is away", async () => {
    write("lease.pdf", "Invented lease");
    await (await create(asText)).sync(null);
    const failing = await create(async () => null);
    expect(await failing.syncContent!(null, options)).toMatchObject({
      documents: [],
      hasMore: false,
      seen: 1,
      failed: 1,
    });
    const away = await create(() => Promise.reject(new SyncError("transient", "restarting")));
    await expect(away.syncContent!(null, options)).rejects.toThrow("restarting");
  });

  test("owes the PDFs of a folder that cannot be read until it can", async () => {
    const drive = join(tmpDir, "Drive");
    mkdirSync(drive);
    roots = [root, drive];
    write("lease.pdf", "Invented lease");
    write("../Drive/plan.pdf", "Invented plan");
    write("minutes.pdf", "Invented minutes");
    const instance = await create(asText);
    await instance.sync(null);
    renameSync(drive, `${drive}-away`);

    const first = await instance.syncContent!(null, options);
    expect(titles(first.documents)).toEqual(["minutes.pdf", "lease.pdf"]);
    expect(first.hasMore).toBe(true);
    const cursor = JSON.parse(JSON.stringify(first.cursor)) as SyncCursor;
    // The runner tries a page that throws again, and then calls the pass failed.
    await expect(instance.syncContent!(cursor, options)).rejects.toThrow("Cannot read the PDFs");
    await expect((await create(asText)).syncContent!(cursor, options)).rejects.toThrow(SyncError);

    renameSync(`${drive}-away`, drive);
    const last = await instance.syncContent!(cursor, options);
    expect(titles(last.documents)).toEqual(["plan.pdf"]);
    expect(last).toMatchObject({ hasMore: false, seen: 1 });
  });

  test.skipIf(process.platform === "win32")(
    "owes a folder reached through a link until the link resolves again",
    async () => {
      const drive = join(tmpDir, "Drive");
      const link = join(tmpDir, "Linked");
      mkdirSync(drive);
      symlinkSync(drive, link);
      roots = [root, link];
      write("../Drive/plan.pdf", "Invented plan");
      await (await create(asText)).sync(null);
      renameSync(drive, `${drive}-away`);

      const away = await create(asText);
      const first = await away.syncContent!(null, options);
      expect(first).toMatchObject({ documents: [], hasMore: true });
      const cursor = JSON.parse(JSON.stringify(first.cursor)) as SyncCursor;
      await expect(away.syncContent!(cursor, options)).rejects.toThrow("Cannot read the PDFs");

      renameSync(`${drive}-away`, drive);
      const last = await (await create(asText)).syncContent!(cursor, options);
      expect(titles(last.documents)).toEqual(["plan.pdf"]);
      expect(last.hasMore).toBe(false);
    },
  );

  test("goes on from the saved position after a restart, last modified first", async () => {
    for (let i = 0; i < 13; i++) write(`plan-${i}.pdf`, `Plan ${i}`);
    await (await create(asText)).sync(null);
    const read: string[] = [];
    let cursor: SyncCursor | null = null;
    for (let calls = 0; calls < 5; calls++) {
      const page = await (await create(asText)).syncContent!(cursor, options);
      read.push(...titles(page.documents));
      cursor = JSON.parse(JSON.stringify(page.cursor)) as SyncCursor;
      if (!page.hasMore) break;
    }
    expect(read).toEqual(Array.from({ length: 13 }, (_, i) => `plan-${12 - i}.pdf`));
  });

  test("offers PDFs and pictures, and reads nothing without a text reader", async () => {
    expect(definition.contentPasses).toEqual([{ content: "pictures" }, { content: "pdfs" }]);
    write("lease.pdf", "Invented lease");
    const instance = await create();
    await instance.sync(null);
    expect(await instance.syncContent!(null, options)).toMatchObject({ documents: [], seen: 0 });
  });
});
