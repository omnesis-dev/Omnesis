// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, it, expect, vi } from "vitest";
import { describeSharedLink } from "./identity.js";
import { extractMedia, mediaTarget, runMediaHelper, vtt as readVtt } from "./media.js";
import type { ProcessLauncher } from "../process-launcher/index.js";
import type { ReadPublic } from "./public.js";

const video = "https://youtu.be/abcdefghijk?t=1m23s&list=sample";
const target = mediaTarget(new URL(video))!;
const signal = new AbortController().signal;
const captionUrl = "https://www.youtube.com/api/timedtext?v=abcdefghijk&sig=temporary";
const published = { en: [{ ext: "vtt", url: captionUrl }] };
const sample = {
  title: "Public lecture",
  duration: 3600,
  channel: "Example lectures",
  description: "Cameras",
  upload_date: "20241101",
  chapters: [{ title: "Lighting", start_time: 68 }],
  subtitles: published,
};
const vtt =
  "WEBVTT\n\n00:01:23.000 --> 00:01:25.000\n<b>Set the aperture</b>\n\n00:01:24.000 --> 00:01:26.000\nSet the aperture\nthen focus.\n";

describe("media identifiers", () => {
  it.each([
    ["https://youtube.com/playlist?list=sample"],
    ["https://youtube.com/@author"],
    ["https://youtube.com/watch?v=short"],
    ["https://youtube.com.example.org/watch?v=abcdefghijk"],
    ["https://instagram.com/stories/account/123"],
    ["https://www.tiktok.com/@author/live"],
    ["https://www.twitch.tv/someone"],
    ["https://www.example.org/clip.mp4"],
    ["https://open.spotify.com/track/abcd"],
    ["https://music.youtube.com/watch?v=abcdefghijk"],
  ])("leaves non-individual or unsupported URLs out of yt-dlp: %s", (url) => {
    expect(mediaTarget(new URL(url))).toBeUndefined();
  });
  it.each([
    [video, "youtube"],
    ["https://youtube.com/shorts/abcdefghijk", "youtube"],
    ["https://vimeo.com/123", "vimeo"],
    ["https://www.tiktok.com/@someone/video/123", "TikTok"],
    ["https://www.instagram.com/reel/abc/", "Instagram"],
    ["https://x.com/example/status/123", "twitter"],
    ["https://clips.twitch.tv/FriendlyClip", "twitch:clips"],
    ["https://www.ted.com/talks/sample", "TedTalk"],
  ])("recognizes %s with a narrow extractor", (url, extractor) => {
    const value = mediaTarget(new URL(url))!;
    expect(value.extractor).toBe(extractor);
    expect(value.hosts).toContain(value.page.hostname);
    expect(value.page.searchParams.has("list")).toBe(false);
  });
  it("does not require a network lookup to identify an item or time", () => {
    expect(describeSharedLink(video)).toBe(
      "YouTube video: abcdefghijk\nShared time marker: 00:01:23\nhttps://www.youtube.com/watch?v=abcdefghijk&t=83s",
    );
    expect(describeSharedLink("https://example.org/episode#t=02:03")).toContain("00:02:03");
    expect(describeSharedLink("https://instagram.com/stories/test/123")).toBe(
      "Instagram story: 123",
    );
    expect(describeSharedLink("https://reddit.com/r/example/comments/xyz/a_title/abc")).toContain(
      "comment: abc",
    );
    expect(describeSharedLink("https://doi.org/10.1000/xyz")).toBe("DOI: 10.1000/xyz");
    expect(describeSharedLink("https://github.com/example/project/pull/12#L6-L8")).toContain(
      "Lines: 6–8",
    );
    expect(describeSharedLink("https://example.org?session=secret")).toBe("");
  });
});

