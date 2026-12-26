// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { DOMParser } from "linkedom";
import { capCapturedText, redactSecrets } from "@omnesis/provider-web/redact-secrets";
import { linkedInPost, storyPath } from "./identity.js";

export interface Article {
  unavailable?: boolean;
  image?: string;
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
  "item",
  "mainEntity",
  "caption",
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
export function article(html: string, full: boolean, music = false, url?: URL): Article {
  const document = new DOMParser().parseFromString(html, "text/html");
  const restricted = document.querySelector(
    'input[type="password" i],input[autocomplete="one-time-code" i],input[autocomplete^="cc-" i]',
  );
  const metadata = new Map<string, string>();
  const published = restricted ? document.head : document;
  for (const tag of published.querySelectorAll("meta")) {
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
  const unavailable = { unavailable: true, text: "" };
  const challenge =
    /^(?:client challenge|just a moment|access denied|attention required|robot check|security verification|pardon our interruption|are you a robot|please verify you are human|checking your browser|captcha|verify (?:that )?you are human)(?:$|[.!?…|: -])/i;
  if (
    [
      title,
      normalize(document.querySelector("title")?.textContent ?? ""),
      normalize(document.querySelector("h1")?.textContent ?? ""),
    ].some((t) => challenge.test(t))
  )
    return unavailable;

  const canonical = metadata.get("og:url");
  const page = canonical && URL.canParse(canonical) ? new URL(canonical) : undefined;
  const samePath =
    url &&
    page &&
    page.origin === url.origin &&
    page.pathname.replace(/\/$/, "") === url.pathname.replace(/\/$/, "");
  // A site-wide sign-in widget accompanies public LinkedIn posts. Accept only
  // the matching publisher card, never a DOM or form from a restricted page.
  if (
    url &&
    linkedInPost(url) &&
    !document.querySelector('input[autocomplete="one-time-code" i],input[autocomplete^="cc-" i]')
  ) {
    const description = metadata.get("og:description");
    // The share and activity identifiers can differ. Both publisher-declared
    // addresses must agree on a single activity by the same account and slug.
    const alias =
      page &&
      page.origin === url.origin &&
      linkedInPost(page) &&
      document.head.querySelector('link[rel="canonical"]')?.getAttribute("href") === canonical &&
      /-(?:share|ugcPost)-\d{16,20}-/.test(url.pathname) &&
      /-activity-\d{16,20}-/.test(page.pathname) &&
      page.pathname.split(/-activity-\d{16,20}-/)[0] ===
        url.pathname.split(/-(?:share|ugcPost)-\d{16,20}-/)[0];
    if (
      (samePath || alias) &&
      metadata.get("og:type") === "article" &&
      metadata.has("og:title") &&
      description &&
      !/\blyrics?\b/i.test(title)
    ) {
      return { title, text: description, image: full ? metadata.get("og:image") : undefined };
    }
    if (!restricted) return unavailable;
  }
  if (restricted) return { refused: true, text: "" };

  if (url && storyPath(url)) {
    if (
      !samePath ||
      !["article", "video.other"].includes(metadata.get("og:type") ?? "") ||
      !metadata.get("og:description") ||
      !/^\/stories\/[\w.]+\/\d+\/?$/.test(url.pathname)
    )
      return unavailable;
  }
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
  let seen = 0;
  for (const script of document.querySelectorAll('script[type="application/ld+json"]')) {
    if (++seen > 8) break;
    const text = script.textContent;
    if (text && text.length <= 256_000) for (const line of structured(text, full)) parts.add(line);
  }
  if (full) {
    for (const tag of document.querySelectorAll(
      'script,style,noscript,svg,canvas,iframe,form,button,dialog,nav,aside,footer,template,[hidden],[aria-hidden="true"],[role="navigation"]',
    ))
      tag.remove();
    const main = document.querySelector('main,[role="main"]') ?? document.body;
    const articles = main.querySelectorAll("article");
    const root = articles.length === 1 ? articles[0]! : main;
    for (const tag of root.querySelectorAll("figure img[alt]")) {
      const alt = tag.getAttribute("alt")?.trim();
      if (alt && !/^https?:/i.test(alt)) tag.replaceWith(alt.slice(0, 512), "\n");
    }
    for (const tag of root.querySelectorAll(
      "h1,h2,h3,h4,h5,h6,article,div,p,section,li,tr,td,br,figure,figcaption,blockquote,dt,dd,time",
    ))
      tag.after("\n");
    const content = (root?.textContent ?? "").split("\n").map(normalize).filter(Boolean).join("\n");
    if (
      content.length < 1200 &&
      /(?:verify (?:that )?you are (?:a )?human|checking (?:your browser|if the site connection is secure)|enable javascript and cookies to continue|system maintenance is in progress)/i.test(
        normalize(content),
      )
    )
      return unavailable;
    if (content) parts.add(content);
  }
  return {
    title: title ? redactSecrets(title) : undefined,
    text: redactSecrets(capCapturedText([...parts].join("\n"))),
    image: full ? metadata.get("og:image") || metadata.get("twitter:image") : undefined,
    render: full,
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
