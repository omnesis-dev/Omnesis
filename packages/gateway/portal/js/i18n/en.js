import { shell } from "./en/shell.js";
import { sources } from "./en/sources.js";
import { settings } from "./en/settings.js";
import { agent } from "./en/agent.js";
import { access } from "./en/access.js";
import { content } from "./en/content.js";
import { debug } from "./en/debug.js";

// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// The portal's source catalog. Keys are semantic and grouped by area; a value
// is a string with `{name}` placeholders, or plural forms `{ one, other }`
// chosen by the `count` parameter. Every key here needs a translation in each
// other catalog under js/i18n/; `i18n.test.ts` names what is missing.

export const en = {
  ...shell,
  ...sources,
  ...settings,
  ...agent,
  ...access,
  ...content,
  ...debug,
  "time.justNow": "just now",
  "time.never": "never",

  "settings.language": "Language",
  "settings.language.auto": "Automatic",
  "settings.appearance": "Appearance",
  "settings.appearance.system": "System",
  "settings.appearance.light": "Light",
  "settings.appearance.dark": "Dark",
};
