// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { DOMParser } from "linkedom";
import { capCapturedText, redactSecrets } from "@omnesis/provider-web/redact-secrets";

export interface Article {
  refused?: boolean;
  title?: string;
  text: string;
  render?: boolean;
  transcript?: string;
}

function normalize(raw: string): string {
  return raw.replace(/\s+/gu, " ").trim();
}

function plain(raw: string): string {
  if (!raw.includes("<") && !raw.includes("&")) return normalize(raw);
  const body = new DOMParser().parseFromString(
    "<html><body>" + raw + "</body></html>",
    "text/html",
  ).body;
  for (const tag of body.querySelectorAll("script,style,template")) tag.remove();
  return normalize(body.innerText);
}

// Do not save arbitrary JSON or recipe/product links. Select fields that
// answer useful questions and keep the publisher's units and wording.
const summaryFields = [
  "headline",
  "name",
  "description",
  "author",
  "publisher",
  "datePublished",
  "dateModified",
  "keywords",
  "duration",
  "episodeNumber",
  "partOfSeries",
];
const detailFields = [
  "articleBody",
  "abstract",
  "recipeIngredient",
  "recipeInstructions",
  "recipeYield",
  "prepTime",
  "cookTime",
  "totalTime",
  "brand",
  "model",
  "sku",
  "color",
  "size",
  "material",
  "priceSpecification",
  "areaServed",
  "eligibleRegion",
  "floorSize",
  "numberOfRooms",
  "numberOfBedrooms",
  "amenityFeature",
  "leaseLength",
  "jobLocationType",
  "applicantLocationRequirements",
  "employmentUnit",
  "educationRequirements",
  "workHours",
  "occupationalCategory",
  "recipeCuisine",
  "recipeCategory",
  "nutrition",
  "calories",
  "eventStatus",
  "organizer",
  "performer",
  "doorTime",
  "offers",
  "price",
  "priceCurrency",
  "validFrom",
  "validThrough",
  "availability",
  "startDate",
  "endDate",
  "location",
  "address",
  "streetAddress",
  "addressLocality",
  "addressRegion",
  "postalCode",
  "addressCountry",
  "hiringOrganization",
  "jobLocation",
  "baseSalary",
  "employmentType",
  "currency",
  "value",
  "minValue",
  "maxValue",
  "unitText",
  "text",
  "itemListElement",
  "dateCreated",
  "citation",
  "isPartOf",
  "volumeNumber",
  "issueNumber",
  "pagination",
  "identifier",
  "latitude",
  "longitude",
  "geo",
];

