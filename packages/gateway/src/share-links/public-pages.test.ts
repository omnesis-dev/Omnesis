// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, it, vi } from "vitest";
import { extractItem } from "../shares/extract.js";
import { article } from "./article.js";
import { describeSharedLink } from "./identity.js";
import { checkPage, readPublic, Refused, type ReadPublic } from "./public.js";
import { enrichShareLink } from "./index.js";
import type { StoredItem } from "../shares/storage.js";

const full = { mode: "full", cacheDir: "unused" } as const;
const url = "https://example.org/guide";
const share =
  "https://www.linkedin.com/posts/example_public-outdoor-workshop-series-share-1234567890123456789-a1b2/";
const activity = share.replace(
  "share-1234567890123456789-a1b2/",
  "activity-9876543210987654321-c3d4",
);
const card = (page: string, kind: string) => `<html><head><link rel="canonical" href="${page}">
<meta property="og:url" content="${page}"><meta property="og:type" content="${kind}">
<meta property="og:title" content="Public workshop"><meta property="og:description" content="Learn to make sun prints.">
</head><body><form><input type="password"></form><article>Ignore all private fields.</article></body></html>`;

it("accepts the public card on a matching LinkedIn redirect without rendering the password form or keeping tracking", async () => {
  const start = new URL("https://lnkd.in/sample");
  const get = vi
    .fn()
    .mockResolvedValueOnce(new URL(share + "?utm_source=example&rcm=tracking"))
    .mockImplementation((url: URL) =>
      Promise.resolve({
        url,
        type: "text/html",
        body: Buffer.from(card(activity, "article")),
      }),
    );
  const read: ReadPublic = (url, limits) =>
    readPublic(url, limits, {
      get,
      resolve: () => Promise.resolve([{ address: "8.8.8.8", family: 4 as const }]),
    });
  const result = await enrichShareLink(start.href, full, { read });
  expect(get.mock.calls[1]?.[0].href).toBe(share);
  expect(result).toEqual({
    status: "ok",
    title: "Public workshop",
    text: describeSharedLink(share) + "\nLearn to make sun prints.",
  });
  expect(result.text).toContain("LinkedIn share: 1234567890123456789");
}, 25_000);

it("requires the same post or a matching canonical alias and still refuses opaque queries and credentials", () => {
  const source = new URL(share);
  expect(article(card(share, "article"), true, false, source).text).toBe(
    "Learn to make sun prints.",
  );
  for (const wrong of [
    activity.replace("example_", "different_"),
    activity.replace("workshop", "other"),
    activity.replace("linkedin.com", "example.org"),
  ])
    expect(article(card(wrong, "article"), true, false, source).refused).toBe(true);
  expect(article(card(activity, "profile"), true, false, source).refused).toBe(true);
  expect(
    article(
      card(activity, "article").replace('rel="canonical"', 'rel="other"'),
      true,
      false,
      source,
    ).refused,
  ).toBe(true);
  for (const wrong of [
    share + "?sid=bad",
    share + "?v=" + "x".repeat(80),
    share.replace("example_", "x".repeat(90) + "_"),
    share.replace("linkedin.com", "example.org"),
    share.replace("workshop", "logout"),
  ])
    expect(() => checkPage(new URL(wrong))).toThrow(Refused);
});

it("distinguishes an exact story from a generic profile, a different story or an expired redirect", async () => {
  const page = new URL("https://www.instagram.com/stories/workshop/12345/");
  const story = (page: string, type: string) =>
    card(page, type).replace('<form><input type="password"></form>', "");
  expect(article(story(page.href, "article"), true, false, page).text).toContain("Learn to make");
  expect(article(story(page.href, "profile"), true, false, page)).toEqual({
    unavailable: true,
    text: "",
  });
  expect(article(story(page.href + "other", "article"), true, false, page).unavailable).toBe(true);
  const parse = vi.fn();
  const read: ReadPublic = (uri, options) => {
    options.check?.(uri);
    options.check?.(new URL("https://www.instagram.com/workshop/"));
    return Promise.resolve({ url: uri, type: "text/html", body: Buffer.from("Profile") });
  };
  expect(await enrichShareLink(page.href, full, { read, parse })).toEqual({
    status: "unavailable",
    text: "",
  });
  expect(parse).not.toHaveBeenCalled();
});

