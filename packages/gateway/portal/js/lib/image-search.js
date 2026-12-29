// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Image search and image descriptions as the gateway reports them on
// `GET /admin/image-search` and `GET /admin/image-captions`: how far the kept
// copies are read, and the words the Models tab uses for each state.

import { useEffect, useRef, useState } from "preact/hooks";
import { getImageCaptions, getImageSearch } from "../api.js";
import { cloudProviderLabel, isLoopbackInferenceUrl } from "./cloud-inference.js";
import { t } from "./i18n.js";
import { formatNumber } from "./locale-format.js";
import { useVisiblePoll } from "./use-visible-poll.js";

/** The capability role that embeds pictures. */
export const IMAGE_ROLE = "image-embedder";
/** The capability role that writes a description of each picture. */
export const CAPTION_ROLE = "image-captioner";

const BUSY_POLL_MS = 3_000;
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
    if (status.images === 0) {
      return t(status.olderPictures ? "settings.models.image.emptyNew" : "settings.models.image.empty");
    }
    return t("settings.models.image.ready", { count: status.embedded, images: formatNumber(status.embedded) });
  }
  return null;
}

/**
 * Who receives the small copies when `backendKey/model` reads them, or null
 * when the backend runs on the gateway's own machine. Asked about on every
 * assignment, also when cloud inference is already allowed: allowing it never
 * mentioned pictures.
 */
export function imageCopiesRecipient(overview, backendKey) {
  const provider = cloudProviderLabel(backendKey, null);
  if (provider) return provider;
  const url = overview.inference?.backends?.[backendKey]?.url;
  if (isLoopbackInferenceUrl(url)) return null;
  try {
    return new URL(url).hostname;
  } catch {
    return backendKey;
  }
}

/**
 * How far describing is: `done` counts every picture the model answered or
 * failed on, so it reaches `total` also when some got no description. While
 * only new pictures are described, `total` leaves the others out.
 */
export function imageCaptionsProgress(status) {
  const done = status.described + (status.nothing ?? 0) + (status.failed ?? 0);
  return { done, total: status.waiting > 0 ? done + status.waiting : status.images };
}

/** How many of the kept copies have a description, or null while that is off or cannot run. */
export function imageCaptionsProgressText(status) {
  if (status?.state === "describing") {
    const { done, total } = imageCaptionsProgress(status);
    // The earlier descriptions still serve, so "0 described" would be untrue.
    if (status.again > 0) {
      return t("settings.models.caption.againProgress", { done: formatNumber(done), images: formatNumber(total) });
    }
    return t("settings.models.caption.progress", {
      count: total,
      described: formatNumber(status.described),
      images: formatNumber(total),
    });
  }
  if (status?.state === "ready") {
    if (status.images === 0) return t("settings.models.image.emptyNew");
    return t("settings.models.caption.ready", { count: status.described, images: formatNumber(status.described) });
  }
  return null;
}

/** Whether the gateway is at work on what this status describes, a source's older pictures included. */
function isBusy(status) {
  return (
    status?.state === "indexing" ||
    status?.state === "describing" ||
    (status?.olderPictures ?? []).some((pass) => pass.state === "waiting" || pass.state === "running")
  );
}

export const useImageSearch = (enabled, revision) => useImageStatus(getImageSearch, enabled, revision);
export const useImageCaptions = (enabled, revision) => useImageStatus(getImageCaptions, enabled, revision);

/**
 * One of the two statuses, kept current: often while the gateway works on it,
 * rarely otherwise, and at once when `revision` changes. A failed read keeps
 * the last status and sets `failed`. `refresh` answers with the status it read.
 */
function useImageStatus(getStatus, enabled, revision) {
  const [status, setStatus] = useState(null);
  const [failed, setFailed] = useState(false);
  const sequence = useRef(0);

  const refresh = async () => {
    const current = ++sequence.current;
    try {
      const next = await getStatus();
      if (current !== sequence.current) return;
      setStatus(next);
      setFailed(false);
      return next;
    } catch {
      if (current === sequence.current) setFailed(true);
    }
  };

  useEffect(() => {
    if (enabled) void refresh();
    return () => { sequence.current += 1; };
  }, [enabled, revision]);
  useVisiblePoll(refresh, isBusy(status) ? BUSY_POLL_MS : IDLE_POLL_MS, { enabled });

  return { status, failed, refresh };
}
