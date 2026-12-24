// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it, vi } from "vitest";
import { extractMedia, runMediaHelper } from "./media.js";
import { enrichShareLink } from "./index.js";
import type { ReadPublic } from "./public.js";

const full = { mode: "full", cacheDir: "unused" } as const;
const page = vi.fn<ReadPublic>(async (url, opts) => {
  opts.check?.(url);
  if (!opts.limit("text/html")) throw new Error("No preview");
  return { url, type: "text/html", body: Buffer.from("<title>Sample</title>") };
});
const parse = async () => ({ text: "Page" });

// Exercise the production resolver, launcher arguments, output schema and
// delivery together, without installing software or contacting any provider.
describe("individual public media", () => {
  it.each([
    ["youtu.be/abcdefghijk", "youtube"],
    ["youtube.com/watch?v=abcdefghijk&list=sample", "youtube"],
    ["m.youtube.com/shorts/abcdefghijk", "youtube"],
    ["www.youtube.com/embed/abcdefghijk", "youtube"],
    ["vimeo.com/321", "vimeo"],
    ["player.vimeo.com/video/321", "vimeo"],
    ["www.tiktok.com/@sample/video/321", "TikTok"],
    ["x.com/sample/status/321", "twitter"],
    ["www.twitter.com/sample/status/321", "twitter"],
    ["instagram.com/reel/sample/", "Instagram"],
    ["www.instagram.com/p/sample", "Instagram"],
    ["www.instagram.com/tv/sample", "Instagram"],
    ["reddit.com/r/sample/comments/abc/sample", "Reddit"],
    ["www.reddit.com/r/sample/comments/abc/sample/xyz", "Reddit"],
    ["bsky.app/profile/sample.example.org/post/abc", "Bluesky"],
    ["clips.twitch.tv/Example", "twitch:clips"],
    ["www.ted.com/talks/example", "TedTalk"],
  ])("dispatches %s to only %s in full mode", async (link, extractor) => {
    const url = "https://" + link + (link.includes("?") ? "&" : "?") + "tracking=discard#fragment";
    const read = vi.fn<ReadPublic>(page);
    const calls: { args: readonly string[]; input: string }[] = [];
    const deps = {
      read,
      parse,
      media: vi.fn(
        async (
          target: Parameters<typeof extractMedia>[0],
          dir: string,
          fetch: ReadPublic,
          signal: AbortSignal,
        ) =>
          extractMedia(target, dir, fetch, signal, "en", () =>
            runMediaHelper(target, "fake", "proxy", signal, {
              run: async (_binary, args, opts) => {
                calls.push({ args, input: Buffer.from(opts.input!).toString().trim() });
                await opts.onStdout!(
                  Buffer.from(
                    JSON.stringify({
                      title: "Sample",
                      uploader: "Example",
                      formats: [{ url: "discard" }],
                      url: "discard",
                    }),
                  ),
                );
                return { exitCode: 0, signal: null, stdout: Buffer.alloc(0), stderr: "" };
              },
            }),
          ),
      ),
    };
    expect((await enrichShareLink(url, { ...full, mode: "off" }, deps)).status).toBe("off");
    expect(read).not.toHaveBeenCalled();
    await enrichShareLink(url, { ...full, mode: "metadata" }, deps);
    expect(deps.media).not.toHaveBeenCalled();
    for (const [destination] of read.mock.calls)
      expect(destination.href).not.toMatch(/tracking|fragment|list=sample/);
    read.mockClear();
    expect(await enrichShareLink(url, full, deps)).toEqual({
      status: "ok",
      title: "Sample",
      text: "Creator: Example",
    });
    expect(deps.media).toHaveBeenCalledOnce();
    if (extractor === "Reddit")
      expect(deps.media.mock.calls[0]![0].hosts).toContain("old.reddit.com");
    expect(calls).toHaveLength(1);
    const { args, input } = calls[0]!;
    expect(input).toBe(
      extractor === "youtube" ? "https://www.youtube.com/watch?v=abcdefghijk" : "https://" + link,
    );
    expect(args[args.indexOf("--use-extractors") + 1]).toBe(extractor);
    expect(args).toEqual(
      expect.arrayContaining([
        "--simulate",
        "--no-check-formats",
        "--no-playlist",
        "--no-plugin-dirs",
        "--ignore-config",
        "--no-remote-components",
        "--no-js-runtimes",
      ]),
    );
    expect(args.includes("--js-runtimes")).toBe(extractor === "youtube");
    expect(args.join(" ")).not.toMatch(/--write|--cookies|--download|--exec|--extract-audio/);
    expect(read).toHaveBeenCalledTimes(["twitter", "Reddit"].includes(extractor) ? 1 : 0);
  });

  it.each([
    "youtube.com/playlist?list=example",
    "youtube.com/watch?v=abcdefghijk&v=12345678901",
    "youtube.com/@example",
    "youtube.com/live/abcdefghijk",
    "youtube.com/clip/example",
    "youtube.com.example.org/watch?v=abcdefghijk",
    "music.youtube.com/watch?v=abcdefghijk",
    "www.tiktok.com/@sample/live",
    "instagram.com/stories/sample/321",
    "x.com/sample",
    "vimeo.com/channels/sample",
    "reddit.com/r/sample",
    "bsky.app/profile/sample.example.org",
    "www.twitch.tv/videos/321",
    "www.ted.com/playlists/321",
    "open.spotify.com/episode/abc",
    "soundcloud.com/sample/abc",
    "example.org/watch?v=abcdefghijk",
  ])("never launches a generic extractor for %s", async (link) => {
    const media = vi.fn();
    await enrichShareLink("https://" + link, full, { read: page, media, parse });
    expect(media).not.toHaveBeenCalled();
  });
});
