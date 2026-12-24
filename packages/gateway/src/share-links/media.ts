// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import {
  processLauncher,
  assertProcessCleanupConfirmed,
  type ProcessLauncher,
} from "../process-launcher/index.js";
import { ensureHelper } from "./helper.js";
import { withMediaProxy } from "./media-proxy.js";
import { Refused, type ReadPublic } from "./public.js";

interface Target {
  page: URL;
  extractor: string;
  hosts: string[];
}

/** Only individual public posts/clips. Never send arbitrary or user-signed
 * URLs to a generic extractor. Keep the original URL in the share itself. */
export function mediaTarget(url: URL): Target | undefined {
  const { hostname: host, pathname: path } = url;
  const page = new URL(url);
  page.search = "";
  page.hash = "";
  if (["youtube.com", "m.youtube.com", "www.youtube.com", "youtu.be"].includes(host)) {
    const id =
      host === "youtu.be"
        ? path.slice(1)
        : path === "/watch"
          ? url.searchParams.get("v")
          : path.match(/^\/(?:shorts|embed)\/([\w-]+)\/?$/)?.[1];
    if (id && /^[\w-]{11}$/.test(id))
      return {
        page: new URL("https://www.youtube.com/watch?v=" + id),
        extractor: "youtube",
        hosts: ["www.youtube.com", "m.youtube.com", "youtubei.googleapis.com", "youtube.com"],
      };
    return;
  }
  if (
    ["vimeo.com", "www.vimeo.com", "player.vimeo.com"].includes(host) &&
    /^\/(?:video\/)?\d+\/?$/.test(path)
  )
    return {
      page,
      extractor: "vimeo",
      hosts: ["vimeo.com", "www.vimeo.com", "player.vimeo.com", "captions.cloud.vimeo.com"],
    };
  if (["www.tiktok.com", "tiktok.com"].includes(host) && /^\/@[\w.-]+\/video\/\d+\/?$/.test(path))
    return { page, extractor: "TikTok", hosts: ["www.tiktok.com", "tiktok.com"] };
  if (
    ["x.com", "www.x.com", "twitter.com", "www.twitter.com"].includes(host) &&
    /^\/[\w]+\/status\/\d+\/?$/.test(path)
  )
    return {
      page,
      extractor: "twitter",
      hosts: [
        "x.com",
        "twitter.com",
        "www.x.com",
        "www.twitter.com",
        "api.twitter.com",
        "api.x.com",
        "cdn.syndication.twimg.com",
      ],
    };
  if (
    ["www.instagram.com", "instagram.com"].includes(host) &&
    /^\/(?:p|reel|tv)\/[\w-]+\/?$/.test(path)
  )
    return {
      page,
      extractor: "Instagram",
      hosts: ["www.instagram.com", "instagram.com", "i.instagram.com"],
    };
  if (
    ["www.reddit.com", "reddit.com"].includes(host) &&
    /^\/r\/\w+\/comments\/\w+\/[-\w]+(?:\/\w+)?\/?$/.test(path)
  )
    return { page, extractor: "Reddit", hosts: ["www.reddit.com", "reddit.com"] };
  if (host === "bsky.app" && /^\/profile\/[\w.-]+\/post\/[\w-]+$/.test(path))
    return { page, extractor: "Bluesky", hosts: ["bsky.app", "public.api.bsky.app"] };
  if (host === "clips.twitch.tv" && /^\/[\w-]+$/.test(path))
    return { page, extractor: "twitch:clips", hosts: ["clips.twitch.tv", "gql.twitch.tv"] };
  if (host === "www.ted.com" && /^\/talks\/[\w-]+$/.test(path))
    return { page, extractor: "TedTalk", hosts: ["www.ted.com", "hls.ted.com"] };
  return undefined;
}

const fields =
  "title,description,channel,uploader,upload_date,duration,chapters,tags,categories,track,is_live,live_status,subtitles,automatic_captions";
