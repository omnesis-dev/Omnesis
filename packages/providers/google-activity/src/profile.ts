// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { ACTIVITY_DOCUMENT_TYPE } from "./documents.js";
import { REVIEW_DOCUMENT_TYPE } from "./place-reviews.js";
import { PURCHASE_LOG_DOCUMENT_TYPE } from "./play-purchases.js";
import { RESOURCES, resourceLabel } from "./resources.js";
import { SAVED_LIST_DOCUMENT_TYPE } from "./saved-items.js";
import type { DocumentEventProfile } from "@omnesis/source-sdk";

/**
 * A day of activity, a list of saved things, a review, a month of purchases.
 * Every document is a list of entries, one per stored record.
 */
export const googleActivityDocumentProfile: DocumentEventProfile = {
  documentTypes: [
    ACTIVITY_DOCUMENT_TYPE,
    SAVED_LIST_DOCUMENT_TYPE,
    REVIEW_DOCUMENT_TYPE,
    PURCHASE_LOG_DOCUMENT_TYPE,
  ],
  personRoles: [],
  // One item per stored record. Every record is the account owner's own, so
  // none names an author.
  items: { noun: "entry", authored: false, threaded: false, flags: [] },
  metadataFields: [
    {
      path: "tags",
      type: "string-array",
      description: "The kind of Google data the document holds, as its owner knows it.",
      canonicalValues: RESOURCES.map(resourceLabel),
    },
    {
      path: "extra.resource",
      type: "string",
      description: "The kind of Google data, as the short name the analytics tables use.",
      canonicalValues: [...RESOURCES],
    },
    {
      path: "extra.itemCount",
      type: "number",
      description: "Entries in the document.",
    },
  ],
};
