// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { serialize } from "node:v8";
import { resolveSubprocessEntry, type OcrFn } from "@omnesis/core";
import { capCapturedText, redactSecrets } from "@omnesis/provider-web/redact-secrets";
import { z } from "zod";
import {
  assertProcessCleanupConfirmed,
  hasUnconfirmedProcessCleanup,
  processLauncher,
} from "../process-launcher/index.js";
import { isCameraRaw } from "../shares/file-policy.js";
import { sniffImageKind } from "../ocr/image-prep.js";
import { describeSharedLink, musicPage, storyPath } from "./identity.js";
import { extractMedia, mediaTarget, vtt } from "./media.js";
import {
  checkPage,
  checkText,
  readPublic,
  Refused,
  type ReadPublic,
  type Resource,
} from "./public.js";
import { evidenceText } from "./evidence.js";
import { postImageText } from "./post-image.js";
import type { Article } from "./article.js";

interface Options {
  mode: "off" | "metadata" | "full";
  signal?: AbortSignal;
  cacheDir: string;
  language?: string;
  ocr?: OcrFn;
}

interface Enrichment {
  status: "off" | "blocked" | "unavailable" | "ok";
  title?: string;
  text: string;
  file?: { name: string; mimeType: string; bytes: Buffer };
}

const htmlTypes = ["text/html", "application/xhtml+xml"];
const feedTypes = ["application/rss+xml", "application/atom+xml", "application/xml", "text/xml"];
const fileTypes = [
  "application/pdf",
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/tiff",
  "image/bmp",
  "image/heic",
  "image/heif",
];
const fileLimit = 20 * 1024 * 1024;

async function parse(
  resource: Resource,
  full: boolean,
  signal: AbortSignal,
  render = false,
): Promise<Article> {
  const entry = resolveSubprocessEntry("./article-worker.ts", import.meta.url);
  const env: Record<string, string> = {};
  for (const key of [
    "HOME",
    "SystemRoot",
    "LOCALAPPDATA",
    "TEMP",
    "TMP",
    "PLAYWRIGHT_BROWSERS_PATH",
    "OMNESIS_SHARE_CHROMIUM_BIN",
  ]) {
    const value = process.env[key];
    if (value) env[key] = value;
  }
  // A managed desktop launches Node after its runtime selector.
  const args = [...entry.args];
  args.splice(args.indexOf("--node") + 1, 0, "--max-old-space-size=192");
  const result = await processLauncher().run(entry.command, args, {
    signal,
    timeoutMs: 18_000,
    cleanEnv: true,
    env,
    input: serialize({
      href: resource.url.href,
      body: resource.body,
      full,
      feed: feedTypes.includes(resource.type),
      render,
    }),
  });
  assertProcessCleanupConfirmed(result);
  if (result.failure || result.exitCode !== 0) throw new Error("Unable to read page");
  return JSON.parse(Buffer.from(result.stdout).toString()) as Article;
}

function file(resource: Resource): Enrichment {
  const { body: bytes, type } = resource;
  if (isCameraRaw(bytes)) throw new Refused();
  const kind = sniffImageKind(bytes);
  const pdf = bytes.subarray(0, 5).equals(Buffer.from("%PDF-"));
  if (
    type === "application/pdf"
      ? !pdf
      : kind === "unknown" ||
        kind === "svg" ||
        (type !== "image/" + kind && !(kind === "heic" && type === "image/heif"))
  )
    throw new Refused();
  const name = "Shared link." + (pdf ? "pdf" : kind);
  return { status: "ok", text: "", file: { bytes, mimeType: type, name } };
}

const previewSchema = z.object({
  title: z.string().optional(),
  author_name: z.string().optional(),
  provider_name: z.string().optional(),
  html: z.string().optional(),
  thumbnail_url: z.string().optional(),
});