describe("media extraction", () => {
  it("uses a clean simulated single-item request and keeps the URL off argv", async () => {
    const launcher: ProcessLauncher = {
      run: async (binary, args, opts) => {
        expect(binary).toBe("fixture");
        expect(args).toContain("--simulate");
        expect(args).toContain("--no-playlist");
        expect(args).toContain("--no-remote-components");
        expect(args).toContain("--no-plugin-dirs");
        expect(args).toContain("--no-cache-dir");
        expect(args).toContain("--ignore-config");
        expect(args).toContain("--no-check-formats");
        expect(args).toContain("youtube");
        expect(args).toContain("proxy");
        expect(args.join(" ")).not.toContain("abcdefghijk");
        expect(opts.cleanEnv).toBe(true);
        expect(Buffer.from(opts.input!).toString()).toBe(
          "https://www.youtube.com/watch?v=abcdefghijk\n",
        );
        await opts.onStdout!(Buffer.from(JSON.stringify({ ...sample, unknown: "discarded" })));
        return { exitCode: 0, signal: null, stdout: Buffer.alloc(0), stderr: "" };
      },
    };
    expect(await runMediaHelper(target, "fixture", "proxy", signal, launcher)).toEqual(sample);
  });
  it("limits helper output and excludes live streams", async () => {
    const launcher: ProcessLauncher = {
      run: async (_binary, _args, opts) => {
        await opts.onStdout!(Buffer.from(JSON.stringify({ title: "Live", is_live: true })));
        return { exitCode: 0, signal: null, stdout: Buffer.alloc(0), stderr: "" };
      },
    };
    await expect(runMediaHelper(target, "fixture", "proxy", signal, launcher)).rejects.toThrow(
      "not eligible",
    );
    await expect(
      runMediaHelper(target, "fixture", "proxy", signal, {
        run: async (binary, args, opts) => {
          await opts.onStdout!(Buffer.alloc(4 * 1024 * 1024 + 1));
          return launcher.run(binary, args, opts);
        },
      }),
    ).rejects.toThrow("too large");
  });
  it("keeps chapters and de-duplicated timecoded caption text, dropping capability URLs", async () => {
    const read = vi.fn<ReadPublic>(async (url, opts) => {
      opts.check!(url);
      expect(opts.limit("video/mp4")).toBe(0);
      return { url, body: Buffer.from(vtt), type: "text/vtt" };
    });
    const result = await extractMedia(target, "unused", read, signal, "en-GB", async () => sample);
    expect(read).toHaveBeenCalledOnce();
    expect(result.text).toContain("Published: 2024-11-01");
    expect(result.text).toContain(
      "00:01:08 https://www.youtube.com/watch?v=abcdefghijk&t=68s Lighting",
    );
    expect(result.text).toContain("Published captions (en)");
    expect(result.text).toContain(
      "00:01:23 https://www.youtube.com/watch?v=abcdefghijk&t=83s Set the aperture",
    );
    expect(result.text.match(/Set the aperture/g)).toHaveLength(1);
    expect(result.text).not.toMatch(/temporary|sig=|<b>/);
    const gate = read.mock.calls[0]![1].check!;
    expect(() => gate(new URL("https://www.youtube.com/watch?v=abcdefghijk"))).toThrow();
    expect(() => gate(new URL("https://www.youtube.com/api/timedtext?v=other"))).toThrow();
  });
  it("distinguishes automatic captions and preserves attribution when unavailable", async () => {
    const read = vi.fn<ReadPublic>(async (url) => ({
      url,
      body: Buffer.from(vtt),
      type: "text/vtt",
    }));
    const automatic = { ...sample, subtitles: null, automatic_captions: published };
    expect(
      (await extractMedia(target, "unused", read, signal, "en", async () => automatic)).text,
    ).toContain("Automatic captions (en)");
    read.mockRejectedValue(new Error("unavailable"));
    expect(
      (await extractMedia(target, "unused", read, signal, "en", async () => automatic)).text,
    ).toContain("Creator: Example lectures");
  });
  it("never requests song captions, arbitrary tracks or another video's subtitles", async () => {
    const read = vi.fn();
    for (const item of [
      { ...sample, track: "Track" },
      { ...sample, categories: ["Music"] },
      { ...sample, subtitles: { en: [{ ext: "vtt", url: "https://example.org/captions" }] } },
      {
        ...sample,
        subtitles: { en: [{ ext: "vtt", url: "https://www.youtube.com/api/timedtext?v=other" }] },
      },
      { ...sample, subtitles: { en: [{ ext: "mp4", url: captionUrl }] } },
    ])
      await extractMedia(target, "unused", read, signal, "en", async () => item);
    expect(read).not.toHaveBeenCalled();
  });
});

