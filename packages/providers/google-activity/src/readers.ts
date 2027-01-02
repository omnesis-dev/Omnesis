// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { normalizeActivity, activityId } from "./activity.js";
import { readCsvTable } from "./csv.js";
import { readKml } from "./kml.js";
import { withoutSecrets } from "./redact.js";
import { savedItemId } from "./saved-items.js";
import {
  asRecord,
  contentId,
  decodeEntities,
  httpUrl,
  isoFromMs,
  isoTime,
  text,
} from "./values.js";
import type { ActivityEvent } from "./activity.js";
import type { EntryReader } from "./archive.js";
import type { StagedRecord } from "./families.js";
import type { PlaceReview } from "./place-reviews.js";
import type { PlayPurchase } from "./play-purchases.js";
import type { Resource } from "./resources.js";
import type { SavedItem } from "./saved-items.js";

/** Where a reader puts what it reads. */
export interface RecordSink {
  /**
   * Keep one record. `at` is the instant the record happened, for a resource
   * the owner's age limit applies to; a record older than the limit is
   * dropped.
   */
  add(record: StagedRecord, at?: string): void;
  /** Count one entry that was not a record this reader knows. */
  unreadable(): void;
}

/**
 * Reads one resource's export. Google documents what each export holds but
 * not how its files are named, so a file is chosen by its extension and then
 * by what is in it, and a file that turns out to hold something else is
 * passed over.
 */
export interface ExportReader {
  /** The reader for one file, or `null` to pass the file over. */
  open(fileName: string): EntryReader | null;
  /** Called once every file is read, for a reader that needs them all first. */
  finish?(): void;
}

interface ReaderContext {
  resource: Resource;
  account: string;
  sink: RecordSink;
}

function extension(fileName: string): string {
  return /\.([a-z0-9]+)$/iu.exec(fileName)?.[1]?.toLowerCase() ?? "";
}

/** A file's name without its folders and extension. */
function baseName(fileName: string): string {
  const last = fileName.split("/").pop() ?? fileName;
  return last.replace(/\.[a-z0-9]+$/iu, "");
}

function parse(json: string): unknown {
  try {
    return JSON.parse(json) as unknown;
  } catch {
    return undefined;
  }
}

/**
 * A reader of JSON records, each parsed and handed to `read`; `false` counts it
 * unreadable. Only records under a member `accepts` knows are read; by default
 * every member is.
 */
function jsonRecords(
  sink: RecordSink,
  read: (raw: Record<string, unknown>) => boolean,
  accepts: (key: string | null) => boolean = () => true,
): ExportReader {
  return {
    open: (fileName) =>
      extension(fileName) === "json"
        ? {
            kind: "records",
            accepts,
            onRecord: (json) => {
              const raw = asRecord(parse(json));
              if (!raw || !read(raw)) sink.unreadable();
            },
          }
        : null,
  };
}

// ── My Activity ─────────────────────────────────────────────────────────

function activityReader({ resource, account, sink }: ReaderContext): ExportReader {
  return jsonRecords(sink, (raw) => {
    const event = normalizeActivity(raw, resource, account);
    if (event) sink.add(event, event.time);
    return event !== null;
  });
}

// ── Chrome ──────────────────────────────────────────────────────────────

/**
 * Browsing history: an object whose `Browser History` member lists visits,
 * each with a page title, its address and the time in microseconds. The
 * file's other members describe typed addresses and open tabs, which are not
 * visits and are passed over.
 */