async function preview(
  target: NonNullable<ReturnType<typeof mediaTarget>>,
  deps: Dependencies,
  signal: AbortSignal,
  full: boolean,
): Promise<Article | undefined> {
  const api = new Map([
    ["youtube", "https://www.youtube.com/oembed"],
    ["vimeo", "https://vimeo.com/api/oembed.json"],
    ["TikTok", "https://www.tiktok.com/oembed"],
    ["twitter", "https://publish.x.com/oembed"],
    ["Reddit", "https://www.reddit.com/oembed"],
  ]).get(target.extractor);
  if (!api) return;
  const endpoint = new URL(api);
  endpoint.searchParams.set("url", target.page.href);
  endpoint.searchParams.set("format", "json");
  if (target.extractor === "twitter") {
    endpoint.searchParams.set("omit_script", "true");
    endpoint.searchParams.set("hide_thread", "true");
    endpoint.searchParams.set("dnt", "true");
  }
  const { body } = await deps.read(endpoint, {
    signal,
    check: (url) => {
      if (url.href !== endpoint.href) throw new Refused();
    },
    limit: (type) => (type === "application/json" ? 64 * 1024 : 0),
  });
  checkText(body);
  const item = previewSchema.parse(JSON.parse(body.toString()));
  if (["twitter", "Reddit"].includes(target.extractor)) {
    // oEmbed post HTML stays inert, even when a provider includes a script.
    const post =
      full && item.html
        ? await deps.parse(
            {
              url: target.page,
              body: Buffer.from("<html><body>" + item.html + "</body></html>"),
              type: "application/x-oembed",
            },
            true,
            signal,
          )
        : undefined;
    if (post?.refused) throw new Refused();
    if (item.title || item.author_name || post?.text)
      return {
        title: item.title,
        image: item.thumbnail_url,
        text: [item.author_name, item.provider_name, post?.text].filter(Boolean).join("\n"),
      };
  }
  if (!item.title) return;
  return {
    title: item.title,
    text: [item.author_name, item.provider_name].filter(Boolean).join("\n"),
  };
}

function finish({ text, title, refused, unavailable }: Article): Enrichment {
  if (unavailable) return { status: "unavailable", text: "" };
  if (refused) throw new Refused();
  const cleanTitle = title && redactSecrets(title.trim().slice(0, 512));
  const cleanText = evidenceText(redactSecrets(capCapturedText(text.trim())), cleanTitle);
  if (!cleanTitle && !cleanText) return { status: "unavailable", text: "" };
  return { status: "ok", title: cleanTitle, text: cleanText };
}

interface Dependencies {
  read: ReadPublic;
  media: (
    target: NonNullable<ReturnType<typeof mediaTarget>>,
    cacheDir: string,
    read: ReadPublic,
    signal: AbortSignal,
    language?: string,
  ) => Promise<Article>;
  parse: typeof parse;
}

/** Annotation and original URL live in the parent share. Here we return only
 * derived evidence. Failures never expose a raw URL, stderr or response. */
