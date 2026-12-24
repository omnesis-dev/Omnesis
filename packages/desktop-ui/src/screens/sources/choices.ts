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

const groups = {
  computer: "On your computers",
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

export const alreadyAdded = (sources: readonly SourceRow[], type: string): number =>
  sources.filter((source) => source.type === type && source.archived !== true).length;