function chromeHistoryReader({ resource, account, sink }: ReaderContext): ExportReader {
  const read = (raw: Record<string, unknown>): boolean => {
    const url = httpUrl(raw.url);
    const micros = Number(raw.time_usec);
    // Chrome's own pages and local files are not web history.
    if (!url) return text(raw.url) !== null;
    const time = micros > 0 ? isoFromMs(Math.round(micros / 1000)) : null;
    if (!time) return false;
    const title = `Visited ${text(raw.title) ?? url}`;
    const event: ActivityEvent = {
      id: activityId(account, resource, time, title, url),
      product: resource,
      time,
      header: "Chrome",
      title,
      titleUrl: url,
      subtitles: [],
      details: [],
      description: null,
    };
    sink.add(event, time);
    return true;
  };
  return jsonRecords(sink, read, (key) => key === null || key.toLowerCase() === "browser history");
}

/**
 * When a bookmark was added. The format counts seconds, but programs that
 * write it have used milliseconds and microseconds too; only one of the three
 * readings of a number falls in a plausible year.
 */
function bookmarkTime(value: string | null): string | null {
  let seconds = Number(value);
  if (!Number.isFinite(seconds) || seconds <= 0) return null;
  while (seconds > 1e11) seconds /= 1000;
  return isoFromMs(Math.round(seconds * 1000));
}

function attribute(attributes: string, name: string): string | null {
  const match = new RegExp(`\\b${name}\\s*=\\s*"([^"]*)"`, "iu").exec(attributes);
  return match ? decodeEntities(match[1] as string) : null;
}

/**
 * Bookmarks, in the page format browsers exchange them in: nested lists,
 * where a heading names a folder and the list after it holds what is inside.
 */
function chromeBookmarksReader({ resource, account, sink }: ReaderContext): ExportReader {
  return {
    open: (fileName) =>
      ["html", "htm"].includes(extension(fileName))
        ? {
            kind: "text",
            onText: (html) => {
              const folders: string[] = [];
              let heading: string | null = null;
              const tags = /<(\/?)(dl|h3|a)\b([^>]*)>(?:([^<]*)<\/(?:h3|a)>)?/giu;
              for (const [, closing, tag, attributes, inner] of html.matchAll(tags)) {
                const name = (tag as string).toLowerCase();
                if (name === "dl") {
                  if (closing) folders.pop();
                  else {
                    // The outermost list has no heading and is no folder.
                    folders.push(heading ?? "");
                    heading = null;
                  }
                } else if (name === "h3" && !closing) {
                  heading = decodeEntities(inner ?? "").trim();
                } else if (name === "a" && !closing) {
                  const url = httpUrl(attribute(attributes ?? "", "href"));
                  if (!url) continue;
                  const collection = folders.filter(Boolean).join(" / ");
                  const item: SavedItem = {
                    id: savedItemId(account, resource, collection, url),
                    kind: resource,
                    collection,
                    title: decodeEntities(inner ?? "").trim() || url,
                    url,
                    note: null,
                    addedAt: bookmarkTime(attribute(attributes ?? "", "add_date")),
                    address: null,
                    latitude: null,
                    longitude: null,
                  };
                  sink.add(item);
                }
              }
            },
          }
        : null,
  };
}

// ── Maps ────────────────────────────────────────────────────────────────

interface Place {
  /** `null` when Google gives no name, address or position, as for a place it no longer lists. */
  name: string | null;
  address: string | null;
  url: string | null;
  latitude: number | null;
  longitude: number | null;
  date: string | null;
  properties: Record<string, unknown>;
}

function coordinate(value: unknown): number | null {
  const number = typeof value === "string" ? Number(value) : value;
  return typeof number === "number" && Number.isFinite(number) ? number : null;
}

/**
 * One place from a GeoJSON feature. Google has written these with several
 * spellings of the same fields over the years, so each is looked for under
 * the names it has gone by.
 */