describe("portable link anchors", () => {
  it.each([
    ["https://clips.twitch.tv/AClip", "Twitch clip: AClip"],
    ["https://www.twitch.tv/example/clip/BClip", "Twitch clip: BClip"],
    ["https://www.threads.com/@example/post/ABC", "Threads post: ABC"],
    ["https://news.ycombinator.com/item?id=101", "HN item: 101"],
    ["https://social.example.org/@sample/123", "Post: social.example.org/@sample/123"],
    ["https://www.linkedin.com/feed/update/urn:li:activity:123", "LinkedIn activity: 123"],
    [
      "https://gitlab.com/sample/project/-/merge_requests/17#L2-8",
      "GitLab: sample/project/-/merge_requests/17\nLines: 2–8",
    ],
    [
      "https://www.google.com/maps/dir/?origin=0%2C0&destination=1%2C1",
      "Origin: 0, 0\nDestination: 1, 1",
    ],
    ["https://maps.apple.com/?ll=200%2C365", ""],
    ["https://www.youtube.com/clip/example", "YouTube clip: example"],
  ])("identifies only supplied URL data in %s", (link, expected) => {
    expect(describeSharedLink(link)).toBe(expected);
  });
  it("preserves a shared marker when adding a deliberate jump target, without leaking tracking keys", () => {
    const described = describeSharedLink(video, 109);
    expect(described).toContain("00:01:23");
    expect(described).toContain("https://www.youtube.com/watch?v=abcdefghijk&t=109s");
    expect(described).not.toContain("list=");
    expect(describeSharedLink("https://vimeo.com/123#t=2m5s")).toContain(
      "https://vimeo.com/123#t=125s",
    );
    expect(describeSharedLink("https://example.org/watch?v=abcdefghijk", 42)).toBe("");
  });
  it("keeps speaker labels, ignores VTT notes and rejects malformed cues", () => {
    const text =
      "WEBVTT\n\nNOTE private metadata\n00:01.000 --> 00:02.000\nomit\n\n00:02.000 --> 00:04.000\n<v Presenter>Hello</v>\n\n00:83.000 --> 00:99.000\nBad clock";
    expect(readVtt(undefined, text)).toBe("00:00:02 Presenter: Hello");
    expect(readVtt(undefined, text.slice(6))).toBe("");
  });
  it("uses only title and attribution metadata for identified music", async () => {
    const read = vi.fn();
    const result = await extractMedia(target, "unused", read, signal, "en", async () => ({
      ...sample,
      categories: ["Music"],
    }));
    expect(result.title).toBe(sample.title);
    expect(result.text).toContain(sample.channel);
    expect(result.text).not.toMatch(/Cameras|Lighting/);
    expect(read).not.toHaveBeenCalled();
  });
});

