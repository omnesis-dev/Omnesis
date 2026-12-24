// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { NotesScreen } from "./notes.js";
import type { App } from "../../app/app.js";
import type { Screen } from "../../app/navigator.js";

/** Telling Omnesis something, and what it was told. */
export const notesScreen = (app: App): Screen => new NotesScreen(app);
