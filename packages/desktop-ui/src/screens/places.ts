// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { askScreen } from "./ask/index.js";
import { assistantsScreen, auditScreen } from "./assistants/index.js";
import { checklistScreen } from "./checklist/index.js";
import { devicesScreen } from "./devices/index.js";
import { searchScreen } from "./library/index.js";
import { notesScreen } from "./notes/index.js";
import { peopleScreen } from "./people/index.js";
import { settingsScreen } from "./settings/index.js";
import { sourcesScreen } from "./sources/index.js";
import type { App } from "../app/app.js";
import type { Place, Screen } from "../app/navigator.js";

/** The first page of each place in the sidebar. */
export const placeScreens: { readonly [P in Place]: (app: App) => Screen } = {
  ask: (app) => askScreen(app),
  search: (app) => searchScreen(app),
  sources: (app) => sourcesScreen(app),
  people: (app) => peopleScreen(app),
  notes: (app) => notesScreen(app),
  devices: (app) => devicesScreen(app),
  assistants: (app) => assistantsScreen(app),
  audit: (app) => auditScreen(app),
  setup: (app) => checklistScreen(app),
  settings: (app) => settingsScreen(app),
};
