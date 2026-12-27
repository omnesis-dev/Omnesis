// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, it, vi } from "vitest";
import { postImageText } from "./post-image.js";
import { checkPage, Refused, type ReadPublic } from "./public.js";
import { enrichShareLink } from "./index.js";

const post = new URL("https://www.instagram.com/p/sample/");
const cdn = "scontent-example-1.cdninstagram.com";
const image =
  "https://" +
  cdn +
  "/v/t51.123-10/1_2_3_n.jpg?_nc_ht=" +
  cdn +
  "&oh=" +
  "x".repeat(50) +
  "&oe=abcde123&efg=fixture%3D%3D";
const jpeg = Buffer.from([255, 216, 255, ...Array<number>(16).fill(0)]);
const signal = new AbortController().signal;
const ocr = () => Promise.resolve({ text: "Open workshop" });
function photo(bytes = jpeg) {
  return vi.fn<ReadPublic>((url, limits) => {
    limits.check?.(url);
    return Promise.resolve({ url, type: "image/jpeg", body: bytes });
  });
}

it("returns only recognized text for a verified post thumbnail, with no signature, pixels or redirect", async () => {
  expect(() => checkPage(new URL(image))).toThrow(Refused);
  const read = photo();
  const media = vi.fn(() =>
    Promise.resolve({ title: "Public exhibit", text: "A new show", image }),
  );
  const recognize = vi.fn(ocr);
  const options = { mode: "full", cacheDir: "unused", ocr: recognize } as const;
  expect(await enrichShareLink(post.href, options, { read, media })).toEqual({
    status: "ok",
    title: "Public exhibit",
    text: "A new show\nImage text\nOpen workshop",
  });
  expect(read).toHaveBeenCalledOnce();
  const [url, limits] = read.mock.calls[0]!;
  expect(url.href).toBe(image);
  expect(() => limits.check!(new URL(image + "&stp=changed"))).toThrow(Refused);
  expect(() => limits.check!(new URL("https://example.org/post.jpg"))).toThrow(Refused);
  expect(limits.limit("image/jpeg")).toBe(5 * 1024 * 1024);
  for (const mime of ["video/mp4", "image/svg+xml", "image/tiff", "application/octet-stream"])
    expect(limits.limit(mime)).toBe(0);
  expect(recognize).toHaveBeenCalledWith(jpeg, "image/jpeg");
  await enrichShareLink(post.href, { ...options, mode: "off" }, { read, media });
  const parse = vi.fn(() => Promise.resolve({ title: "Public exhibit", text: "Summary", image }));
  await enrichShareLink(
    post.href,
    { ...options, mode: "metadata" },
    {
      read: (url) => Promise.resolve({ url, type: "text/html", body: Buffer.from("Page") }),
      media,
      parse,
    },
  );
  expect(media).toHaveBeenCalledOnce();
  expect(recognize).toHaveBeenCalledOnce();
});

it.each([
  image.replace("https:", "http:"),
  image.replace(cdn, "other.cdninstagram.com"),
  image.replaceAll(cdn, cdn + ".example.org"),
  image.replace(cdn, "user@" + cdn),
  image.replace("_n.jpg", "_n.mp4"),
  image.replace("/v/", "/profiles/"),
  image.replace("abcde123", "not-expiry"),
  image.replace("_nc_ht=" + cdn, "_nc_ht=other"),
  image + "&token=bad",
  image + "&oh=again",
  image + "&stp=https%3A%2F%2Fexample.org",
  image + "#fragment",
  image + "&stp=" + "a".repeat(550),
])("never connects with a malformed post asset %#", async (candidate) => {
  const read = vi.fn<ReadPublic>();
  expect(await postImageText(post, candidate, read, ocr, signal, true)).toBeUndefined();
  expect(read).not.toHaveBeenCalled();
});

it("does not extend signed requests to arbitrary HTML, videos or unrelated posts", async () => {
  const read = vi.fn<ReadPublic>();
  for (const [page, helper] of [
    [post, false],
    [new URL("https://www.instagram.com/reel/example"), true],
    [new URL("https://example.org/p/post"), true],
  ] as const)
    expect(await postImageText(page, image, read, ocr, signal, helper)).toBeUndefined();
  expect(read).not.toHaveBeenCalled();
});

it("accepts public post stills and ignores a disguised video, a profile image and OCR failures", async () => {
  const page = new URL("https://x.com/sample/status/123");
  const url = "https://pbs.twimg.com/media/sample?format=jpg&name=small";
  const read = photo();
  expect(await postImageText(page, url, read, ocr, signal, false)).toBe("Open workshop");
  expect(
    await postImageText(page, url.replace("/media/", "/profile_images/"), read, ocr, signal, false),
  ).toBeUndefined();
  expect(read).toHaveBeenCalledOnce();
  const recognize = vi.fn(ocr);
  expect(
    await postImageText(page, url, photo(Buffer.from("1234ftypisom")), recognize, signal, true),
  ).toBeUndefined();
  expect(recognize).not.toHaveBeenCalled();
  expect(
    await postImageText(
      page,
      url,
      read,
      () => Promise.reject(new Error("unavailable")),
      signal,
      true,
    ),
  ).toBeUndefined();
});

it("does not run OCR after the share is deleted during image retrieval", async () => {
  const controller = new AbortController();
  const read: ReadPublic = (url, limits) => {
    controller.abort(new Error("withdrawn"));
    return photo()(url, limits);
  };
  const recognize = vi.fn(ocr);
  await expect(
    postImageText(post, image, read, recognize, controller.signal, true),
  ).rejects.toThrow("withdrawn");
  expect(recognize).not.toHaveBeenCalled();
});
