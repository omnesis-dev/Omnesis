// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, test } from "vitest";
import { activityId, dayOf, normalizeActivity, unwrapGoogleRedirect } from "./activity.js";
import { buildDayDocuments } from "./documents.js";
import { isPrivateAddress } from "./private-address.js";
import { RESOURCES, resourceScope, resourcesFromScope } from "./resources.js";
import { activityRow, googleActivitySchema } from "./schemas.js";
import { googleActivityStateSpec, emptyCursor } from "./state.js";
import type { ProviderId, SourceId } from "@omnesis/types";

const ACCOUNT = "maya.reeves@example.com";

test("reads a record in the shape Google documents", () => {
  const event = normalizeActivity(
    {
      header: "YouTube",
      title: "Watched sourdough starter basics",
      titleUrl: "https://www.youtube.com/watch?v=abc123",
      subtitles: [{ name: "riverside bakes", url: "https://www.youtube.com/channel/xyz" }, {}],
      details: [{ name: "From Google Ads" }],
      description: "  ",
      time: "2026-03-01T10:15:30.123+01:00",
      products: ["YouTube"],
    },
    "youtube",
    ACCOUNT,
  );
  expect(event).toMatchObject({
    product: "youtube",
    time: "2026-03-01T09:15:30.123Z",
    header: "YouTube",
    title: "Watched sourdough starter basics",
    titleUrl: "https://www.youtube.com/watch?v=abc123",
    subtitles: [{ name: "riverside bakes", url: "https://www.youtube.com/channel/xyz" }],
    details: ["From Google Ads"],
    description: null,
  });
  expect(event?.id).toMatch(/^[0-9a-f]{32}$/u);
});

test("a value with no title or no readable time is not a record", () => {
  expect(normalizeActivity({ time: "2026-03-01T10:00:00Z" }, "search", ACCOUNT)).toBeNull();
  expect(normalizeActivity({ title: "Searched for x" }, "search", ACCOUNT)).toBeNull();
  expect(normalizeActivity({ title: "x", time: "yesterday" }, "search", ACCOUNT)).toBeNull();
  expect(normalizeActivity(["x"], "search", ACCOUNT)).toBeNull();
  expect(normalizeActivity(null, "search", ACCOUNT)).toBeNull();
});

test("the id is the same for the same record and differs by account and product", () => {
  const raw = { title: "Searched for trail maps", time: "2026-03-01T10:00:00Z" };
  const first = normalizeActivity(raw, "search", ACCOUNT);
  const again = normalizeActivity({ ...raw, time: "2026-03-01T11:00:00+01:00" }, "search", ACCOUNT);
  expect(again?.id).toBe(first?.id);
  expect(normalizeActivity(raw, "maps", ACCOUNT)?.id).not.toBe(first?.id);
  expect(normalizeActivity(raw, "search", "jamie.lopez@example.com")?.id).not.toBe(first?.id);
  expect(first?.id).toBe(
    activityId(ACCOUNT, "search", "2026-03-01T10:00:00.000Z", raw.title, null),
  );
});

test("a Google redirect is stored as the page it leads to", () => {
  expect(
    unwrapGoogleRedirect("https://www.google.com/url?q=https://example.org/recipes&usg=abc"),
  ).toBe("https://example.org/recipes");
  expect(unwrapGoogleRedirect("https://www.google.com/search?q=trail+maps")).toBe(
    "https://www.google.com/search?q=trail+maps",
  );
  expect(unwrapGoogleRedirect("https://www.google.com/url?q=javascript:alert(1)")).toBe(
    "https://www.google.com/url?q=javascript:alert(1)",
  );
  expect(unwrapGoogleRedirect("not a url")).toBe("not a url");
  // A link that is not http is not kept as the record's page.
  expect(
    normalizeActivity(
      { title: "Used an app", time: "2026-03-01T10:00:00Z", titleUrl: "intent://x" },
      "play",
      ACCOUNT,
    )?.titleUrl,
  ).toBeNull();
});

