// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Retain the original set for previously frozen comparisons. Loading either
 * independent collection requires naming it or the separate group. */
import { readFileSync } from "node:fs";
import { books, collection, prepare, join, type Collection } from "./cases.mjs";

export const independent = ["cirrus", "elm"] as const;
export const catalog = [...books, ...independent] as const;
export type Volume = (typeof catalog)[number];

export function choose(name: string): readonly Volume[] {
  if (name === "all") return books;
  if (name === "independent") return independent;
  const match = catalog.find((b) => b === name);
  if (!match) throw Error("Unknown library");
  return [match];
}

export function openVolume(book: Volume, seen = new Set<string>()): Collection {
  const prior = books.find((k) => k === book);
  if (prior) return collection(prior, seen);
  if (!independent.some((v) => v === book)) throw Error("Unknown independent library");
  const raw = (suffix: string): unknown =>
    JSON.parse(readFileSync(new URL(book + suffix + ".json", import.meta.url), "utf8"));
  const pages = prepare(raw(""), seen);
  return join(pages, raw("-questions"), seen);
}