function readPlace(feature: Record<string, unknown>): Place {
  const properties = asRecord(feature.properties) ?? asRecord(feature.property) ?? {};
  const location = asRecord(properties.location) ?? asRecord(properties.Location) ?? {};
  const address = text(location.address) ?? text(location.Address) ?? text(properties.address);
  const name =
    text(location.name) ??
    text(location["Business Name"]) ??
    text(properties.name) ??
    text(properties.Title) ??
    address;

  let latitude: number | null = null;
  let longitude: number | null = null;
  const point = asRecord(feature.geometry)?.coordinates;
  const named = asRecord(point) ?? asRecord(location["Geo Coordinates"]);
  if (Array.isArray(point)) {
    // GeoJSON order: longitude first.
    longitude = coordinate(point[0]);
    latitude = coordinate(point[1]);
  } else if (named) {
    latitude = coordinate(named.latitude ?? named.Latitude ?? named.lat);
    longitude = coordinate(named.longitude ?? named.Longitude ?? named.lng);
  }
  // Google writes 0,0 for a place it has no position for.
  if (latitude === null || longitude === null || (latitude === 0 && longitude === 0)) {
    latitude = null;
    longitude = null;
  }

  return {
    name: name ?? (latitude !== null && longitude !== null ? `${latitude}, ${longitude}` : null),
    address,
    url: httpUrl(properties.google_maps_url) ?? httpUrl(properties["Google Maps URL"]),
    latitude,
    longitude,
    date: isoTime(properties.date) ?? isoTime(properties.Published) ?? isoTime(properties.Updated),
    properties,
  };
}

function isFeatureList(key: string | null): boolean {
  return key === null || key.toLowerCase() === "features";
}

/** A list of places, each known by the key it is given. */
function placeListReader(
  { resource, account, sink }: ReaderContext,
  keyOf: (place: Place, name: string) => string,
): ExportReader {
  const read = (raw: Record<string, unknown>): boolean => {
    const place = readPlace(raw);
    if (place.name === null) return false;
    const item: SavedItem = {
      id: savedItemId(account, resource, "", keyOf(place, place.name)),
      kind: resource,
      collection: "",
      title: place.name,
      url: place.url,
      note: text(place.properties.Comment) ?? text(place.properties.comment),
      addedAt: place.date,
      address: place.address,
      latitude: place.latitude,
      longitude: place.longitude,
    };
    sink.add(item);
    return true;
  };
  return jsonRecords(sink, read, isFeatureList);
}

function starredPlacesReader(ctx: ReaderContext): ExportReader {
  return placeListReader(ctx, (place, name) => place.url ?? `${name}\n${place.address ?? ""}`);
}

/**
 * Places the owner gave a label, such as Home or Work. The label is what a place
 * is known by, so one moved to a new address replaces the old address.
 */
function labeledPlacesReader(ctx: ReaderContext): ExportReader {
  return placeListReader(ctx, (_place, name) => name);
}

/** What to call a map whose file does not name it. A `doc.kml` is named by the KMZ it is in. */
function mapFileName(fileName: string): string {
  const own = baseName(fileName);
  if (own.toLowerCase() !== "doc") return own;
  return baseName(fileName.split("/").at(-2) ?? "") || "Untitled map";
}

/**
 * Maps drawn in My Maps: a KMZ file each, which is a ZIP holding the map as
 * `doc.kml` beside its icons. A layer is a list, the way a bookmark folder is.
 */
function myMapsReader({ resource, account, sink }: ReaderContext): ExportReader {
  const readMap = (fileName: string, kml: string): void => {
    const map = readKml(kml);
    if (!map) {
      sink.unreadable();
      return;
    }
    const mapName = map.name ?? mapFileName(fileName);
    const add = (collection: string, title: string, place: Partial<SavedItem>): void => {
      const item: SavedItem = {
        id: savedItemId(
          account,
          resource,
          collection,
          `${title}\n${place.latitude ?? ""},${place.longitude ?? ""}`,
        ),
        kind: resource,
        collection,
        title,
        url: null,
        note: null,
        addedAt: null,
        address: null,
        latitude: null,
        longitude: null,
        ...place,
      };
      sink.add(item);
    };
    if (map.note) add(mapName, mapName, { note: map.note });
    for (const { layers, name, note, address, latitude, longitude } of map.places) {
      const position = latitude === null ? null : `${latitude}, ${longitude}`;
      const title = name ?? address ?? position;
      if (!title) {
        sink.unreadable();
        continue;
      }
      add([mapName, ...layers].join(" / "), title, { note, address, latitude, longitude });
    }
  };
  return {
    open: (fileName) => {
      switch (extension(fileName)) {
        case "kmz":
          return { kind: "zip" };
        case "kml":
          return { kind: "text", onText: (kml) => readMap(fileName, kml) };
        default:
          return null;
      }
    },
  };
}

