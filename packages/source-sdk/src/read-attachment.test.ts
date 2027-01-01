// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, test, vi } from "vitest";
import { readAttachmentWithPicture, withDescribedPictures } from "./read-attachment.js";
import { fakePictures } from "./testing/index.js";
import type { ExtractionResult } from "@omnesis/core";
import type { DocumentInput } from "@omnesis/types";

const attachment = {
  externalId: "msg-1/att/abcd",
  data: new Uint8Array([1, 2, 3]),
  mimeType: "image/jpeg",
  maxTextLength: 500,
};
const answering = (result: ExtractionResult | null) => vi.fn(() => Promise.resolve(result));

describe("readAttachmentWithPicture", () => {
  test("without somewhere to hand pictures, it is the extraction alone", async () => {
    const extractAttachment = answering({ text: "", truncated: false, noText: true });
    expect(await readAttachmentWithPicture({ extractAttachment }, attachment)).toEqual({
      result: { text: "", truncated: false, noText: true },
      describe: false,
    });
    expect(extractAttachment).toHaveBeenCalledWith(attachment.data, "image/jpeg", {
      maxTextLength: 500,
    });
  });

  test("a file with no picture to show is read the same way and not handed over", async () => {
    const pictures = fakePictures();
    const extractAttachment = answering({ text: "Agenda", truncated: false });
    const note = { ...attachment, mimeType: "text/plain" };
    expect(await readAttachmentWithPicture({ extractAttachment, pictures }, note)).toEqual({
      result: { text: "Agenda", truncated: false },
      describe: false,
    });
    expect(extractAttachment).toHaveBeenCalledWith(note.data, "text/plain", {
      maxTextLength: 500,
    });
    expect(pictures.considered).toEqual([]);
  });

  test("a PDF is read, then handed over with what reading it came to", async () => {
    const pictures = fakePictures();
    const pdf = { ...attachment, mimeType: "application/pdf" };
    const scan = { ...pdf, externalId: "msg-1/att/scan" };
    const text: ExtractionResult = { text: "Agenda", truncated: false };
    const noText: ExtractionResult = { text: "", truncated: false, noText: true };
    expect(
      await readAttachmentWithPicture({ extractAttachment: answering(text), pictures }, pdf),
    ).toEqual({ result: text, describe: false });
    expect(
      await readAttachmentWithPicture({ extractAttachment: answering(noText), pictures }, scan),
    ).toEqual({ result: noText, describe: true });
    expect(pictures.considered.map(({ externalId, read }) => [externalId, read])).toEqual([
      [pdf.externalId, "text"],
      [scan.externalId, "no-text"],
    ]);
  });

  test("no text is looked for in a video, and it counts as read", async () => {
    const pictures = fakePictures();
    const extractAttachment = answering(null);
    const video = { ...attachment, mimeType: "video/mp4" };
    expect(await readAttachmentWithPicture({ extractAttachment, pictures }, video)).toEqual({
      result: { text: "", truncated: false, noText: true },
      describe: true,
    });
    expect(extractAttachment).not.toHaveBeenCalled();
    // Without somewhere to hand it, a video is what it always was.
    expect(await readAttachmentWithPicture({ extractAttachment }, video)).toEqual({
      result: null,
      describe: false,
    });
  });

  test.each([
    ["text", { text: "Platform 4", truncated: false }, "text", false],
    ["no text", { text: "", truncated: false, noText: true }, "no-text", true],
    ["nothing to read with", { text: "", truncated: false, noExtractor: true }, "failed", true],
    ["a failure", null, "failed", true],
  ] as const)("a picture that gave %s", async (_name, answer, read, describe) => {
    const pictures = fakePictures();
    const got = await readAttachmentWithPicture(
      { extractAttachment: answering(answer), pictures },
      { ...attachment, inline: true },
    );
    expect(got.describe).toBe(describe);
    // Nothing configured says nothing of whether the picture holds text, and
    // to a source it is a read that gave nothing.
    expect(got.result).toEqual(answer && "noExtractor" in answer ? null : answer);
    expect(pictures.considered).toEqual([
      {
        externalId: attachment.externalId,
        data: attachment.data,
        mimeType: "image/jpeg",
        inline: true,
        read,
      },
    ]);
  });

  test("an extractor that throws leaves the picture unconsidered", async () => {
    const pictures = fakePictures();
    const extractAttachment = () => Promise.reject(new Error("offline"));
    await expect(
      readAttachmentWithPicture({ extractAttachment, pictures }, attachment),
    ).rejects.toThrow("offline");
    expect(pictures.considered).toEqual([]);
  });
});

describe("withDescribedPictures", () => {
  const doc = (externalId: string, content: string) => ({ externalId, content }) as DocumentInput;

  test("text wins over a description with its id, and twins are described once", () => {
    const text = doc("a", "text");
    const described = doc("b", "described");
    expect(
      withDescribedPictures([text], [doc("a", "described"), described, doc("b", "again")]),
    ).toEqual([text, described]);
  });
});
