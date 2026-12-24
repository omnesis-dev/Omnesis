// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, it, expect, vi } from "vitest";
import { describeSharedLink } from "./identity.js";
import { extractMedia, mediaTarget, runMediaHelper } from "./media.js";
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
      "YouTube video: abcdefghijk\nShared time marker: 00:01:23",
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