describe("caption endpoints", () => {
  it.each([
    "http://www.youtube.com/api/timedtext?v=abcdefghijk",
    "https://www.youtube.com:8443/api/timedtext?v=abcdefghijk",
    "https://user" + "@www.youtube.com/api/timedtext?v=abcdefghijk",
    "https://www.youtube.com/api/timedtext?v=abcdefghijk&v=other",
    "https://www.youtube.com/watch?v=abcdefghijk",
    "https://example.org/sample.vtt",
    "https://captions.cloud.vimeo.com/track.vtt",
  ])("does not request a mismatched or ambiguous YouTube track %s", async (url) => {
    const read = vi.fn();
    const info = { ...sample, subtitles: { en: [{ ext: "vtt", url }] } };
    expect((await extractMedia(target, "unused", read, signal, "en", async () => info)).title).toBe(
      sample.title,
    );
    expect(read).not.toHaveBeenCalled();
  });
  it("only retrieves Vimeo caption text from approved HTTPS hosts", async () => {
    const match = mediaTarget(new URL("https://vimeo.com/123"))!;
    const url = "https://captions.cloud.vimeo.com/example/track.vtt?sig=temporary";
    const info = { ...sample, subtitles: { en: [{ ext: "vtt", url }] } };
    const read = vi.fn<ReadPublic>(async (uri) => ({
      url: uri,
      body: Buffer.from(vtt),
      type: "text/vtt",
    }));
    const result = await extractMedia(match, "unused", read, signal, "en", async () => info);
    expect(result.text).toContain("https://vimeo.com/123#t=83s Set the aperture");
    expect(result.text).not.toContain("temporary");
    const { check, limit } = read.mock.calls[0]![1];
    for (const uri of [
      "https://example.org/track.vtt",
      "https://player.vimeo.com/clip.mov",
      "https://captions.cloud.vimeo.com/track%2f..%2fclip.vtt",
    ])
      expect(() => check!(new URL(uri))).toThrow();
    for (const type of [
      "application/octet-stream",
      "video/mp4",
      "audio/mpeg",
      "image/tiff",
      "text/html",
    ])
      expect(limit(type)).toBe(0);
    expect(limit("text/vtt")).toBe(2 * 1024 * 1024);
  });
  it("selects a matching regional VTT and falls back to automatic after a stale response", async () => {
    const url = captionUrl + "&lang=en-GB";
    const info = {
      ...sample,
      subtitles: { ...published, "en-GB": [{ ext: "vtt", url }] },
      automatic_captions: published,
    };
    const read = vi
      .fn<ReadPublic>(async (uri) => ({ url: uri, type: "text/vtt", body: Buffer.from(vtt) }))
      .mockRejectedValueOnce(new Error("gone"));
    const result = await extractMedia(target, "unused", read, signal, "en-GB", async () => info);
    expect(result.text).toContain("Automatic captions (en)");
    expect(read.mock.calls.map(([uri]) => uri.href)).toEqual([url, captionUrl]);
  });
});

it.each([
  { availability: "unlisted" },
  { availability: "private" },
  { availability: "premium_only" },
  { availability: "subscriber_only" },
  { availability: "needs_auth" },
  { live_status: "is_live" },
  { live_status: "is_upcoming" },
])("does not deliver nonpublic or ongoing media %o", async (flags) => {
  await expect(
    runMediaHelper(target, "fixture", "proxy", signal, {
      run: async (_binary, _args, opts) => {
        await opts.onStdout!(Buffer.from(JSON.stringify({ ...sample, ...flags })));
        return { exitCode: 0, signal: null, stdout: Buffer.alloc(0), stderr: "" };
      },
    }),
  ).rejects.toThrow("not eligible");
});

it.each([
  { language: "it-IT", otherOriginal: true },
  { language: undefined, otherOriginal: false },
])(
  "prefers original audio captions over a localized default %#",
  async ({ language, otherOriginal }) => {
    const original = captionUrl + "&lang=it";
    const automatic: Record<string, { ext: string; url: string }[]> = {
      it: [{ ext: "vtt", url: captionUrl + "&tlang=it" }],
      "it-orig": [{ ext: "vtt", url: original }],
    };
    if (otherOriginal) automatic["en-orig"] = [{ ext: "vtt", url: captionUrl + "&lang=en" }];
    const read = vi.fn<ReadPublic>((url) =>
      Promise.resolve({
        url,
        type: "text/vtt",
        body: Buffer.from(vtt),
      }),
    );
    const result = await extractMedia(target, "unused", read, signal, "en", () =>
      Promise.resolve({
        ...sample,
        language,
        automatic_captions: automatic,
      }),
    );
    expect(result.text).toContain("Automatic captions (it)");
    expect(read.mock.calls.map(([u]) => u.href)).toEqual([original]);
  },
);

it("understands photo permalinks, normalized item routes and short discussions", () => {
  expect(
    mediaTarget(new URL("https://x.com/sample/status/123/photo/1?tracking=remove"))?.page.href,
  ).toBe("https://x.com/sample/status/123");
  expect(mediaTarget(new URL("https://x.com/i/web/status/123"))?.page.href).toBe(
    "https://x.com/i/status/123",
  );
  expect(mediaTarget(new URL("https://www.reddit.com/r/sample/comments/demo"))?.extractor).toBe(
    "Reddit",
  );
});
