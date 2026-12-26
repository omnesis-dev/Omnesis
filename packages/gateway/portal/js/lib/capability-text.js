// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// The names and descriptions of the model capabilities, in the portal's
// language. The gateway sends English ones with `GET /admin/models`. A
// capability the catalogs do not know, or one a gateway of another version
// describes differently, keeps the gateway's own text.

import { en } from "../i18n/en.js";
import { t } from "./i18n.js";

const PREFIX = "settings.models.role.";
/** The two whose pages carry their name under a key of their own. */
const TITLE_KEYS = {
  "image-embedder": "settings.models.image.title",
  "image-captioner": "settings.models.caption.title",
};
const titleKey = (role) => TITLE_KEYS[role] ?? `${PREFIX}${role}.title`;

/** A capability's name, or null for a role the catalogs do not know. */
export function capabilityTitle(role) {
  const key = titleKey(role);
  return Object.hasOwn(en, key) ? t(key) : null;
}

function localized({ role, title, description, ...rest }) {
  const text = (key, served) => (en[key] === served ? t(key) : served);
  const described = `${PREFIX}${role}.description`;
  const experimental = `${PREFIX}${role}.experimental`;
  // In experimental mode the gateway appends a second text to the first.
  const both = Object.hasOwn(en, experimental) && description === `${en[described]} ${en[experimental]}`;
  return {
    ...rest,
    role,
    title: text(titleKey(role), title),
    description: both ? `${t(described)} ${t(experimental)}` : text(described, description),
  };
}

/** The models overview with its capabilities named and described in the portal's language. */
export function localizeCapabilities(overview) {
  return overview?.capabilities ? { ...overview, capabilities: overview.capabilities.map(localized) } : overview;
}
