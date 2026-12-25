// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { epochMs, listDocuments, rowText, rowTime } from "./itemized.js";
import { isResource, resourceFamily, resourceLabel, resourcesOf } from "./resources.js";
import { contentId, sqlString } from "./values.js";
import type { AnalyticsTableSchema } from "@omnesis/source-sdk";
import type { ItemizedBlock } from "@omnesis/types";
import type { FamilyHandler } from "./families.js";
import type { Resource } from "./resources.js";

const GOOGLE_SAVED_ITEMS_TABLE = "google_saved_items";

/** The document type of every list of saved things. */
export const SAVED_LIST_DOCUMENT_TYPE = "saved-list";

/** The most items one list's documents carry. */
const LIST_ITEM_LIMIT = 5000;

/**
 * One thing the owner chose to keep: a bookmark, a starred or labeled place, an
 * entry on a saved list, a place on a map they drew, a channel subscribed to, a video on a playlist.
 */
export interface SavedItem {
  id: string;
  /** The resource the item was exported under. */
  kind: Resource;
  /** The folder, list, map layer or playlist it sits in; empty when the resource is one list. */
  collection: string;
  title: string;
  url: string | null;
  /** The owner's own note on it. */
  note: string | null;
  /** When it was saved, ISO 8601 UTC, when Google says. */
  addedAt: string | null;
  address: string | null;
  latitude: number | null;
  longitude: number | null;
}

/** The fields that make a saved item what it is; the rest are read with it. */
export function savedItemId(
  account: string,
  kind: Resource,
  collection: string,
  key: string,
): string {
  return contentId(account, kind, collection, key);
}

export const googleSavedItemsSchema: AnalyticsTableSchema = {
  tableName: GOOGLE_SAVED_ITEMS_TABLE,
  displayName: "Google saved items",
  description:
    "Things kept in the Google account: Chrome bookmarks, starred places, places given a " +
    "label such as Home or Work, entries on saved lists, places on My Maps maps, YouTube subscriptions and playlist videos",
  columns: [
    { name: "id", type: "VARCHAR", description: "Stable id derived from the item's content" },
    { name: "account", type: "VARCHAR", description: "The Google account the item belongs to" },
    {
      name: "kind",
      type: "VARCHAR",
      description: "What kind of saved item this is",
      allowedValues: resourcesOf("saved"),
    },
    {
      name: "collection",
      type: "VARCHAR",
      description:
        "The bookmark folder, saved list, map layer or playlist the item is in; empty for a kind that " +
        "is one list",
    },
    { name: "title", type: "VARCHAR", description: "The item's name" },
    {
      name: "url",
      type: "VARCHAR",
      description: "The page, place, channel or video the item points at",
      nullable: true,
      references: "url",
    },
    { name: "note", type: "VARCHAR", description: "The owner's note on the item", nullable: true },
    {
      name: "added_at",
      type: "TIMESTAMPTZ",
      description: "When the item was saved, where Google records it",
      nullable: true,
    },
    { name: "address", type: "VARCHAR", description: "A place's address", nullable: true },
    { name: "latitude", type: "DOUBLE", description: "A place's latitude", nullable: true },
    { name: "longitude", type: "DOUBLE", description: "A place's longitude", nullable: true },
  ],
  primaryKey: ["id"],
  // Most kinds carry no date at all, so a row has no instant to be cited at.
  semanticTimeColumn: null,
  record: { titleColumns: ["title"], keyColumns: ["kind", "collection", "url"] },
  sharedDiscriminatorColumn: "account",
  exampleQueries: [
    "SELECT title, url, collection FROM google_saved_items WHERE kind = 'chrome_bookmarks' ORDER BY added_at DESC LIMIT 50",
    "SELECT title, address FROM google_saved_items WHERE kind = 'maps_starred' ORDER BY title",
    "SELECT kind, COUNT(*) AS items FROM google_saved_items GROUP BY kind ORDER BY items DESC",
  ],
};

function savedRow(item: SavedItem, account: string): Record<string, unknown> {
  return {
    id: item.id,
    account,
    kind: item.kind,
    collection: item.collection,
    title: item.title,
    url: item.url,
    note: item.note,
    added_at: item.addedAt,
    address: item.address,
    latitude: item.latitude,
    longitude: item.longitude,
  };
}

function listKey(kind: Resource, collection: string): string {
  return `${kind}|${encodeURIComponent(collection)}`;
}

function listExternalId(kind: Resource, collection: string): string {
  return collection ? `${kind}:${contentId(collection).slice(0, 16)}` : kind;
}

/** Things kept: one row per item, one document per list. */
export const savedFamily: FamilyHandler<SavedItem> = {
  tableName: GOOGLE_SAVED_ITEMS_TABLE,
  row: savedRow,
  documentKeys: (item) => [listKey(item.kind, item.collection)],

  async buildDocuments(key, ctx) {
    const cut = key.indexOf("|");
    const kind = key.slice(0, cut);
    if (cut < 0 || !isResource(kind) || resourceFamily(kind) !== "saved") return [];
    let collection: string;
    try {
      collection = decodeURIComponent(key.slice(cut + 1));
    } catch {
      return [];
    }
    const rows = await ctx.query(
      `SELECT id, title, url, note, address, ${epochMs("added_at", "at_ms")} ` +
        `FROM ${GOOGLE_SAVED_ITEMS_TABLE} WHERE account = ${sqlString(ctx.account)} ` +
        `AND kind = ${sqlString(kind)} AND collection = ${sqlString(collection)} ` +
        `ORDER BY added_at NULLS LAST, title, id`,
      LIST_ITEM_LIMIT + 1,
    );
    if (rows.length === 0) return [];
    const shown = rows.slice(0, LIST_ITEM_LIMIT);
    const times = shown.map((row) => rowTime(row.at_ms)).filter((time) => time !== null);
    const blocks: ItemizedBlock[] = shown.map((row) => {
      const at = rowTime(row.at_ms);
      const note = rowText(row.note);
      const address = rowText(row.address);
      const url = rowText(row.url);
      return {
        facts: { id: String(row.id), at: at ?? ctx.undatedAt },
        write: (writer) => {
          writer.append("- ").text(String(row.title ?? ""));
          if (note) writer.append(` (${note})`);
          if (address) writer.append(` [${address}]`);
          if (url) writer.append(` ${url}`);
          if (at) writer.append(` · saved ${at.slice(0, 10)}`);
        },
      };
    });
    const label = resourceLabel(kind);
    const count = shown.length;
    return listDocuments({
      resource: kind,
      externalId: listExternalId(kind, collection),
      documentType: SAVED_LIST_DOCUMENT_TYPE,
      title: collection ? `${label}: ${collection}` : label,
      summary:
        `**Total:** ${rows.length > LIST_ITEM_LIMIT ? "more than " : ""}${count} ` +
        `${count === 1 ? "item" : "items"}`,
      blocks,
      createdAt:
        times.length > 0 ? (times.reduce((a, b) => (a < b ? a : b)) as string) : ctx.undatedAt,
      updatedAt:
        times.length > 0 ? (times.reduce((a, b) => (a > b ? a : b)) as string) : ctx.undatedAt,
      rolling: false,
      extra: collection ? { collection } : {},
      ctx,
    });
  },
};
