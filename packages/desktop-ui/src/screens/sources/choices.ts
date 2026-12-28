// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { hasGuide, readGuide, type SourceDescriptor } from "../../library/descriptors.js";
import type { App } from "../../app/app.js";
import type { SourceRow } from "../../library/library.js";

/** The kinds that can be added from here, those most people have first. */
export function sourceChoices(descriptors: readonly SourceDescriptor[]): SourceDescriptor[] {
  return descriptors
    .filter((descriptor) => hasGuide(descriptor) || descriptor.pushBased !== true)
    .toSorted(
      (a, b) =>
        (a.catalogRank ?? Infinity) - (b.catalogRank ?? Infinity) || a.name.localeCompare(b.name),
    );
}

const FEW = 8;

/** Connected by scanning one code, with nothing to prepare first. */
const quick = ({ authType, hasAuthFlow, credentials }: SourceDescriptor): boolean =>
  authType === "qr" && hasAuthFlow === true && credentials == null;

/** What to suggest to someone with no sources yet: what the library ranks, or the quickest first. */
export function firstChoices(descriptors: readonly SourceDescriptor[]): SourceDescriptor[] {
  const stable = sourceChoices(descriptors).filter(({ experimental }) => experimental !== true);
  const ranked = stable.filter(({ catalogRank }) => catalogRank != null);
  if (ranked.length > 0) return ranked.slice(0, FEW);
  return stable.toSorted((a, b) => Number(quick(b)) - Number(quick(a))).slice(0, FEW);
}

/** The kind that a browser extension collects, from what the kinds declare. */
export const browserChoice = (app: App): SourceDescriptor | undefined =>
  app.library.descriptors.items?.find(
    (descriptor) => readGuide(descriptor)?.pairing?.deviceKind === "browser",
  );

/** Where the browser extension is installed from. */
export const extensionLink = (app: App): { label: string; url: string } | undefined => {
  const browser = browserChoice(app);
  return browser && readGuide(browser)?.links?.[0];
};

const groups = {
  computer: "On your computer",
  accounts: "Online accounts",
  apps: "Apps and devices",
  experimental: "Experimental",
};
export type ChoiceGroup = keyof typeof groups;
export const choiceGroups = Object.entries(groups) as [ChoiceGroup, string][];

export function groupOf(descriptor: SourceDescriptor): ChoiceGroup {
  if (descriptor.experimental === true) return "experimental";
  if (hasGuide(descriptor) || descriptor.pushBased === true) return "apps";
  if (descriptor.hasAuthFlow === true || descriptor.credentials != null) return "accounts";
  return "computer";
}

export function matchesQuery(descriptor: SourceDescriptor, query: string): boolean {
  const needle = query.trim().toLocaleLowerCase();
  return [descriptor.name, descriptor.description, descriptor.provider?.name ?? ""].some((text) =>
    text.toLocaleLowerCase().includes(needle),
  );
}

/** The sources of one kind there are, without those kept only as history. */
export const addedOf = (sources: readonly SourceRow[], type: string): SourceRow[] =>
  sources.filter((source) => source.type === type && source.archived !== true);

/** What connecting a kind that is there already once more adds. */
export type NextSetup = "account" | "device";

export const nextSetupTitles: { readonly [N in NextSetup]: string } = {
  account: "Add Another Account",
  device: "Set Up on Another Device",
};

/**
 * What another setup of this kind would add, or nothing. `joinable` are the devices that can start
 * collecting the source there is, which its page offers by name.
 */
export function nextSetup(
  app: App,
  type: string,
  joinable: readonly string[] = [],
): NextSetup | undefined {
  const descriptor = app.library.descriptors.get(type);
  if (!descriptor) return undefined;
  if (hasGuide(descriptor)) return "device";
  if (descriptor.pushBased === true) return undefined;
  if (descriptor.singleInstance !== true) return "account";
  const taken = new Set([
    ...joinable,
    ...addedOf(app.library.sources ?? [], type).flatMap(({ deviceId, members }) => [
      deviceId,
      ...(members ?? []),
    ]),
  ]);
  return descriptor.devices?.some(({ id }) => !taken.has(id)) ? "device" : undefined;
}