test("a row carries every column the schema declares", () => {
  const event = normalizeActivity(
    {
      title: "Searched for trail maps",
      time: "2026-03-01T23:59:59Z",
      subtitles: [{ name: "one" }, { name: "two" }],
    },
    "search",
    ACCOUNT,
  );
  if (!event) throw new Error("expected a record");
  const row = activityRow(event, ACCOUNT);
  expect(Object.keys(row).sort()).toEqual(googleActivitySchema.columns.map((c) => c.name).sort());
  expect(row).toMatchObject({
    account: ACCOUNT,
    day: "2026-03-01",
    subtitle: "one · two",
    detail: null,
  });
  expect(dayOf(event.time)).toBe("2026-03-01");
});

test("the granted products are read from the scope Google returns", () => {
  expect(
    resourcesFromScope(`${resourceScope("youtube")} ${resourceScope("search")} other`),
  ).toEqual(["search", "youtube"]);
  expect(resourcesFromScope(undefined)).toEqual([]);
  expect(new Set(RESOURCES.map(resourceScope)).size).toBe(RESOURCES.length);
});

test("a day is one document with one item per record", () => {
  const documents = buildDayDocuments({
    product: "search",
    day: "2026-03-01",
    ctx: {
      sourceId: "google-activity:test" as SourceId,
      providerId: "google-activity" as ProviderId,
    },
    activities: [
      {
        id: "a1",
        time: "2026-03-01T09:05:00.000Z",
        title: "Searched for trail maps",
        titleUrl: "https://www.google.com/search?q=trail+maps",
        subtitle: null,
        detail: null,
      },
      {
        id: "a2",
        time: "2026-03-01T09:06:00.000Z",
        title: "Visited the riverside trails page",
        titleUrl: "https://example.org/trails",
        subtitle: "example.org",
        detail: "From Google Ads",
      },
    ],
  });
  expect(documents).toHaveLength(1);
  const [doc] = documents;
  expect(doc).toMatchObject({
    externalId: "search:2026-03-01",
    title: "Google Search activity — 2026-03-01",
    metadata: {
      documentType: "activity-log",
      rollingAggregate: true,
      tags: ["Google Search"],
      extra: { date: "2026-03-01", resource: "search", itemCount: 2 },
    },
  });
  expect(doc?.content).toContain("**Total:** 2 activities");
  expect(doc?.content).toContain(
    "- 09:06 Visited the riverside trails page (example.org) [From Google Ads] https://example.org/trails",
  );
  const items = doc?.items?.items ?? [];
  expect(items.map((item) => item.id)).toEqual(["a1", "a2"]);
  const first = items[0];
  expect(doc?.content.slice(first?.textStart, first?.textEnd)).toBe("Searched for trail maps");
});

test("a long day is split into parts that keep every record", () => {
  const activities = Array.from({ length: 4000 }, (_, index) => ({
    id: `id-${index}`,
    time: `2026-03-01T${String(Math.floor(index / 200)).padStart(2, "0")}:00:00.000Z`,
    title: `Searched for ${"long query ".repeat(8)}${index}`,
    titleUrl: null,
    subtitle: null,
    detail: null,
  }));
  const documents = buildDayDocuments({
    product: "search",
    day: "2026-03-01",
    ctx: {
      sourceId: "google-activity:test" as SourceId,
      providerId: "google-activity" as ProviderId,
    },
    activities,
    truncated: true,
  });
  expect(documents.length).toBeGreaterThan(1);
  expect(documents[0]?.title).toMatch(/\(part 1 of \d+\)$/u);
  expect(documents[0]?.content).toContain("more than 4000 activities");
  const total = documents.reduce((sum, doc) => sum + (doc.items?.items.length ?? 0), 0);
  expect(total).toBe(4000);
});