// YouTube's signed caption URLs are ephemeral capabilities. They never leave
// this function family as stored data, even on failure.
const track = z.object({ ext: z.string(), url: z.string() });
const tracks = z.record(z.string(), z.array(track)).nullish();
const infoSchema = z.object({
  title: z.string().min(1),
  description: z.string().nullish(),
  channel: z.string().nullish(),
  uploader: z.string().nullish(),
  upload_date: z.string().nullish(),
  duration: z.number().nonnegative().nullish(),
  chapters: z
    .array(z.object({ start_time: z.number().nonnegative(), title: z.string().nullish() }))
    .nullish(),
  tags: z.array(z.string()).nullish(),
  categories: z.array(z.string()).nullish(),
  track: z.string().nullish(),
  is_live: z.boolean().nullish(),
  live_status: z.string().nullish(),
  subtitles: tracks,
  automatic_captions: tracks,
});
type Info = z.infer<typeof infoSchema>;

export async function runMediaHelper(
  target: Target,
  binary: string,
  proxy: string,
  signal: AbortSignal,
  launcher: ProcessLauncher = processLauncher(),
): Promise<Info> {
  const chunks: Buffer[] = [];
  let length = 0;
  const result = await launcher.run(
    binary,
    [
      "--ignore-config",
      "--no-cache-dir",
      "--no-plugin-dirs",
      "--no-remote-components",
      "--no-js-runtimes",
      "--js-runtimes",
      "node:" + process.execPath,
      "--simulate",
      "--no-check-formats",
      "--ignore-no-formats-error",
      "--no-playlist",
      "--playlist-items",
      "1",
      "--socket-timeout",
      "6",
      "--retries",
      "0",
      "--extractor-retries",
      "0",
      "--proxy",
      proxy,
      "--use-extractors",
      target.extractor,
      "--print",
      "%(.{" + fields + "})j",
      "--batch-file",
      "-",
    ],
    {
      input: Buffer.from(target.page.href + "\n"),
      timeoutMs: 30_000,
      cleanEnv: true,
      env: {
        LANG: "C.UTF-8",
        ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
        ...(process.platform === "win32" && process.env.TEMP
          ? { TEMP: process.env.TEMP, TMP: process.env.TEMP }
          : {}),
      },
      onStdout: async (bytes) => {
        length += bytes.byteLength;
        if (length > 4 * 1024 * 1024) throw new Error("Media metadata too large");
        chunks.push(Buffer.from(bytes));
      },
      signal,
    },
  );
  assertProcessCleanupConfirmed(result);
  if (result.exitCode !== 0 || result.failure) throw new Error("Media metadata unavailable");
  const info = infoSchema.parse(JSON.parse(Buffer.concat(chunks).toString()));
  if (info.is_live || info.live_status === "is_live" || info.live_status === "is_upcoming")
    throw new Refused();
  return info;
}

function at(target: Target, seconds: number) {
  const time = Math.floor(seconds);
  const clock = [Math.floor(time / 3600), Math.floor(time / 60) % 60, time % 60]
    .map((n) => String(n).padStart(2, "0"))
    .join(":");
  if (target.extractor === "youtube") return clock + " " + target.page.href + "&t=" + time + "s";
  if (target.extractor === "vimeo") return clock + " " + target.page.href + "#t=" + time + "s";
  return clock;
}

