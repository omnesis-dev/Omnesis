// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Image search as the gateway reports it on `GET /admin/image-search`: how
// far the kept copies are embedded, what they take on disk, and the words the
// Models tab uses for each state.

import { useEffect, useRef, useState } from "preact/hooks";
import { getImageSearch } from "../api.js";
import { isLoopbackInferenceUrl } from "./cloud-inference.js";
import { t } from "./i18n.js";
import { formatNumber } from "./locale-format.js";
import { useVisiblePoll } from "./use-visible-poll.js";

/** The capability role that embeds pictures. */
export const IMAGE_ROLE = "image-embedder";

const INDEXING_POLL_MS = 3_000;
const IDLE_POLL_MS = 30_000;

/**
 * How much of the kept copies can be searched, as one sentence, or null while
 * image search is off or cannot run.
 */
export function imageSearchProgressText(status) {
  if (status?.state === "indexing") {
    return t(status.servingPrevious ? "settings.models.image.preparing" : "settings.models.image.progress", {
      count: status.images,
      embedded: formatNumber(status.embedded),
      images: formatNumber(status.images),
    });
  }
  if (status?.state === "ready") {
    if (status.images === 0) return t("settings.models.image.empty");
    return t("settings.models.image.ready", { count: status.embedded, images: formatNumber(status.embedded) });
  }
  return null;
}

/**
 * Who receives the small copies when `backendKey/model` embeds them, or null
 * when the backend runs on the gateway's own machine. Asked about on every
 * assignment, also when cloud inference is already allowed: allowing it never
 * mentioned pictures.
 */
export function imageCopiesRecipient(overview, backendKey) {
  const url = overview.inference?.backends?.[backendKey]?.url;
  if (isLoopbackInferenceUrl(url)) return null;
  try {
    return new URL(url).hostname;
  } catch {
    return backendKey;
  }
}

/**
 * The gateway's image search status, kept current: often while it embeds,
 * rarely otherwise, and at once when `revision` changes. A failed read keeps
 * the last status and sets `failed`.
 */
export function useImageSearch(enabled, revision) {
  const [status, setStatus] = useState(null);
  const [failed, setFailed] = useState(false);
  const sequence = useRef(0);

  const refresh = async () => {
    const current = ++sequence.current;
    try {
      const next = await getImageSearch();
      if (current !== sequence.current) return;
      setStatus(next);
      setFailed(false);
    } catch {
      if (current === sequence.current) setFailed(true);
    }
  };

  useEffect(() => {
    if (enabled) void refresh();
    return () => { sequence.current += 1; };
  }, [enabled, revision]);
  useVisiblePoll(refresh, status?.state === "indexing" ? INDEXING_POLL_MS : IDLE_POLL_MS, { enabled });

  return { status, failed, refresh };
}
