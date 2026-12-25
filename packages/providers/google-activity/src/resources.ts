// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The kinds of data this source reads from a Google account.
 *
 * Each is one Data Portability resource group, consented to separately on
 * Google's screen and exported by its own archive job.
 */
export const RESOURCES = [
  "search",
  "youtube",
  "maps",
  "play",
  "shopping",
  "chrome",
  "chrome_bookmarks",
  "maps_starred",
  "maps_labeled",
  "maps_reviews",
  "saved_collections",
  "mymaps",
  "youtube_subscriptions",
  "youtube_playlists",
  "play_purchases",
] as const;

export type Resource = (typeof RESOURCES)[number];

/**
 * How a resource's records are stored. Resources of one family share a table
 * and a document shape:
 *
 * - `activity`: a dated log of things done, one document per day;
 * - `saved`: a list of things kept, one document per list;
 * - `reviews`: the owner's own writing about a place, one document each;
 * - `purchases`: dated purchases, one document per month.
 */
export type Family = "activity" | "saved" | "reviews" | "purchases";

const SCOPE_PREFIX = "https://www.googleapis.com/auth/dataportability.";

interface ResourceInfo {
  /** The resource group named in an export request. */
  group: string;
  /** The name an owner knows the data by. */
  label: string;
  family: Family;
  /**
   * Google can export only what was added since a given time. Without it
   * every export is the whole of what Google holds.
   */
  timeFiltered: boolean;
}

const INFO: Record<Resource, ResourceInfo> = {
  search: {
    group: "myactivity.search",
    label: "Google Search",
    family: "activity",
    timeFiltered: true,
  },
  youtube: {
    group: "myactivity.youtube",
    label: "YouTube",
    family: "activity",
    timeFiltered: true,
  },
  maps: { group: "myactivity.maps", label: "Google Maps", family: "activity", timeFiltered: true },
  play: { group: "myactivity.play", label: "Google Play", family: "activity", timeFiltered: true },
  shopping: {
    group: "myactivity.shopping",
    label: "Google Shopping",
    family: "activity",
    timeFiltered: true,
  },
  chrome: { group: "chrome.history", label: "Chrome", family: "activity", timeFiltered: true },
  chrome_bookmarks: {
    group: "chrome.bookmarks",
    label: "Chrome bookmarks",
    family: "saved",
    timeFiltered: false,
  },
  maps_starred: {
    group: "maps.starred_places",
    label: "Starred places",
    family: "saved",
    timeFiltered: false,
  },
  maps_labeled: {
    group: "maps.aliased_places",
    label: "Labeled places",
    family: "saved",
    timeFiltered: false,
  },
  maps_reviews: {
    group: "maps.reviews",
    label: "Maps reviews",
    family: "reviews",
    timeFiltered: false,
  },
  saved_collections: {
    group: "saved.collections",
    label: "Saved lists",
    family: "saved",
    timeFiltered: false,
  },
  mymaps: {
    group: "mymaps.maps",
    label: "My Maps",
    family: "saved",
    timeFiltered: false,
  },
  youtube_subscriptions: {
    group: "youtube.subscriptions",
    label: "YouTube subscriptions",
    family: "saved",
    timeFiltered: false,
  },
  youtube_playlists: {
    group: "youtube.private_playlists",
    label: "YouTube playlists",
    family: "saved",
    timeFiltered: false,
  },
  play_purchases: {
    group: "play.purchases",
    label: "Google Play purchases",
    family: "purchases",
    timeFiltered: true,
  },
};

export function isResource(value: unknown): value is Resource {
  return typeof value === "string" && (RESOURCES as readonly string[]).includes(value);
}

export function resourceGroup(resource: Resource): string {
  return INFO[resource].group;
}

export function resourceLabel(resource: Resource): string {
  return INFO[resource].label;
}

export function resourceFamily(resource: Resource): Family {
  return INFO[resource].family;
}

export function isTimeFiltered(resource: Resource): boolean {
  return INFO[resource].timeFiltered;
}

export function resourceScope(resource: Resource): string {
  return `${SCOPE_PREFIX}${INFO[resource].group}`;
}

export function resourcesOf(family: Family): Resource[] {
  return RESOURCES.filter((resource) => INFO[resource].family === family);
}

/** Every scope the consent screen is asked for. */
export const ALL_SCOPES: readonly string[] = RESOURCES.map(resourceScope);

/** The resources a space-separated OAuth `scope` value covers. */
export function resourcesFromScope(scope: string | undefined): Resource[] {
  if (!scope) return [];
  const granted = new Set(scope.split(/\s+/u).filter(Boolean));
  return RESOURCES.filter((resource) => granted.has(resourceScope(resource)));
}
