// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { sourceIdentity } from "../../library/catalog.js";
import type { App } from "../../app/app.js";
import type { DeviceRow, SourceRow } from "../../library/library.js";
import type { Icon } from "../../protocol/shapes.js";

type Named = Pick<SourceRow, "type" | "accountId">;

/** An account's own name, such as the bank behind a connection, comes before that of its type. */
const identity = (app: App, { type, accountId }: Named) =>
  sourceIdentity(app, accountId ? `${type}:${accountId}` : type);

export const sourceName = (app: App, source: Named): string => identity(app, source).name;
export const sourceIcon = (app: App, source: Named): Icon => identity(app, source).icon;

/** Part of a folder's path as a hash, which keeps two folders of one name apart. */
const GENERATED_ENDING = /-([0-9a-f]{16,64})$/;

/** The account in the owner's words, or nothing when the name already says it all. */
export function accountLabel(app: App, source: SourceRow): string | undefined {
  const { accountId, type } = source;
  const name = sourceName(app, source);
  const label = source.account?.label?.trim();
  if (label && label !== name) {
    const twins = (app.library.sources ?? []).filter(
      (other) =>
        other.type === type && other.id !== source.id && other.account?.label?.trim() === label,
    );
    return twins.length > 0 && accountId !== label ? `${label} · ${accountId}` : label;
  }
  if (["local", "default", type, name].includes(accountId)) return undefined;
  const short = accountId.replace(GENERATED_ENDING, "");
  const twin = (app.library.sources ?? []).some(
    (other) =>
      other.type === type &&
      other.id !== source.id &&
      other.accountId.replace(GENERATED_ENDING, "") === short,
  );
  if (!twin) return short;
  // Its first characters are enough to tell them apart, and still fit a column.
  const ending = GENERATED_ENDING.exec(accountId)?.[1];
  return ending ? `${short} · ${ending.slice(0, 6)}` : short;
}

/** This computer as the library knows it, when it collects. */
export const thisCollector = (app: App): string | undefined =>
  app.library.api.connection.collectorDeviceId;

export function deviceName(app: App, id: string, source?: SourceRow): string {
  if (id === thisCollector(app)) return app.words.ThisComputer;
  const device = app.library.devices?.find((row) => row.id === id);
  const archived = source?.archivedDevices?.find(({ deviceId }) => deviceId === id);
  return device?.name ?? archived?.name ?? "Another computer";
}

/** In the middle of a sentence. */
export const deviceInSentence = (app: App, id: string): string =>
  id === thisCollector(app) ? app.words.thisComputer : deviceName(app, id);

/** In a menu item or a button, whose words start with capitals. */
export const deviceInTitle = (app: App, id: string): string =>
  id === thisCollector(app) ? app.words.thisComputerTitle : deviceName(app, id);

export const canCollect = (device: DeviceRow | undefined): boolean =>
  device !== undefined && device.revokedAt == null && device.needsPairing !== true;

/** "1 document", "3,204 messages". */
export function amount(app: App, count: number, unit: string | null | undefined): string {
  const plural = unit?.trim() || "items";
  const singular = /ies$/.test(plural)
    ? plural.replace(/ies$/, "y")
    : /(?:sses|xes|ches|shes)$/.test(plural)
      ? plural.replace(/es$/, "")
      : plural.replace(/s$/, "");
  return `${app.formats.number(count)} ${count === 1 ? singular : plural}`;
}
