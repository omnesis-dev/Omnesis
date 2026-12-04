import { shell } from "./it/shell.js";
import { sources } from "./it/sources.js";
import { settings } from "./it/settings.js";
import { agent } from "./it/agent.js";
import { access } from "./it/access.js";
import { content } from "./it/content.js";
import { debug } from "./it/debug.js";

// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Italian catalog. Same keys and placeholders as en.js; see docs/i18n.md for
// the glossary.

export const it = {
  ...shell,
  ...sources,
  ...settings,
  ...agent,
  ...access,
  ...content,
  ...debug,
  "time.justNow": "adesso",
  "time.never": "mai",

  "settings.language": "Lingua",
  "settings.language.auto": "Automatica",
  "settings.appearance": "Aspetto",
  "settings.appearance.system": "Sistema",
  "settings.appearance.light": "Chiaro",
  "settings.appearance.dark": "Scuro",
};
