// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** How many more results are asked for each time. */
const PAGE = 30;
/** The most picture matches the gateway counts, so all of them fit one page. */
const MOST_IMAGE_MATCHES = 50;
/** The longest list a search is asked for. */
const MOST = 210;

/** How many results a new search asks for. */
export function firstLimit(imagesOnly) {
  return imagesOnly ? MOST_IMAGE_MATCHES : PAGE;
}

/** The length of the list to ask for, to have more than `results`. */
export function nextLimit(results) {
  return results.length + PAGE;
}

/** Whether an answer to a request for `limit` results shows there are no more. */
export function searchComplete(answer, limit) {
  return answer.length < limit || limit >= MOST;
}

/**
 * `results` followed by those only the longer `answer` has. What is already
 * shown keeps its place, however the longer list ranks it.
 */
export function addingResults(results, answer, limit) {
  const known = new Set(results.map((result) => result.documentId));
  const added = answer.filter((result) => !known.has(result.documentId));
  return { results: [...results, ...added], added, complete: added.length === 0 || searchComplete(answer, limit) };
}

/** Whether the search found nothing because the gateway does not know which person `me` is. */
export function ownerUnknown(response) {
  return (response?.notices ?? []).some(
    (notice) => notice.filter === "person" && notice.level === "error" && /:me$/i.test(notice.token ?? ""),
  );
}
