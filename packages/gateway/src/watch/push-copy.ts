// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The default words a watch firing goes out with.
 *
 * An APNs alert body reaches Apple in plaintext and renders on a locked device,
 * so what goes in it is a privacy decision before it is a copy decision. The
 * default made here is conservative: the banner says **what the operator asked
 * to be told about**, and nothing about what the watch found.
 *
 * The prose is the operator's own — the request the watch was written from, or
 * failing that its name, both of which they wrote. No part of the firing's
 * payload appears, because a payload holds whatever the author's `output_map`
 * named: a subject line, a correspondent, an amount. Those would be corpus text
 * leaving the host without anyone having asked for it.
 *
 * That has a cost, and it is worth naming: the person is told that the thing
 * happened, not what it was, and has to open the app to find out.
 *
 * **This is the default, not the last word.** On a gateway with an agent, the
 * delivery port asks the agent to open a conversation about the firing and
 * sends its opening sentence instead — which does put corpus-derived prose on
 * the lock screen. See `omnesisNotifyDelivery` and `watchFiringPushCopy` for what
 * that widens and what bounds it. A firing reached through items — one message
 * of a conversation — goes out with that message instead: who wrote it, when,
 * and the opening of what it says ({@link watchItemFiringBody}). Copy the
 * author wrote by hand always wins over all of them, which is why
 * {@link WatchNotificationCopy} reports which fields were chosen rather than
 * composed.
 *
 * None of these words travel in the carrier's push. That wake is a fixed,
 * content-free payload; a paired device claims the title and body from its own
 * gateway afterwards. What they do reach is the device's lock screen.
 */

import { watchDslSchema, type WatchDefinition } from "@omnesis/watch";
import { MAX_PUSH_BODY_CHARS } from "../agent/watch-firing-thread.js";
import { excerptOf, leadFiringItem, type FiringItemSummary } from "./firing-items.js";
import type { StoredWatch } from "./definitions.js";

/** Longest a watch's request is shown where it stands for the watch in a list. */
const MAX_LABEL_CHARS = 120;

export interface WatchNotificationCopy {
  /** What to show, author's words where they wrote any. */
  readonly title: string;
  readonly body: string;
  /**
   * The fields the author chose, verbatim.
   *
   * Reported separately because "the operator wrote this body" and "the runtime
   * composed this body from their request" are the same string type and
   * different decisions: only the second may be replaced by an agent's account
   * of the firing.
   */
  readonly authored: { readonly title?: string; readonly body?: string };
}

/** What to call a watch to its owner: their request, else the name it carries. */
export function watchLabel(stored: Pick<StoredWatch, "name" | "dsl">): string {
  const parsed = watchDslSchema.safeParse(stored.dsl);
  const asked = parsed.success ? parsed.data.watch.nl_query : undefined;
  return excerptOf(asked ?? "", MAX_LABEL_CHARS) || stored.name;
}

export function watchNotificationCopy(watch: WatchDefinition): WatchNotificationCopy {
  const chosen = watch.delivery?.kind === "omnesis-notify" ? watch.delivery : undefined;
  const asked = watch.nl_query?.replace(/\s+/g, " ").trim();
  const body =
    asked && asked.length > 0
      ? clip(asked)
      : // A watch with no request behind it is one someone hand-wrote, and its
        // name is the closest thing to a sentence they gave it.
        `${watch.name} fired`;
  return {
    title: chosen?.title ?? "Omnesis",
    body: chosen?.body === undefined ? body : clip(chosen.body),
    authored: {
      ...(chosen?.title === undefined ? {} : { title: chosen.title }),
      ...(chosen?.body === undefined ? {} : { body: clip(chosen.body) }),
    },
  };
}

/**
 * The body for a firing reached through items, or null when there is nothing
 * of an item left to show.
 *
 * `Maya Reeves, 08:16: On my way` — the author when the source names one, the
 * time the item was written, and the opening of its own words. Several items
 * are told as the most recent one and a count of the rest. An item whose words
 * are gone, or that never had any, yields null so the caller falls back to
 * copy that says something.
 *
 * The time is the host's local time, the same calendar the delivery caps
 * count days on, and carries its date when the item was not written today.
 */
export function watchItemFiringBody(
  items: readonly FiringItemSummary[],
  nowMs: number = Date.now(),
): string | null {
  const lead = leadFiringItem(items.filter((item) => item.excerpt.length > 0));
  if (lead === null) return null;
  const when = localTime(lead.at, nowMs);
  const who = lead.author === null ? null : lead.author.replace(/\s+/g, " ").trim();
  const prefix = [who === null || who === "" ? null : who, when].filter(
    (part): part is string => part !== null,
  );
  const more = items.length > 1 ? ` (+${items.length - 1} more)` : "";
  const head = prefix.length > 0 ? `${prefix.join(", ")}: ` : "";
  const room = MAX_PUSH_BODY_CHARS - head.length - more.length;
  // A name long enough to leave no room for the words still gets cut as a
  // whole, so the banner never ends inside a character.
  return room > 0
    ? `${head}${excerptOf(lead.excerpt, room)}${more}`
    : excerptOf(`${head}${lead.excerpt}`, MAX_PUSH_BODY_CHARS);
}

/** `08:16`, or `2026-03-02 08:16` for another day; null for an unreadable instant. */
function localTime(iso: string, nowMs: number): string | null {
  const at = new Date(iso);
  if (!Number.isFinite(at.getTime())) return null;
  const two = (value: number): string => String(value).padStart(2, "0");
  const time = `${two(at.getHours())}:${two(at.getMinutes())}`;
  const day = `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`;
  const now = new Date(nowMs);
  const today = `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
  return day === today ? time : `${day} ${time}`;
}

/** Clip to what a banner shows, and mark the cut so it reads as an opening. */
function clip(text: string): string {
  return text.length <= MAX_PUSH_BODY_CHARS
    ? text
    : `${text.slice(0, MAX_PUSH_BODY_CHARS - 1).trimEnd()}…`;
}