function vtt(target: Target, raw: string): string {
  const lines: string[] = [];
  let previous = "",
    size = 0;
  for (const block of raw.replaceAll("\r", "").split("\n\n")) {
    const parts = block.split("\n");
    const i = parts.findIndex((line) => line.includes(" --> "));
    const time = parts[i]?.match(/^(?:(\d{1,3}):)?(\d\d):(\d\d)\.\d\d\d --> /);
    if (!time) continue;
    const seconds = Number(time[1] ?? 0) * 3600 + Number(time[2]) * 60 + Number(time[3]);
    const text = parts
      .slice(i + 1)
      .map((s) => s.replace(/<[^<>\n]{1,128}>/g, "").trim())
      .filter((s) => s && s !== previous);
    if (!text.length) continue;
    previous = text[text.length - 1]!;
    const line =
      at(target, seconds) +
      " " +
      text.join(" ").replaceAll("&amp;", "&").replaceAll("&lt;", "<").replaceAll("&gt;", ">");
    lines.push(line);
    size += line.length;
    if (size >= 150_000) {
      lines.push("[Transcript truncated]");
      break;
    }
  }
  return lines.join("\n");
}

async function captions(
  target: Target,
  info: Info,
  read: ReadPublic,
  signal: AbortSignal,
  language: string,
): Promise<string | undefined> {
  // Only known caption endpoints. Do not download a media stream, song or
  // playlist, or substitute speech recognition when captions are missing.
  if (info.track || info.categories?.some((c) => c.toLowerCase() === "music")) return;
  const check = (url: URL) => {
    if (
      target.extractor === "youtube" &&
      url.hostname === "www.youtube.com" &&
      url.pathname === "/api/timedtext" &&
      url.searchParams.get("v") === target.page.searchParams.get("v")
    )
      return;
    if (
      target.extractor === "vimeo" &&
      ["captions.cloud.vimeo.com", "player.vimeo.com"].includes(url.hostname) &&
      url.pathname.endsWith(".vtt")
    )
      return;
    throw new Refused();
  };
  const langs = [language.toLowerCase(), language.toLowerCase().split("-")[0]];
  for (const [label, tracks] of [
    ["Published", info.subtitles],
    ["Automatic", info.automatic_captions],
  ] as const) {
    if (!tracks) continue;
    const keys = Object.keys(tracks).filter((k) => /^[\w-]{1,32}$/.test(k) && k !== "live_chat");
    const preferred =
      keys.find((k) => langs.includes(k.toLowerCase())) ??
      keys.find((k) => langs.includes(k.split("-")[0]?.toLowerCase())) ??
      keys.find((k) => k.endsWith("-orig")) ??
      keys[0];
    if (!preferred) continue;
    const candidate = tracks[preferred]?.find((t) => t.ext === "vtt");
    if (!candidate) continue;
    const url = new URL(candidate.url);
    check(url);
    const { body } = await read(url, {
      signal,
      check,
      limit: (type) =>
        ["text/vtt", "text/plain", "application/octet-stream"].includes(type) ? 2 * 1024 * 1024 : 0,
    });
    const text = vtt(target, body.toString());
    if (text) return label + " captions (" + preferred + ")\n" + text;
  }
  return undefined;
}

export async function extractMedia(
  target: Target,
  cacheDir: string,
  read: ReadPublic,
  signal: AbortSignal,
  language = "en",
  execute = async () =>
    withMediaProxy(target.hosts, signal, async (proxy) =>
      runMediaHelper(target, await ensureHelper(cacheDir, signal, read), proxy, signal),
    ),
): Promise<{ title: string; text: string }> {
  const info = await execute();
  signal.throwIfAborted();
  const creator = info.channel ?? info.uploader;
  const lines = [
    info.title,
    creator && "Creator: " + creator,
    info.upload_date &&
      "Published: " + info.upload_date.replace(/^(\d{4})(\d{2})(\d{2})$/, "$1-$2-$3"),
    info.duration != null && "Duration: " + info.duration + " seconds",
    info.tags?.slice(0, 24).join(", "),
    info.description?.slice(0, 12000),
    ...(info.chapters?.slice(0, 100).map((c) => at(target, c.start_time) + " " + (c.title ?? "")) ??
      []),
    await captions(target, info, read, signal, language).catch(() => undefined),
  ];
  signal.throwIfAborted();
  return { title: info.title, text: lines.filter(Boolean).join("\n") };
}
