// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { askJourneys } from "./ask.js";
import { assistantsJourneys } from "./assistants.js";
import { desktopJourneys } from "./desktop.js";
import { galleryJourneys } from "./gallery.js";
import { libraryJourneys } from "./library.js";
import { picturesJourneys } from "./pictures.js";
import { rolesJourneys } from "./roles.js";
import { scenesJourneys } from "./scenes.js";
import { settingsJourneys } from "./settings.js";
import { setupJourneys } from "./setup.js";
import { shellJourneys } from "./shell.js";
import { sourcesJourneys } from "./sources.js";
import type { Journey } from "../journey.js";

export const journeys: readonly Journey[] = [
  ...galleryJourneys,
  ...setupJourneys,
  ...shellJourneys,
  ...desktopJourneys,
  ...askJourneys,
  ...libraryJourneys,
  ...sourcesJourneys,
  ...assistantsJourneys,
  ...settingsJourneys,
  ...picturesJourneys,
  ...rolesJourneys,
  ...scenesJourneys,
];
