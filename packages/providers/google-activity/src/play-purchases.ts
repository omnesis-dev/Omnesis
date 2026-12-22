// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { epochMs, listDocuments, rowText } from "./itemized.js";
import { sqlString } from "./values.js";
import type { AnalyticsTableSchema } from "@omnesis/source-sdk";
import type { ItemizedBlock } from "@omnesis/types";
import type { FamilyHandler } from "./families.js";

const GOOGLE_PLAY_PURCHASES_TABLE = "google_play_purchases";

/** The document type of every month of purchases. */
export const PURCHASE_LOG_DOCUMENT_TYPE = "purchase-log";

/** The most purchases one month's documents carry. */
const MONTH_PURCHASE_LIMIT = 5000;

/** One purchase made through Google Play. */
export interface PlayPurchase {
  id: string;
  /** ISO 8601 UTC. */
  time: string;
  /** What was bought. */
  title: string;
  /** What kind of thing it is, in Google's words: an app, a book, a film. */
  itemType: string | null;
  /** The price as Google prints it, with its currency. */
  price: string | null;
  paymentMethod: string | null;
  /** Where the purchase stands, in Google's words: charged, refunded. */
  state: string | null;
}

export const googlePlayPurchasesSchema: AnalyticsTableSchema = {
  tableName: GOOGLE_PLAY_PURCHASES_TABLE,
  displayName: "Google Play purchases",
  description: "Purchases made through Google Play: apps, in-app items, books, films",
  columns: [
    { name: "id", type: "VARCHAR", description: "Stable id derived from the item and time" },
    { name: "account", type: "VARCHAR", description: "The Google account that bought it" },
    { name: "time", type: "TIMESTAMPTZ", description: "When the purchase was made" },
    { name: "title", type: "VARCHAR", description: "What was bought" },
    {
      name: "item_type",
      type: "VARCHAR",
      description: "The kind of item, in Google's words",
      nullable: true,
    },
    {
      name: "price",
      type: "VARCHAR",
      description: "The price as Google prints it, with its currency symbol",
      nullable: true,
    },
    {
      name: "payment_method",
      type: "VARCHAR",
      description: "How it was paid for",
      nullable: true,
    },
    {
      name: "state",
      type: "VARCHAR",
      description: "Where the purchase stands, in Google's words",
      nullable: true,
    },
  ],
  primaryKey: ["id"],
  semanticTimeColumn: "time",
  record: { titleColumns: ["title"], keyColumns: ["time", "price"] },
  sharedDiscriminatorColumn: "account",
  exampleQueries: [
    "SELECT time, title, price FROM google_play_purchases ORDER BY time DESC LIMIT 50",
    "SELECT item_type, COUNT(*) AS purchases FROM google_play_purchases GROUP BY item_type ORDER BY purchases DESC",
  ],
};

function purchaseRow(purchase: PlayPurchase, account: string): Record<string, unknown> {
  return {
    id: purchase.id,
    account,
    time: purchase.time,
    title: purchase.title,
    item_type: purchase.itemType,
    price: purchase.price,
    payment_method: purchase.paymentMethod,
    state: purchase.state,
  };
}

/** Dated purchases: one row each, one document per UTC month. */
export const purchaseFamily: FamilyHandler<PlayPurchase> = {
  tableName: GOOGLE_PLAY_PURCHASES_TABLE,
  row: purchaseRow,
  documentKeys: (purchase) => [purchase.time.slice(0, 7)],

  async buildDocuments(key, ctx) {
    if (!/^\d{4}-\d{2}$/u.test(key)) return [];
    const first = `${key}-01`;
    const rows = await ctx.query(
      `SELECT id, ${epochMs("time", "at_ms")}, title, item_type, price, state ` +
        `FROM ${GOOGLE_PLAY_PURCHASES_TABLE} WHERE account = ${sqlString(ctx.account)} ` +
        `AND time >= TIMESTAMPTZ ${sqlString(`${first} 00:00:00+00`)} ` +
        `AND time < TIMESTAMPTZ ${sqlString(`${first} 00:00:00+00`)} + INTERVAL 1 MONTH ` +
        `ORDER BY time, id`,
      MONTH_PURCHASE_LIMIT + 1,
    );
    if (rows.length === 0) return [];
    const shown = rows.slice(0, MONTH_PURCHASE_LIMIT).map((row) => ({
      row,
      time: new Date(Number(row.at_ms)).toISOString(),
    }));
    const blocks: ItemizedBlock[] = shown.map(({ row, time }) => {
      const itemType = rowText(row.item_type);
      const price = rowText(row.price);
      const state = rowText(row.state);
      return {
        facts: { id: String(row.id), at: time },
        write: (writer) => {
          writer.append(`- ${time.slice(0, 10)} `).text(String(row.title ?? ""));
          if (itemType) writer.append(` (${itemType})`);
          if (price) writer.append(` ${price}`);
          if (state) writer.append(` [${state}]`);
        },
      };
    });
    const count = shown.length;
    return listDocuments({
      resource: "play_purchases",
      externalId: `play_purchases:${key}`,
      documentType: PURCHASE_LOG_DOCUMENT_TYPE,
      title: `Google Play purchases — ${key}`,
      summary:
        `**Total:** ${rows.length > MONTH_PURCHASE_LIMIT ? "more than " : ""}${count} ` +
        `${count === 1 ? "purchase" : "purchases"} (dates in UTC)`,
      blocks,
      createdAt: (shown[0] as { time: string }).time,
      updatedAt: (shown[shown.length - 1] as { time: string }).time,
      rolling: true,
      extra: { month: key },
      ctx,
    });
  },
};
