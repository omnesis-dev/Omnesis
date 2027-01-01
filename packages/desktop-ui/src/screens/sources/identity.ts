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
export function accountLabel(
  app: App,
  source: Named & Pick<SourceRow, "id" | "account">,
): string | undefined {
  const { accountId, type } = source;
  const name = sourceName(app, source);
  const label = source.account?.label?.trim();
  // Its first characters are enough to tell two apart, and still fit a column.
  const ending = GENERATED_ENDING.exec(accountId)?.[1]?.slice(0, 6);
  if (label && label !== name) {
    const twins = (app.library.sources ?? []).filter(
      (other) =>
        other.type === type && other.id !== source.id && other.account?.label?.trim() === label,
    );
    return twins.length > 0 && accountId !== label ? `${label} · ${ending ?? accountId}` : label;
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
  return ending ? `${short} · ${ending}` : short;
}

/** This computer as the library knows it, when it collects. */
export const thisCollector = (app: App): string | undefined =>
  app.library.api.connection.collectorDeviceId;

/** The name the library knows a computer by. It no longer lists one that was removed. */
const knownName = (app: App, id: string, source?: SourceRow): string | undefined =>
  app.library.devices?.find((row) => row.id === id)?.name ??
  source?.archivedDevices?.find(({ deviceId }) => deviceId === id)?.name ??
  undefined;

export const deviceName = (app: App, id: string, source?: SourceRow): string =>
  id === thisCollector(app)
    ? app.words.ThisComputer
    : (knownName(app, id, source) ?? "Another computer");

/** In the middle of a sentence. */
export const deviceInSentence = (app: App, id: string): string =>
  id === thisCollector(app) ? app.words.thisComputer : (knownName(app, id) ?? "another computer");

/** In a sentence about `source`, the computer `id` that collects it. */
export const collectorInSentence = (app: App, id: string, source?: SourceRow): string =>
  id === thisCollector(app)
    ? app.words.thisComputer
    : (knownName(app, id, source) ?? "the computer that collects it");

/** In a menu item or a button, whose words start with capitals. */
export const deviceInTitle = (app: App, id: string): string =>
  id === thisCollector(app)
    ? app.words.thisComputerTitle
    : (knownName(app, id) ?? "Another Computer");

/** Points at a computer the sentence or its row already names. */
export const hereOrThere = (app: App, id: string): "here" | "there" =>
  id === thisCollector(app) ? "here" : "there";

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