export async function enrichShareLink(
  rawUrl: string,
  options: Options,
  overrides: Partial<Dependencies> = {},
): Promise<Enrichment> {
  const deps: Dependencies = { read: readPublic, media: extractMedia, parse, ...overrides };
  if (options.mode === "off") return { status: "off", text: "" };
  const deadline = AbortSignal.timeout(90_000);
  const signal = options.signal ? AbortSignal.any([options.signal, deadline]) : deadline;
  const full = options.mode === "full";
  try {
    signal.throwIfAborted();
    if (!URL.canParse(rawUrl)) throw new Refused();
    const url = new URL(rawUrl);
    checkPage(url);
    const initial = mediaTarget(url);
    const finishPost = async (page: URL, result: Article, helperThumbnail = false) => {
      const clean = finish(result);
      if (full && clean.status === "ok" && result.image && options.ocr) {
        const text = await postImageText(
          page,
          result.image,
          deps.read,
          options.ocr,
          signal,
          helperThumbnail,
        );
        if (text)
          return finish({ title: clean.title, text: [clean.text, "Image text", text].join("\n") });
      }
      return clean;
    };
    const enrichMedia = async (target: NonNullable<typeof initial>) => {
      let details: Article | undefined;
      if (full)
        try {
          details = await deps.media(target, options.cacheDir, deps.read, signal, options.language);
          if (!["twitter", "Reddit"].includes(target.extractor))
            return finishPost(target.page, details, true);
        } catch (error) {
          if (error instanceof Refused || hasUnconfirmedProcessCleanup(error)) throw error;
          signal.throwIfAborted();
        }
      const card = await preview(target, deps, signal, full).catch((error: unknown) => {
        if (error instanceof Refused || hasUnconfirmedProcessCleanup(error)) throw error;
        signal.throwIfAborted();
        return undefined;
      });
      if (card && details)
        return finishPost(target.page, {
          title: card.title || details.title,
          image: card.image || details.image,
          text: [card.text, details.text].filter(Boolean).join("\n"),
        });
      if (card) return finishPost(target.page, card);
      if (details) return finishPost(target.page, details, true);
      return undefined;
    };
    if (initial) {
      const result = await enrichMedia(initial);
      if (result) return result;
    }
    let music = musicPage(url);
    // Even the static fallback uses the public item URL without tracking
    // parameters. A media page must never redirect into the file OCR path.
    let mediaPage = !!initial;
    let story = storyPath(url);
    const resource = await deps.read(initial?.page ?? url, {
      check: (candidate) => {
        checkPage(candidate);
        story ??= storyPath(candidate);
        if (story && story !== storyPath(candidate)) throw new Error("Story unavailable");
        music ||= musicPage(candidate);
        mediaPage ||= !!mediaTarget(candidate);
      },
      signal,
      limit: (type) => {
        if ((music || mediaPage) && !htmlTypes.includes(type)) return 0;
        if (htmlTypes.includes(type) || feedTypes.includes(type) || (type === "text/plain" && full))
          return 2 * 1024 * 1024;
        if (full && fileTypes.includes(type)) return fileLimit;
        return 0;
      },
    });
    signal.throwIfAborted();
    if (fileTypes.includes(resource.type)) {
      if (!full || music || mediaPage) throw new Refused();
      return file(resource);
    }
    checkText(resource.body);
    if (music || musicPage(resource.url)) {
      if (!htmlTypes.includes(resource.type)) throw new Refused();
      return finish(await deps.parse(resource, false, signal));
    }
    // Retain the public share identity separately when a short URL was
    // resolved. Never persist the redirect's query parameters or credentials.
    const resolved =
      !initial && resource.url.href.split("#")[0] !== url.href.split("#")[0]
        ? describeSharedLink(resource.url.href)
        : "";
    if (!initial) {
      const target = mediaTarget(resource.url);
      if (target) {
        const result = await enrichMedia(target);
        if (result) return { ...result, text: [resolved, result.text].filter(Boolean).join("\n") };
      }
    }
    if (resource.type === "text/plain" && full) return finish({ text: resource.body.toString() });
    if (!htmlTypes.includes(resource.type) && !feedTypes.includes(resource.type))
      throw new Refused();
    let result = await deps.parse(resource, full, signal);
    // Keep static evidence outside the browser's process and time budget.
    // A rendered access barrier still takes precedence over the public shell.
    if (full && result.render && !result.refused && htmlTypes.includes(resource.type)) {
      try {
        const rendered = await deps.parse(resource, true, signal, true);
        if (rendered.refused || rendered.unavailable || rendered.text.length > result.text.length)
          result = { ...rendered, title: rendered.title || result.title };
      } catch (error) {
        if (error instanceof Refused || hasUnconfirmedProcessCleanup(error)) throw error;
        signal.throwIfAborted();
      }
    }
    if (full && result.transcript && URL.canParse(result.transcript, resource.url)) {
      const transcript = new URL(result.transcript, resource.url);
      try {
        const check = (candidate: URL) => {
          if (
            candidate.origin !== resource.url.origin ||
            !/\.(?:txt|vtt)$/i.test(candidate.pathname)
          )
            throw new Refused();
          checkPage(candidate);
        };
        check(transcript);
        const { body, type } = await deps.read(transcript, {
          signal,
          check,
          limit: (type) => (["text/plain", "text/vtt"].includes(type) ? 1024 * 1024 : 0),
        });
        checkText(body);
        const raw = body.toString();
        const words =
          type === "text/vtt" || transcript.pathname.endsWith(".vtt") ? vtt(undefined, raw) : raw;
        if (words) result.text += "\nPublished transcript\n" + words;
      } catch {
        signal.throwIfAborted();
      }
    }
    if (
      full &&
      (/^(?:loading|loading\.{3}|loading…|please wait)$/i.test(result.text.trim()) ||
        (/^(?:Instagram|Reddit|X|TikTok - Make Your Day)$/i.test(result.title ?? "") &&
          !result.text.trim().replace(/^(?:instagram|reddit|x|tiktok)$/i, "")))
    )
      return { status: "unavailable", text: "" };
    const saved = await finishPost(resource.url, result);
    if (saved.status === "ok" && resolved)
      saved.text = [resolved, saved.text].filter(Boolean).join("\n");
    return saved;
  } catch (error) {
    options.signal?.throwIfAborted();
    if (hasUnconfirmedProcessCleanup(error)) throw error;
    return { status: error instanceof Refused ? "blocked" : "unavailable", text: "" };
  }
}
