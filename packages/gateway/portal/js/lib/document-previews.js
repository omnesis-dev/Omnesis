// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Previews for rows that name documents without describing them: what an answer
// cites, a task refers to or a watch saw arrives as an id and a title, with no
// `preview`. Every row on the page asks here, and the ids asked for within one
// moment go to the gateway as one bulk lookup.

import { useEffect, useState } from "preact/hooks";
import { getDocumentSummariesBulk } from "../api.js";

/** How long rows that mount together have to join one request. */
const GATHER_MS = 25;
/** How long an answer is reused: a picture can arrive after its document. */
const FRESH_MS = 60_000;
const MAX_KNOWN = 5_000;

/** Document id to `{ preview, readAt }`; `preview` is null for a document without one. */
const known = new Map();
/** Document id to the callbacks waiting for it, for the next request. */
let gathering = new Map();
/** The same, for requests on their way. */
const inFlight = new Map();
let timer = null;

function isFresh(id) {
  const entry = known.get(id);
  return entry !== undefined && Date.now() - entry.readAt < FRESH_MS;
}

function remember(id, preview) {
  known.delete(id);
  known.set(id, { preview, readAt: Date.now() });
  if (known.size > MAX_KNOWN) known.delete(known.keys().next().value);
}

async function flush() {
  timer = null;
  const batch = gathering;
  gathering = new Map();
  for (const [id, callbacks] of batch) inFlight.set(id, callbacks);
  try {
    const { docs } = await getDocumentSummariesBulk([...batch.keys()]);
    for (const id of batch.keys()) remember(id, docs[id]?.preview ?? null);
  } catch {
    // The rows keep their icons, and the next row to ask reads again.
  }
  const callbacks = new Set();
  for (const [id, waiting] of batch) {
    inFlight.delete(id);
    for (const callback of waiting) callbacks.add(callback);
  }
  for (const callback of callbacks) callback();
}

/** Ask for the ids not read lately; `onRead` runs once each lookup they joined is over. */
function read(ids, onRead) {
  const joined = [];
  for (const id of ids) {
    if (isFresh(id)) continue;
    let callbacks = inFlight.get(id) ?? gathering.get(id);
    if (!callbacks) {
      callbacks = new Set();
      gathering.set(id, callbacks);
      timer ??= setTimeout(() => void flush(), GATHER_MS);
    }
    callbacks.add(onRead);
    joined.push(callbacks);
  }
  return () => {
    for (const callbacks of joined) callbacks.delete(onRead);
  };
}

/**
 * `{ [documentId]: preview }` for the listed documents that have one. Empty
 * until read, and for a read that failed: the list then looks as it does
 * without previews.
 */
export function useDocumentPreviews(documentIds) {
  const [, rerender] = useState(0);
  useEffect(() => read(documentIds, () => rerender((n) => n + 1)), [documentIds.join("\n")]);
  const previews = {};
  for (const id of documentIds) {
    const preview = known.get(id)?.preview;
    if (preview) previews[id] = preview;
  }
  return previews;
}

/** Forget what was read, for tests. */
export function resetDocumentPreviews() {
  clearTimeout(timer);
  timer = null;
  known.clear();
  gathering.clear();
  inFlight.clear();
}