/** Stands for a reviewed place Google gives no name for; what the owner wrote is kept. */
const UNNAMED_PLACE = "a place Google no longer names";

function reviewsReader({ account, sink }: ReaderContext): ExportReader {
  const read = (raw: Record<string, unknown>): boolean => {
    const place = readPlace(raw);
    const { properties } = place;
    const stars = coordinate(
      properties.five_star_rating_published ?? properties["Star Rating"] ?? properties.rating,
    );
    const written =
      text(properties.review_text_published) ??
      text(properties["Review Comment"]) ??
      text(properties.review_text);
    if (place.name === null && stars === null && written === null) return false;
    const name = place.name ?? UNNAMED_PLACE;
    // Nothing but what was written tells two reviews with no place or date apart.
    const anonymous = place.name === null && place.url === null && place.date === null;
    const review: PlaceReview = {
      id: anonymous
        ? contentId(account, "maps_reviews", name, String(stars ?? ""), written)
        : contentId(account, "maps_reviews", place.url ?? name, place.date),
      time: place.date,
      place: name,
      address: place.address,
      url: place.url,
      rating: stars !== null && stars >= 1 && stars <= 5 ? Math.round(stars) : null,
      text: written,
      latitude: place.latitude,
      longitude: place.longitude,
    };
    sink.add(review);
    return true;
  };
  return jsonRecords(sink, read, isFeatureList);
}

// ── Lists exported as CSV ───────────────────────────────────────────────

function csvFiles(read: (fileName: string, csv: string) => void): ExportReader["open"] {
  return (fileName) =>
    extension(fileName) === "csv" ? { kind: "text", onText: (csv) => read(fileName, csv) } : null;
}

/**
 * Saved lists: one file per list, named for the list, with a title, a note
 * and an address for each entry.
 */
function savedCollectionsReader({ resource, account, sink }: ReaderContext): ExportReader {
  return {
    open: csvFiles((fileName, csv) => {
      const table = readCsvTable(csv, ["url", "title"]);
      if (!table.columns.includes("url") && !table.columns.includes("title")) {
        sink.unreadable();
        return;
      }
      const collection = baseName(fileName);
      for (const cell of table.rows) {
        const url = httpUrl(cell("url"));
        const title = text(cell("title")) ?? url;
        if (!title) continue;
        const note = [cell("note"), cell("comment")].filter(Boolean).join(" · ");
        const item: SavedItem = {
          id: savedItemId(account, resource, collection, url ?? title),
          kind: resource,
          collection,
          title,
          url,
          note: note || null,
          addedAt: null,
          address: null,
          latitude: null,
          longitude: null,
        };
        sink.add(item);
      }
    }),
  };
}

function youtubeSubscriptionsReader({ resource, account, sink }: ReaderContext): ExportReader {
  return {
    open: csvFiles((_fileName, csv) => {
      const table = readCsvTable(csv, ["channel id"]);
      if (!table.columns.includes("channel id")) {
        sink.unreadable();
        return;
      }
      for (const cell of table.rows) {
        const channel = text(cell("channel id"));
        if (!channel) continue;
        const item: SavedItem = {
          id: savedItemId(account, resource, "", channel),
          kind: resource,
          collection: "",
          title: text(cell("channel title")) ?? channel,
          url: httpUrl(cell("channel url")) ?? `https://www.youtube.com/channel/${channel}`,
          note: null,
          addedAt: null,
          address: null,
          latitude: null,
          longitude: null,
        };
        sink.add(item);
      }
    }),
  };
}

