// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Pictures and picture descriptions for rows that name documents without
// describing them: what an answer cites, a task refers to or a watch saw
// arrives as an id and a title. Every row on the page asks here, and the ids
// asked for within one moment go to the gateway as one bulk lookup. Nothing is
// asked, and nothing found, while Image Understanding is off.

import { useEffect, useState } from "preact/hooks";
import { getDocumentSummariesBulk, getDocumentsBulk } from "../api.js";
import { useImageUnderstanding } from "./image-understanding.js";

/** How long rows that mount together have to join one request. */
const GATHER_MS = 25;
/** How long an answer is reused: a picture can arrive after its document. */
const FRESH_MS = 60_000;
const MAX_KNOWN = 5_000;

/** A page-wide, batched lookup of one `field` of documents, read with `fetchDocs`. */
function createLookup(fetchDocs, field) {
  /** Document id to `{ value, readAt }`; `value` is null for a document without one. */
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

  function remember(id, value) {
    known.delete(id);
    known.set(id, { value, readAt: Date.now() });
    if (known.size > MAX_KNOWN) known.delete(known.keys().next().value);
  }

  async function flush() {
    timer = null;
    const batch = gathering;
    gathering = new Map();
    for (const [id, callbacks] of batch) inFlight.set(id, callbacks);
    try {
      const { docs } = await fetchDocs([...batch.keys()]);
      for (const id of batch.keys()) remember(id, docs[id]?.[field] ?? null);
    } catch {
      // The rows stay as they are, and the next row to ask reads again.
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

  return {
    /** `{ [documentId]: value }` for the listed documents that have one. */
    use(asked) {
      const documentIds = useImageUnderstanding() ? asked : [];
      const [, rerender] = useState(0);
      useEffect(() => read(documentIds, () => rerender((n) => n + 1)), [documentIds.join("\n")]);
      const values = {};
      for (const id of documentIds) {
        const value = known.get(id)?.value;
        if (value) values[id] = value;
      }
      return values;
    },
    reset() {
      clearTimeout(timer);
      timer = null;
      known.clear();
      gathering.clear();
      inFlight.clear();
    },
  };
}

const previews = createLookup((ids) => getDocumentSummariesBulk(ids), "preview");
const captions = createLookup((ids) => getDocumentsBulk(ids), "caption");

/**
 * `{ [documentId]: preview }` for the listed documents that have one. Empty
 * until read, and for a read that failed: the list then looks as it does
 * without previews.
 */
export function useDocumentPreviews(documentIds) {
  return previews.use(documentIds);
}

/**
 * The kept picture and its written description, for the documents of a
 * timeline: `{ previews, captions }`, each by document id. Descriptions come
 * with a document's whole text, so they are read only for the documents that
 * have a picture; the document's own page shows one whose picture was deleted.
 */
export function useDocumentPictures(documentIds) {
  const pictures = previews.use(documentIds);
  return { previews: pictures, captions: captions.use(Object.keys(pictures)) };
}

/** Forget what was read, for tests. */
export function resetDocumentPreviews() {
  previews.reset();
  captions.reset();
}
