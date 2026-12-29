// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { PeopleScreen } from "./people.js";
import { PersonScreen } from "./person.js";
import type { App } from "../../app/app.js";
import type { Screen } from "../../app/navigator.js";

/** Everyone in the library. */
export const peopleScreen = (app: App): Screen => new PeopleScreen(app);

/** One person, and the name the page it is opened from knows them by. */
export const personScreen = (app: App, person: string, name?: string): Screen =>
  new PersonScreen(app, person, name);