function structured(json: string, full: boolean): string[] {
  let data: unknown;
  try {
    data = JSON.parse(json);
  } catch {
    return [];
  }
  const selected = full ? [...summaryFields, ...detailFields] : summaryFields;
  const out: string[] = [];
  let budget = full ? 56_000 : 4096;
  function visit(value: unknown, field: string, depth: number) {
    if (depth > 6 || budget <= 0) return;
    if (Array.isArray(value)) {
      for (const item of value.slice(0, 100)) visit(item, field, depth + 1);
    } else if (value && typeof value === "object") {
      for (const [key, child] of Object.entries(value)) {
        if (key === "@graph" && depth <= 1) visit(child, field, depth + 1);
        else if (selected.includes(key)) visit(child, key, depth + 1);
      }
    } else if (field && (typeof value === "string" || typeof value === "number")) {
      const text = plain(String(value).slice(0, budget));
      if (!text || /^https?:\/\//i.test(text)) return;
      const line = field + ": " + text;
      out.push(line);
      budget -= line.length;
    }
  }
  visit(data, "", 0);
  return out;
}

/** Parse in a short-lived, heap-limited subprocess. Never inject this DOM
 * into the portal, execute its scripts or follow its discovered URLs. */
export function article(html: string, full: boolean, music = false): Article {
  const document = new DOMParser().parseFromString(html, "text/html");
  if (
    document.querySelector(
      'input[type="password" i],input[autocomplete="one-time-code" i],input[autocomplete^="cc-" i]',
    )
  )
    return { refused: true, text: "" };
  const metadata = new Map<string, string>();
  for (const tag of document.querySelectorAll("meta")) {
    const key = (tag.getAttribute("property") || tag.getAttribute("name"))?.toLowerCase();
    const value = tag.getAttribute("content");
    if (key && value && !metadata.has(key)) metadata.set(key, normalize(value).slice(0, 4096));
  }
  const title = normalize(
    metadata.get("og:title") ||
      metadata.get("twitter:title") ||
      document.querySelector("title")?.textContent ||
      document.querySelector("h1")?.textContent ||
      "",
  ).slice(0, 512);
  if (
    music ||
    metadata.get("og:type")?.startsWith("music.") ||
    /\blyrics?\b/i.test(title) ||
    /"@type"\s*:\s*"Music(?:Recording|Album|Playlist|Composition)"/i.test(html)
  ) {
    const credits = ["author", "music:musician", "music:album", "music:release_date"]
      .map((key) => metadata.get(key))
      .filter((value) => value && !/^https?:\/\//i.test(value));
    return { title, text: credits.join("\n") };
  }
  const parts = new Set<string>();
  for (const key of [
    "og:site_name",
    "author",
    "article:author",
    "article:section",
    "citation_title",
    "citation_author",
    "citation_doi",
    "citation_publication_date",
    "citation_journal_title",
    "content_warning",
    "product:price:amount",
    "product:price:currency",
    "product:availability",
    "article:published_time",
    "article:modified_time",
    "og:description",
    "twitter:description",
    "description",
    "keywords",
  ]) {
    const value = metadata.get(key);
    if (value && !/^https?:\/\//i.test(value)) parts.add(value);
  }
  const scripts = Boolean(
    document.querySelector("script[src],script:not([type]),script[type=module]"),
  );
  let seen = 0;
  for (const script of document.querySelectorAll('script[type="application/ld+json"]')) {
    if (++seen > 8) break;
    const text = script.textContent;
    if (text && text.length <= 256_000) for (const line of structured(text, full)) parts.add(line);
  }
  let content = "";
  if (full) {
    for (const tag of document.querySelectorAll(
      'script,style,noscript,svg,canvas,iframe,form,button,dialog,nav,aside,footer,template,[hidden],[aria-hidden="true"],[role="navigation"]',
    ))
      tag.remove();
    const root =
      document.querySelector("article") ??
      document.querySelector('main,[role="main"]') ??
      document.body;
    for (const tag of root.querySelectorAll("h1,h2,h3,h4,h5,h6,div,p,section,li,tr,td,br"))
      tag.after("\n");
    content = (root?.textContent ?? "").split("\n").map(normalize).filter(Boolean).join("\n");
    if (content) parts.add(content);
  }
  return {
    title: title ? redactSecrets(title) : undefined,
    text: redactSecrets(capCapturedText([...parts].join("\n"))),
    render: full && scripts && content.length < 120,
  };
}

/** A shared RSS/Atom feed is evidence about one series. Only use an
 * episode when explicitly identified or unambiguous. Never follow an
 * enclosure, alternate feed, or next-page link. */
export function podcast(xml: string, full: boolean, url: URL): Article {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) return { text: "", refused: true };
  const doc = new DOMParser().parseFromString(xml, "text/xml");
  const channel = doc.querySelector("rss > channel,feed");
  if (!channel) return { text: "" };
  type Container = typeof channel;
  const value = (element: Container, keys: string[]) => {
    for (const child of element.children) {
      if (keys.includes(child.localName) && child.textContent)
        return plain(child.textContent.slice(0, 16_000));
    }
    return "";
  };
  const title = value(channel, ["title"]);
  const parts = [
    value(channel, ["itunes:author", "author"]),
    value(channel, ["description", "subtitle"]),
  ];
  const items = channel.querySelectorAll("item,entry");
  const selector = url.searchParams.get("episode") ?? url.searchParams.get("guid");
  let transcript: string | undefined;
  for (const item of items) {
    if (selector ? value(item, ["guid", "id"]) !== selector : items.length !== 1) continue;
    parts.push(
      value(item, ["title"]),
      value(item, ["pubDate", "published"]),
      value(item, ["itunes:duration"]),
    );
    if (full) {
      parts.push(value(item, ["description", "itunes:summary", "summary", "content"]));
      for (const child of item.children) {
        if (
          child.localName === "podcast:transcript" &&
          ["text/plain", "text/vtt"].includes(child.getAttribute("type") ?? "")
        ) {
          transcript = child.getAttribute("url") ?? undefined;
          break;
        }
      }
    }
    break;
  }
  return { title, text: parts.filter(Boolean).join("\n"), transcript };
}
