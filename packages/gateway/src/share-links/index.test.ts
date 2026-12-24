// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it, vi } from "vitest";
import { article } from "./article.js";
import { Refused, type ReadPublic } from "./public.js";
import { enrichShareLink } from "./index.js";

const url = "https://news.example.org/story";
const video = "https://youtu.be/abcdefghijk?t=42";
const full = { mode: "full", cacheDir: "unused" } as const;
const metadata = { ...full, mode: "metadata" } as const;
const html =
  '<html><head><title>Heading</title><meta property="og:title" content="Page title"><meta name="author" content="Example"><meta name="description" content="Publisher summary"></head><body><nav>Skip me</nav><article><h1>Intro</h1><p>Full content with <em>emphasis</em>.</p><script>throw new Error("not content")</script><footer>Ignore footer</footer></article></body></html>';

function response(type: string, text: string | Buffer) {
  return vi.fn<ReadPublic>(async (uri, { limit, check }) => {
    check?.(uri);
    const body = Buffer.from(text);
    if (body.length > limit(type)) throw new Error("size");
    return { body, type, url: uri };
  });
}

describe("enrichShareLink", () => {
  it("never performs network, parser or helper work when disabled", async () => {
    const read = vi.fn(),
      media = vi.fn(),
      parse = vi.fn();
    expect(await enrichShareLink(video, { ...full, mode: "off" }, { read, media, parse })).toEqual({
      status: "off",
      text: "",
    });
    for (const spy of [read, media, parse]) expect(spy).not.toHaveBeenCalled();
  });
  it("checks access before choosing a media adapter", async () => {
    const read = vi.fn(),
      media = vi.fn();
    const result = await enrichShareLink(video + "&token=not-a-real-token", full, { read, media });
    expect(result).toEqual({ status: "blocked", text: "" });
    expect(read).not.toHaveBeenCalled();
    expect(media).not.toHaveBeenCalled();
  });
  it("propagates cancellation without starting a request", async () => {
    const read = vi.fn();
    await expect(
      enrichShareLink(url, { ...full, signal: AbortSignal.abort() }, { read }),
    ).rejects.toThrow();
    expect(read).not.toHaveBeenCalled();
  });
  it("extracts a clean article in the actual isolated parser", async () => {
    const result = await enrichShareLink(url, full, { read: response("text/html", html) });
    expect(result).toMatchObject({ status: "ok", title: "Page title" });
    expect(result.text).toContain("Intro\nFull content with emphasis.");
    expect(result.text).not.toMatch(/Skip me|not content|Ignore footer/);
  }, 25_000);
  it("metadata mode keeps attribution and excludes body text", async () => {
    const result = await enrichShareLink(url, metadata, { read: response("text/html", html) });
    expect(result).toMatchObject({
      status: "ok",
      title: "Page title",
      text: "Example\nPublisher summary",
    });
  }, 25_000);
  it("returns no content from a password form", async () => {
    const result = await enrichShareLink(url, full, {
      read: response(
        "text/html",
        '<html><body><input type="password"><p>private</p></body></html>',
      ),
    });
    expect(result).toEqual({ status: "blocked", text: "" });
  }, 25_000);
  it("uses bounded known-provider oEmbed in metadata mode and ignores embed HTML", async () => {
    const read = response(
      "application/json",
      JSON.stringify({
        title: "Sample",
        author_name: "Channel",
        html: "<script>irrelevant()</script>",
      }),
    );
    const media = vi.fn();
    expect(await enrichShareLink(video, metadata, { read, media })).toEqual({
      status: "ok",
      title: "Sample",
      text: "Channel",
    });
    expect(media).not.toHaveBeenCalled();
    const [endpoint, { check }] = read.mock.calls[0]!;
    expect(endpoint.hostname).toBe("www.youtube.com");
    expect(endpoint.searchParams.get("url")).toBe("https://www.youtube.com/watch?v=abcdefghijk");
    expect(() => check!(new URL("https://other.example.org/"))).toThrow(Refused);
  });
  it("falls back from an unavailable media helper and preview endpoint to ordinary HTML", async () => {
    const media = vi.fn().mockRejectedValue(new Error("unavailable"));
    const read = response("text/html", html);
    const result = await enrichShareLink(video, full, { read, media });
    expect(result.title).toBe("Page title");
    expect(media).toHaveBeenCalledOnce();
    expect(read).toHaveBeenCalledTimes(2);
  }, 25_000);
  it("does not mask a refusal with a different strategy or leak stderr", async () => {
    const read = vi.fn();
    expect(
      await enrichShareLink(video, full, {
        read,
        media: async () => {
          throw new Refused();
        },
      }),
    ).toEqual({ status: "blocked", text: "" });
    expect(read).not.toHaveBeenCalled();
    expect(
      await enrichShareLink(url, full, {
        read: async () => {
          throw new Error("raw URL and credentials");
        },
      }),
    ).toEqual({ status: "unavailable", text: "" });
  });
  it("passes through direct files only in full mode after validating content type and bytes", async () => {
    const bytes = Buffer.from("%PDF-1.7\nfixture");
    const read = response("application/pdf", bytes);
    expect(await enrichShareLink(url, metadata, { read })).toEqual({
      status: "unavailable",
      text: "",
    });
    expect((await enrichShareLink(url, full, { read })).file).toEqual({
      name: "Shared link.pdf",
      bytes,
      mimeType: "application/pdf",
    });
    expect(
      (await enrichShareLink(url, full, { read: response("application/pdf", html) })).status,
    ).toBe("blocked");
    const png = Buffer.from("89504e470d0a1a0a0000000d", "hex");
    expect(
      (await enrichShareLink(url, full, { read: response("image/png", png) })).file?.bytes,
    ).toEqual(png);
    expect((await enrichShareLink(url, full, { read: response("image/jpeg", png) })).status).toBe(
      "blocked",
    );
  });
  it.each([
    "audio/mpeg",
    "video/mp4",
    "application/octet-stream",
    "image/svg+xml",
    "application/zip",
  ])("refuses %s before receiving payload bytes", async (type) => {
    const read: ReadPublic = async (uri) => ({ body: Buffer.from("x"), type, url: uri });
    const checked = vi.fn(read);
    await enrichShareLink(url, full, { read: checked });
    expect(checked.mock.calls[0]![1].limit(type)).toBe(0);
  });
});

