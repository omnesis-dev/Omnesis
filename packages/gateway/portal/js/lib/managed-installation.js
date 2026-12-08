// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// A managed installation: another program (such as the Omnesis app on a Mac) launches this
// gateway and depends on parts of its setup. `/status` names it as
// `managed: { managerId?, by, owns }`, and
// the gateway refuses the changes that would break it (`MANAGED_SETTING`). The portal greys out
// exactly those controls, each with the same sentence, and leaves every other control usable.

import { useEffect, useState } from "preact/hooks";
import { t } from "./i18n.js";

let current = null;
const listeners = new Set();

/** Record what `/status` said; `null` when nobody manages this gateway. */
export function setManagedInstallation(managed) {
  const next =
    managed && typeof managed.by === "string" && Array.isArray(managed.owns) ? managed : null;
  if (JSON.stringify(next) === JSON.stringify(current)) return;
  current = next;
  for (const listener of listeners) listener(current);
}

export function managedInstallation() {
  return current;
}

/** The current declaration, re-rendering the component when it changes. */
export function useManagedInstallation() {
  const [managed, setManaged] = useState(current);
  useEffect(() => {
    listeners.add(setManaged);
    setManaged(current);
    return () => listeners.delete(setManaged);
  }, []);
  return managed;
}

/**
 * The sentence for each manager the portal names in the reader's language, by its stable
 * `managerId`; each is a whole sentence because a language may fold the name into its
 * preposition. Any other id, or a declaration without one, is named by its English `by`.
 */
const KNOWN_MANAGER_REASONS = new Map([["omnesis-desktop", "managed.reason.omnesisDesktop"]]);

/** The sentence beside a managed control. */
export function managedReason(managed) {
  if (!managed) return "";
  const known = KNOWN_MANAGER_REASONS.get(managed.managerId);
  return known ? t(known) : t("managed.reason", { by: managed.by });
}

/** Whether the device must stay paired: revoking, forgetting or deleting its tokens is refused. */
export function keepsDevicePaired(managed, deviceId) {
  return Boolean(managed?.owns.some((item) => item.kind === "device" && item.id === deviceId));
}

/** Whether the account link and relay route must stay up: unlink, start over, turning off. */
export function keepsAccountLinked(managed) {
  return Boolean(managed?.owns.some((item) => item.kind === "account-link"));
}