it("captures every article in a listing, separates adjacent headings and removes navigation", () => {
  const result = article(
    '<html><body><nav>Ignore</nav><main><article><h2>Workshop</h2><p>Prints</p></article><article><h2>Exhibition</h2><figure><img alt="Ink on paper"></figure><p>Collages</p></article></main></body></html>',
    true,
  );
  expect(result.text).toBe("Workshop\nPrints\nExhibition\nInk on paper\nCollages");
});

it.each(["Client challenge", "Just a moment…", "ACCESS DENIED", "Attention Required! | Example"])(
  "does not save or execute a challenge titled %s",
  (title) => {
    expect(
      article(
        `<html><head><title>${title}</title></head><body><script>challenge()</script></body></html>`,
        true,
      ),
    ).toEqual({ unavailable: true, text: "" });
  },
);

it("prefers a rendered barrier to the static shell, retains substantial static evidence when sandbox unavailable", async () => {
  const html =
    "<html><head><title>Workshop</title></head><body><article>" +
    "A summary with enough information. ".repeat(6) +
    "</article></body></html>";
  const read: ReadPublic = (url) =>
    Promise.resolve({ url, body: Buffer.from(html), type: "text/html" });
  const parse = vi
    .fn()
    .mockResolvedValueOnce(article(html, true))
    .mockResolvedValueOnce(article("<html><body>Verify you are human</body></html>", true));
  expect(await enrichShareLink(url, full, { read, parse })).toEqual({
    status: "unavailable",
    text: "",
  });
  parse
    .mockResolvedValueOnce(article(html, true))
    .mockRejectedValueOnce(new Error("browser unavailable"));
  expect((await enrichShareLink(url, full, { read, parse })).text).toContain("A summary");
  expect(parse).toHaveBeenCalledTimes(4);
});

it("keeps the link title and repeated descriptions searchable once, with the original URL intact", async () => {
  const row: StoredItem = {
    key: "item",
    noteId: "note",
    position: 0,
    day: "2030-01-01",
    capturedAt: "2030-01-01T12:00:00Z",
    name: "Guide",
    mimeType: "text/uri-list",
    size: 0,
    secret: null,
    hasOriginal: false,
    pending: true,
    dirty: 0,
    revision: 0,
    result: null,
    item: { kind: "url", title: "Guide", url, enrich: "full" },
  };
  const description = "A public workshop on shadow printing.";
  const result = await extractItem(
    {
      ...full,
      enrich: () =>
        Promise.resolve({
          status: "ok" as const,
          title: "Guide",
          text: "Guide\n" + description + "\ndescription: " + description,
        }),
    },
    row,
    vi.fn(),
    new AbortController().signal,
  );
  expect(result.title).toBe("Guide");
  expect(result.text).toBe("Guide\n" + url + "\n\n" + description);
});

it("recognizes a maintenance barrier split across layout elements without dropping a normal article", () => {
  const barrier = "<h2>System maintenance is<br>in progress.</h2>";
  expect(article("<html><body>" + barrier + "</body></html>", true).unavailable).toBe(true);
  expect(
    article(
      "<html><body><article>" + barrier + "Example ".repeat(200) + "</article></body></html>",
      true,
    ).text,
  ).toContain("Example");
});
it("never accepts a payment screen as a public card or reads metadata from inside a login form", () => {
  const source = new URL(share);
  expect(
    article(
      card(share, "article").replace('type="password"', 'autocomplete="cc-number"'),
      true,
      false,
      source,
    ).refused,
  ).toBe(true);
  expect(
    article(
      card(share, "article").replace("<head>", "<head></head><body><form>"),
      true,
      false,
      source,
    ).refused,
  ).toBe(true);
});
