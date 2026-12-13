// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { FilterRef } from "@omnesis/types";

/** Entries on one page. */
export const FILTER_OPTIONS_PAGE = 50;

export interface FilterOptionsRequest {
  sourceId: string;
  /** A declared field's path, or `$people`. */
  field: string;
  /** Text to search names for. Empty browses. */
  q?: string;
  /** Tree only: list what sits directly under this node. Absent lists the top level. */
  parentId?: string;
  /** For a field whose ids belong to a device: the device to list. */
  device?: string;
  cursor?: string;
  /** This picker retains every reference in an equivalent-item selection. */
  includeRelatedRefs?: boolean;
}

export interface FilterOption {
  /** What a filter saves when this entry is picked. */
  ref: FilterRef;
  /** Equivalent ids included only by a new explicit selection. */
  relatedRefs?: FilterRef[];
  /** The full name: for the filter table and for search results. */
  label: string;
  /** The last part of the name: for a row shown under its parent in the picker. */
  shortLabel: string;
  /** Records a share-only filter holding only this entry would share. */
  count: number;
  parentId?: string;
  /** Tree only: names from the root through the selected item. */
  path?: string[];
  /** Tree only. */
  hasChildren?: boolean;
  /** Tree only: how many nodes sit above this one in the list. */
  depth?: number;
  /** People only: the person the identifiers were taken from. */
  personId?: string;
}

export interface FilterOptions {
  sourceId: string;
  field: string;
  items: FilterOption[];
  nextCursor?: string;
}

export interface FilterOptionsCursor {
  label: string;
  device: string;
  id: string;
}

export interface FilterOptionsPage {
  items: FilterOption[];
  next?: FilterOptionsCursor;
}
