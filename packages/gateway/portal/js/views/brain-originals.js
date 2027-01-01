// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { useEffect, useMemo, useState } from "preact/hooks";
import { getDocumentSummariesBulk } from "../api.js";

// A source: link names a document. Its registered source can vary by account.
// Limit decoration to one bulk read of explicit links in this snapshot. Never
// collect references from generated prose or the verbatim text of a turn.
function originalIds(targets) {
  const ids = new Set();
  for (const target of targets) {
    const id = /^source:([A-Za-z0-9_-]{1,128})(?:#(?:evidence|claim|field):[A-Za-z0-9_-]{1,128})?$/.exec(target)?.[1];
    if (id) ids.add(id);
    if (ids.size === 100) break;
  }
  return [...ids];
}

export function useOriginalSources(snapshot, targets, expiresAt = Infinity) {
  // Refreshing a snapshot invalidates even a lookup for the very same IDs.
  const ids = useMemo(() => snapshot ? originalIds(targets(snapshot)) : [], [snapshot]);
  const [lookup, setLookup] = useState(null);
  useEffect(() => {
    setLookup(null);
    if (!ids.length) return;
    let controller, timer;
    function stop() {
      controller?.abort();
      clearTimeout(timer);
    }
    async function load() {
      stop();
      if (document.hidden || Date.now() >= expiresAt) {
        setLookup(null);
        return;
      }
      const request = new AbortController();
      controller = request;
      timer = setTimeout(() => request.abort(), 10000);
      try {
        const { docs } = await getDocumentSummariesBulk(ids, request.signal);
        if (request.signal.aborted || document.hidden || Date.now() >= expiresAt) return;
        const sources = new Map();
        for (const id of ids) {
          const source = docs[id]?.source_id;
          if (typeof source === "string" && source) sources.set("source:" + id, source);
        }
        setLookup({ ids, sources });
      } catch {
        // The link stays usable without its decoration.
      } finally {
        if (controller === request) clearTimeout(timer);
      }
    }
    // Inspect a turn can finish while the owner is in another tab.
    document.addEventListener("visibilitychange", load);
    load();
    return () => {
      stop();
      document.removeEventListener("visibilitychange", load);
    };
  }, [ids, expiresAt]);
  return lookup?.ids === ids ? lookup.sources : null;
}
