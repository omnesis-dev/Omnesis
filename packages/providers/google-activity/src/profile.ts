// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { ACTIVITY_DOCUMENT_TYPE } from "./documents.js";
import { PRODUCTS, productLabel } from "./products.js";
import type { DocumentEventProfile } from "@omnesis/source-sdk";

const PRODUCT_LABELS = PRODUCTS.map(productLabel);

/** One document per Google product and UTC day. */
export const googleActivityDocumentProfile: DocumentEventProfile = {
  documentTypes: [ACTIVITY_DOCUMENT_TYPE],
  personRoles: [],
  // One item per activity record. Every record is the account owner's own
  // activity, so none names an author.
  items: { noun: "activity", authored: false, threaded: false, flags: [] },
  metadataFields: [
    {
      path: "tags",
      type: "string-array",
      description: "The Google product the day's activity was recorded by.",
      canonicalValues: PRODUCT_LABELS,
    },
    {
      path: "extra.product",
      type: "string",
      description: "The Google product, as the short name the analytics table uses.",
      canonicalValues: [...PRODUCTS],
    },
    {
      path: "extra.activityCount",
      type: "number",
      description: "Activity records on the day this document covers.",
    },
  ],
};