/**
 * Playlists come as one file describing every playlist and one file per
 * playlist listing its videos by id. A videos file is tied to its playlist by
 * its name, so the names are settled once every file has been read.
 *
 * Google exports a video's id and when it was added, not its title.
 */
function youtubePlaylistsReader({ resource, account, sink }: ReaderContext): ExportReader {
  const titles = new Map<string, string>();
  const lists: Array<{ name: string; videos: Array<{ id: string; addedAt: string | null }> }> = [];
  return {
    open: csvFiles((fileName, csv) => {
      const table = readCsvTable(csv, ["video id", "playlist id"]);
      if (table.columns.includes("video id")) {
        lists.push({
          name: baseName(fileName).replace(/[\s_-]*videos$/iu, ""),
          videos: table.rows.flatMap((cell) => {
            const id = text(cell("video id"));
            return id ? [{ id, addedAt: isoTime(cell("playlist video creation timestamp")) }] : [];
          }),
        });
      } else if (table.columns.includes("playlist id")) {
        for (const cell of table.rows) {
          const id = text(cell("playlist id"));
          const title = text(cell("playlist title (original)")) ?? text(cell("playlist title"));
          if (id && title) titles.set(id, title);
        }
      } else {
        sink.unreadable();
      }
    }),
    finish: () => {
      for (const list of lists) {
        const collection = titles.get(list.name) ?? list.name;
        for (const video of list.videos) {
          const item: SavedItem = {
            id: savedItemId(account, resource, collection, video.id),
            kind: resource,
            collection,
            title: `Video ${video.id}`,
            url: `https://www.youtube.com/watch?v=${video.id}`,
            note: null,
            addedAt: video.addedAt,
            address: null,
            latitude: null,
            longitude: null,
          };
          sink.add(item);
        }
      }
    },
  };
}

// ── Google Play ─────────────────────────────────────────────────────────

/** Purchases: a list of records, each either the purchase or a wrapper around it. */
function playPurchasesReader({ account, sink }: ReaderContext): ExportReader {
  return jsonRecords(sink, (raw) => {
    const purchase = asRecord(raw.purchaseHistory) ?? raw;
    const doc = asRecord(purchase.doc) ?? {};
    const time = isoTime(purchase.purchaseTime);
    const title = text(doc.title) ?? text(purchase.title);
    if (!time || !title) return false;
    const record: PlayPurchase = {
      id: contentId(account, "play_purchases", time, title),
      time,
      title,
      itemType: text(doc.documentType),
      price: text(purchase.invoicePrice),
      paymentMethod: text(purchase.paymentMethodTitle),
      state: text(purchase.purchaseState),
    };
    sink.add(record, time);
    return true;
  });
}

const READERS: Record<Resource, (ctx: ReaderContext) => ExportReader> = {
  search: activityReader,
  youtube: activityReader,
  maps: activityReader,
  play: activityReader,
  shopping: activityReader,
  chrome: chromeHistoryReader,
  chrome_bookmarks: chromeBookmarksReader,
  maps_starred: starredPlacesReader,
  maps_labeled: labeledPlacesReader,
  maps_reviews: reviewsReader,
  saved_collections: savedCollectionsReader,
  mymaps: myMapsReader,
  youtube_subscriptions: youtubeSubscriptionsReader,
  youtube_playlists: youtubePlaylistsReader,
  play_purchases: playPurchasesReader,
};

/** The reader for one resource's export. What it hands on carries no credentials. */
export function readerFor(resource: Resource, account: string, sink: RecordSink): ExportReader {
  return READERS[resource]({
    resource,
    account,
    sink: {
      add: (record, at) => sink.add(withoutSecrets(record), at),
      unreadable: () => sink.unreadable(),
    },
  });
}