test("the cursor is accepted in its own shape and refused in any other", () => {
  const cursor = {
    ...emptyCursor(),
    resources: {
      search: {
        job: { id: "job-1", requestedAt: "2026-03-01T00:00:00.000Z", retries: 0 },
        staged: { stageId: "s", chunks: 2, next: 1, coversThrough: "2026-03-01T00:00:00.000Z" },
        storedThrough: "2026-02-28T00:00:00.000Z",
      },
    },
    pendingDocuments: ["activity|search|2026-03-01"],
    stored: 12,
  };
  expect(googleActivityStateSpec.decode(cursor)).toEqual(cursor);
  expect(googleActivityStateSpec.decode(null)).toBeNull();
  expect(googleActivityStateSpec.decode({ ...cursor, pendingDocuments: [1] })).toBeNull();
  expect(googleActivityStateSpec.decode({ ...cursor, resources: { gmail: {} } })).toBeNull();
  expect(
    googleActivityStateSpec.decode({ ...cursor, resources: { search: { job: { id: 1 } } } }),
  ).toBeNull();
  expect(googleActivityStateSpec.decode({ ...cursor, stored: "12" })).toBeNull();
});

function dayOfVisits(
  product: "chrome" | "maps" | "search",
  visits: Array<[time: string, title: string, url: string | null]>,
) {
  return buildDayDocuments({
    product,
    day: "2026-03-01",
    ctx: {
      sourceId: "google-activity:test" as SourceId,
      providerId: "google-activity" as ProviderId,
    },
    activities: visits.map(([time, title, titleUrl], index) => ({
      id: `v${index}`,
      time: `2026-03-01T${time}:00.000Z`,
      title,
      titleUrl,
      subtitle: null,
      detail: null,
    })),
  });
}

test("repeat visits to a page share one line with a count, under the first visit's id", () => {
  const [doc] = dayOfVisits("chrome", [
    ["09:00", "Visited ferry times", "https://example.org/ferry?day=1"],
    ["09:05", "Visited tide tables", "https://example.org/tides"],
    ["11:30", "Visited ferry times", "https://example.org/ferry?day=2"],
    ["12:00", "Visited ferry times", "https://example.org/other-ferry"],
  ]);
  expect(doc?.content).toContain("**Total:** 4 activities (times in UTC), repeats shown once");
  expect(doc?.content).toContain(
    "- 09:00 Visited ferry times (2 times, last at 11:30) https://example.org/ferry?day=1",
  );
  expect(doc?.items?.items.map((item) => item.id)).toEqual(["v0", "v1", "v3"]);
});

test("map records that read the same share a line whatever view they link to", () => {
  const [doc] = dayOfVisits("maps", [
    ["09:00", "Viewed area around the harbour", "https://www.google.com/maps/@1,2,15z"],
    ["09:01", "Viewed area around the harbour", "https://www.google.com/maps/@1,3,16z"],
  ]);
  expect(doc?.items?.items).toHaveLength(1);
  expect(doc?.content).toContain("(2 times, last at 09:01)");
});

test("a repeated search stays two records", () => {
  const [doc] = dayOfVisits("search", [
    ["09:00", "Searched for trail maps", null],
    ["09:10", "Searched for trail maps", null],
  ]);
  expect(doc?.items?.items).toHaveLength(2);
});

test("pages on a private network are counted but not listed, and make no document alone", () => {
  const router: [string, string, string] = ["08:00", "Visited router", "http://router.lan/"];
  const [doc] = dayOfVisits("chrome", [
    router,
    ["09:00", "Visited ferry times", "https://example.org/ferry"],
  ]);
  expect(doc?.content).not.toContain("router");
  expect(doc?.content).toContain("1 activity (times in UTC), 1 on private networks not listed");
  expect(dayOfVisits("chrome", [router])).toEqual([]);
});

test("private addresses are told from public ones", () => {
  for (const url of [
    "http://localhost:3000/a",
    "http://nas/files",
    "http://printer.local/",
    "https://box.tail0000.ts.net:8443/",
    "http://127.0.0.1:8080/",
    "http://0.0.0.0:8080/",
    "http://build.internal/",
    "http://[::1]:5000/",
  ]) {
    expect(isPrivateAddress(url), url).toBe(true);
  }
  for (const url of [
    "https://example.com/localhost",
    "https://localhost.example.com/",
    "https://[2001:db8::1]/",
    "not an address",
  ]) {
    expect(isPrivateAddress(url), url).toBe(false);
  }
});
