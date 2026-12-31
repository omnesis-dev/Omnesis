// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { ct, resolveCliLocale } from "../i18n/index.js";
import type { SourceCurrencyView, SourceNoticeKind } from "@omnesis/types";

/** Dates closer together than this read as the same moment. */
const SAME_MOMENT_MS = 60_000;

/** The sync states that say nothing is wrong. */
const AT_REST_STATES = new Set(["synced", "completed", "idle"]);

/** The notices about how current a source is, as opposed to how its last sync went. */
export const CURRENCY_NOTICES: ReadonlySet<SourceNoticeKind> = new Set([
  "stopped",
  "quiet-device",
  "set-aside",
  "holding-watches",
  "unread-parts",
  "waiting-to-send",
]);

/** Whether a status that reads as fine belongs to a source not heard from for too long. */
export function isBehind(
  status: { state: string; currency?: SourceCurrencyView } | undefined,
): boolean {
  return status?.currency?.stopped === true && AT_REST_STATES.has(status.state);
}

const dateTime = (iso: string): string =>
  new Date(iso).toLocaleString(resolveCliLocale(), { dateStyle: "medium", timeStyle: "short" });

/**
 * How current a source or one device's part of it is: its dates, strongest
 * claim first, then a sentence where the dates alone would claim too much or
 * say nothing.
 */
export function describeCurrency(currency: SourceCurrencyView): { dates: string[]; note?: string } {
  const { standard, checkedThrough, vouchedThrough, setAside } = currency;
  if (standard === "clock") return { dates: [], note: ct("cli.currency.clock") };
  const vouched = standard === "vouched" ? vouchedThrough : undefined;
  const dates: string[] = [];
  if (vouched) dates.push(ct("cli.currency.everythingThrough", { time: dateTime(vouched) }));
  if (
    checkedThrough &&
    (!vouched || Date.parse(checkedThrough) - Date.parse(vouched) >= SAME_MOMENT_MS)
  )
    dates.push(ct("cli.currency.lastLooked", { time: dateTime(checkedThrough) }));
  if (setAside) return { dates, note: ct("cli.currency.setAside") };
  if (dates.length === 0) return { dates, note: ct("cli.currency.never") };
  if (standard === "read") return { dates, note: ct("cli.currency.read") };
  return vouched ? { dates } : { dates, note: ct("cli.currency.unconfirmed") };
}
