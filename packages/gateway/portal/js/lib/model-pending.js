// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// The work waiting for each model that enriches the library, as the gateway
// reports it on `GET /admin/models/pending`, and the words for it.

import { useEffect, useRef, useState } from "preact/hooks";
import { getModelsPending } from "../api.js";
import { t } from "./i18n.js";
import { formatNumber } from "./locale-format.js";
import { useVisiblePoll } from "./use-visible-poll.js";

/** The capabilities whose waiting work is shown. */
export const PENDING_ROLES = ["embedder", "image-embedder", "image-captioner", "transcriber", "ocr"];

const UNITS = ["document", "picture", "recording", "file"];
const BUSY_POLL_MS = 3_000;
const IDLE_POLL_MS = 30_000;

/** "1,240 documents waiting" */
export function waitingText({ unit, pending }) {
  const known = UNITS.includes(unit) ? unit : "item";
  return t(`settings.models.pending.waiting.${known}`, { count: pending, number: formatNumber(pending) });
}

/** "12 recordings waiting for a model" */
export function waitingForModelText({ unit, pending }) {
  const known = UNITS.includes(unit) ? unit : "item";
  return t(`settings.models.pending.noModel.${known}`, { count: pending, number: formatNumber(pending) });
}

/** Whether work waits for a model that is chosen, running or not. */
export const isWaiting = (entry) => entry?.state === "working" || entry?.state === "paused";

/** The line a capability's card shows, or null when nothing waits. */
export function pendingCardText(entry) {
  if (isWaiting(entry)) return waitingText(entry);
  if (entry?.state === "off" && entry.pending > 0) return waitingForModelText(entry);
  return null;
}

/** How much of a known total is done, or null for work that has no total. */
export function pendingProgress({ pending, total }) {
  if (!Number.isFinite(total)) return null;
  return { done: Math.min(total, Math.max(0, total - pending)), total };
}

/**
 * What waits, by role, kept current: often while a model works, rarely
 * otherwise, and at once when `revision` changes. A failed read keeps the last
 * answer; until there is one, the page shows no waiting work.
 */
export function useModelPending(enabled, revision) {
  const [roles, setRoles] = useState({});
  const sequence = useRef(0);

  const refresh = async () => {
    const current = ++sequence.current;
    try {
      const answer = await getModelsPending();
      if (current !== sequence.current || !Array.isArray(answer?.roles)) return;
      const counted = answer.roles.filter((entry) => Number.isFinite(entry?.pending));
      setRoles(Object.fromEntries(counted.map((entry) => [entry.role, entry])));
    } catch {
      // The next poll asks again.
    }
  };

  useEffect(() => {
    if (enabled) void refresh();
    return () => { sequence.current += 1; };
  }, [enabled, revision]);
  const busy = Object.values(roles).some((entry) => entry.state === "working");
  useVisiblePoll(refresh, busy ? BUSY_POLL_MS : IDLE_POLL_MS, { enabled });

  return roles;
}
