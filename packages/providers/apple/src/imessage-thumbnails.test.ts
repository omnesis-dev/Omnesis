// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { existsSync, mkdtempSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
  MAX_PHOTO_BYTES,
  ThumbnailTimeoutError,
  renderIMessageThumbnail,
  thumbnailKind,
  type ThumbnailCommandRunner,
} from "./imessage-thumbnails.js";
import type { RenderedDocumentPreview } from "@omnesis/source-sdk";

const COPY: RenderedDocumentPreview = {
  contentType: "image/jpeg",
  width: 768,
  height: 576,
  capturedAt: "2026-03-04T08:13:00.000Z",
  bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]),
};

/** The host's renderer: records what it is handed and answers with one copy. */
function hostRenderer(answer: RenderedDocumentPreview | null | Error = COPY) {
  const handed: { data: string; mimeType: string }[] = [];
  return {
    handed,
    render: (data: Uint8Array, mimeType: string) => {
      handed.push({ data: Buffer.from(data).toString(), mimeType });
      return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
    },
  };
}

/** Stands in for qlmanage, which writes a PNG into its `-o` directory. */
function fakeQuickLook() {
  const calls: { command: string; args: string[]; timeoutMs: number }[] = [];
  const run: ThumbnailCommandRunner = async (command, args, { timeoutMs }) => {
    calls.push({ command, args, timeoutMs });
    const dir = args[args.indexOf("-o") + 1]!;
    await writeFile(join(dir, `${args.at(-1)!.split("/").pop()}.png`), "still");
  };
  return { run, calls };
}

describe("renderIMessageThumbnail", () => {
  let scratch: string;
  beforeEach(() => {
    scratch = mkdtempSync(join(tmpdir(), "omnesis-thumb-"));
  });
  afterEach(() => rmSync(scratch, { recursive: true, force: true }));

  test("hands a photo's own bytes to the host and runs no tool", async () => {
    const photo = join(scratch, "IMG_0001.HEIC");
    writeFileSync(photo, "photo");
    const host = hostRenderer();
    const { run, calls } = fakeQuickLook();
    expect(
      await renderIMessageThumbnail(photo, "image/heic", host.render, { run, platform: "darwin" }),
    ).toEqual(COPY);
    expect(host.handed).toEqual([{ data: "photo", mimeType: "image/heic" }]);
    expect(calls).toHaveLength(0);
  });

  test.each([
    ["video/quicktime", "/Users/maya/Library/clip.MOV"],
    ["application/pdf", "/Users/maya/Library/menu.pdf"],
  ])("renders a %s with qlmanage first, at the size of the copy", async (mimeType, file) => {
    const host = hostRenderer();
    const { run, calls } = fakeQuickLook();
    expect(
      await renderIMessageThumbnail(file, mimeType, host.render, { run, platform: "darwin" }),
    ).toEqual(COPY);
    expect(host.handed).toEqual([{ data: "still", mimeType: "image/png" }]);
    const dir = calls[0]!.args[calls[0]!.args.indexOf("-o") + 1]!;
    expect(calls).toEqual([
      { command: "qlmanage", args: ["-t", "-s", "768", "-o", dir, file], timeoutMs: 20_000 },
    ]);
    // The temporary directory is private, and gone once the still is read back.
    expect(dir.startsWith(tmpdir())).toBe(true);
    expect(existsSync(dir)).toBe(false);
  });

  test("a photo that is missing or too large to read gives none", async () => {
    const huge = join(scratch, "huge.tiff");
    writeFileSync(huge, "");
    truncateSync(huge, MAX_PHOTO_BYTES + 1);
    const host = hostRenderer();
    for (const file of [join(scratch, "offloaded.jpg"), huge]) {
      expect(
        await renderIMessageThumbnail(file, "image/jpeg", host.render, { platform: "darwin" }),
      ).toBeNull();
    }
    expect(host.handed).toHaveLength(0);
  });

  test("a picture the host cannot decode gives none; one it may read later throws", async () => {
    const photo = join(scratch, "photo.jpg");
    writeFileSync(photo, "photo");
    const render = (answer: null | Error) =>
      renderIMessageThumbnail(photo, "image/jpeg", hostRenderer(answer).render, {
        platform: "darwin",
      });
    expect(await render(null)).toBeNull();
    await expect(render(new Error("out of time"))).rejects.toThrow("out of time");
  });

  test("a tool that fails or writes nothing gives none; one that times out throws", async () => {
    const attempt = (run: ThumbnailCommandRunner) =>
      renderIMessageThumbnail("/tmp/clip.mov", "video/mp4", hostRenderer().render, {
        run,
        platform: "darwin",
        timeoutMs: 50,
      });
    expect(await attempt(() => Promise.reject(new Error("no generator")))).toBeNull();
    expect(await attempt(() => Promise.resolve())).toBeNull();
    await expect(
      attempt((command, _args, { timeoutMs }) =>
        Promise.reject(new ThumbnailTimeoutError(command, timeoutMs)),
      ),
    ).rejects.toBeInstanceOf(ThumbnailTimeoutError);
  });

  test("runs nothing off macOS or for a type with no thumbnail", async () => {
    const host = hostRenderer();
    const { run, calls } = fakeQuickLook();
    for (const [mimeType, platform] of [
      ["image/jpeg", "linux"],
      ["text/plain", "darwin"],
    ] as const) {
      expect(
        await renderIMessageThumbnail("/tmp/file", mimeType, host.render, { run, platform }),
      ).toBeNull();
    }
    expect([...calls, ...host.handed]).toHaveLength(0);
  });
});

describe("thumbnailKind", () => {
  test("names photos, videos and PDFs only", () => {
    expect(thumbnailKind("image/heic")).toBe("image");
    expect(thumbnailKind("video/quicktime")).toBe("video");
    expect(thumbnailKind("application/pdf; charset=binary")).toBe("pdf");
    expect(thumbnailKind("audio/x-caf")).toBeNull();
  });
});