describe("structured public content", () => {
  it("extracts JSON-LD fields and ignores arbitrary raw or active data", () => {
    const page =
      '<html><head><script type="application/ld+json">{"@graph":[{"@type":"Recipe","name":"Toast","recipeIngredient":["2 slices"],"recipeInstructions":[{"text":"<b>Toast</b> well."}],"offers":{"price":"3.50","priceCurrency":"EUR"},"privateProperty":"private","url":"https://example.org/download"}]}</script></head><body></body></html>';
    const parsed = article(page, true);
    expect(parsed.text).toContain("recipeIngredient: 2 slices");
    expect(parsed.text).toContain("text: Toast well.");
    expect(parsed.text).toContain("priceCurrency: EUR");
    expect(parsed.text).not.toMatch(/private|download|<b>/);
    expect(article(page, false).text).toBe("name: Toast");
  });
  it("requests rendering only for a thin script-dependent full page", () => {
    const page = '<html><body><div id="root"></div><script src="/main.js"></script></body></html>';
    expect(article(page, false).render).toBe(false);
    expect(article(page, true).render).toBe(true);
    expect(article(page.replace("</div>", "Content ".repeat(30) + "</div>"), true).render).toBe(
      false,
    );
  });
});

describe("podcast sharing", () => {
  const feed =
    '<rss><channel><title>Studio notes</title><description>Series overview</description><item><guid>one</guid><title>First episode</title><enclosure url="https://example.org/audio.mp3"/></item><item><guid>two</guid><title>Second episode</title><description>Focal length</description><podcast:transcript type="text/vtt" url="/two.vtt"/></item></channel></rss>';
  it("retrieves only an identified episode’s same-origin text transcript", async () => {
    const read = response("application/rss+xml", feed);
    read.mockImplementationOnce(async (url) => ({
      url,
      type: "application/rss+xml",
      body: Buffer.from(feed),
    }));
    read.mockImplementationOnce(async (url, { check, limit }) => {
      expect(url.href).toBe("https://news.example.org/two.vtt");
      expect(limit("audio/mpeg")).toBe(0);
      expect(() => check!(new URL("https://other.example.org/next.vtt"))).toThrow(Refused);
      expect(() => check!(new URL("https://news.example.org/next.mp3"))).toThrow(Refused);
      return {
        url,
        type: "text/vtt",
        body: Buffer.from("WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nSample transcript"),
      };
    });
    const result = await enrichShareLink(url + "?episode=two", full, { read });
    expect(read).toHaveBeenCalledTimes(2);
    expect(result.title).toBe("Studio notes");
    expect(result.text).toContain("Second episode");
    expect(result.text).toContain("Sample transcript");
    expect(result.text).not.toContain("First episode");
  }, 25_000);
  it("does not expand a feed into every episode or retrieve enclosures", async () => {
    const read = response("application/rss+xml", feed);
    const result = await enrichShareLink(url, full, { read });
    expect(read).toHaveBeenCalledOnce();
    expect(result).toEqual({ status: "ok", text: "Series overview", title: "Studio notes" });
  }, 25_000);
});

describe("public social embeds", () => {
  it.each([
    ["https://x.com/example/status/123", "publish.twitter.com"],
    ["https://www.reddit.com/r/sample/comments/abc/fixture/def", "www.reddit.com"],
  ])(
    "preserves the exact post and discards active content for %s",
    async (link, host) => {
      const read = response(
        "application/json",
        JSON.stringify({
          author_name: "Sample author",
          html: '<blockquote>Exact quote.</blockquote><script src="https://example.org/script.js">ignored</script>',
        }),
      );
      const media = vi.fn().mockRejectedValue(new Error("text only"));
      const result = await enrichShareLink(link, full, { read, media });
      expect(result.text).toBe("Sample author\nExact quote.");
      expect(read).toHaveBeenCalledOnce();
      const [destination, limits] = read.mock.calls[0]!;
      expect(destination.hostname).toBe(host);
      expect(destination.searchParams.get("url")).toBe(link);
      expect(limits.limit("application/json")).toBe(65536);
      expect(limits.limit("text/html")).toBe(0);
      expect(() => limits.check!(new URL("/private", destination))).toThrow(Refused);
    },
    25_000,
  );
  it("leaves post text out of metadata mode", async () => {
    const read = response(
      "application/json",
      JSON.stringify({ author_name: "Sample", html: "<blockquote>Quote</blockquote>" }),
    );
    const parse = vi.fn();
    expect(
      (await enrichShareLink("https://x.com/example/status/123", metadata, { read, parse })).text,
    ).toBe("Sample");
    expect(parse).not.toHaveBeenCalled();
  });
});
