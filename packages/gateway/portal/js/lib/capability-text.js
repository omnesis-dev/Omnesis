// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// The names and descriptions of the two capabilities that read pictures, in
// the portal's language. The gateway sends English ones with
// `GET /admin/models`; one it words differently, as a gateway of another
// version may, keeps the gateway's own text. Every other capability is shown
// as the gateway names it.

import { en } from "../i18n/en.js";
import { t } from "./i18n.js";

const TEXT_KEYS = {
  "image-embedder": {
    title: "settings.models.image.title",
    description: "settings.models.role.image-embedder.description",
  },
  "image-captioner": {
    title: "settings.models.caption.title",
    description: "settings.models.role.image-captioner.description",
  },
};

/** The name of a capability that reads pictures, or null for any other. */
export function capabilityTitle(role) {
  return Object.hasOwn(TEXT_KEYS, role ?? "") ? t(TEXT_KEYS[role].title) : null;
}

function localized(capability) {
  if (!Object.hasOwn(TEXT_KEYS, capability.role)) return capability;
  const text = (field) => {
    const key = TEXT_KEYS[capability.role][field];
    return en[key] === capability[field] ? t(key) : capability[field];
  };
  return { ...capability, title: text("title"), description: text("description") };
}

/** The models overview with those two capabilities in the portal's language. */
export function localizeCapabilities(overview) {
  return overview?.capabilities ? { ...overview, capabilities: overview.capabilities.map(localized) } : overview;
}
