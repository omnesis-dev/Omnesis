// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { askScreen } from "./ask/index.js";
import { approvalsScreen } from "./assistants/index.js";
import { documentScreen, searchScreen } from "./library/index.js";
import { notesScreen } from "./notes/index.js";
import { personScreen } from "./people/index.js";
import { settingsScreen } from "./settings/index.js";
import { sourceScreen, sourcesScreen } from "./sources/index.js";
import type { App } from "../app/app.js";

/**
 * How a page opens something that belongs to another area. Opening an item keeps the page it was
 * opened from behind it; going to a place starts that place.
 */
/** One document, at one message or other item in it when that is named. */
export const openDocument = (app: App, id: string, item?: string): void =>
  app.nav.push(documentScreen(app, id, item));
export const openPerson = (app: App, id: string): void => app.nav.push(personScreen(app, id));
export const openSource = (app: App, id: string): void => app.nav.push(sourceScreen(app, id));
export const openApprovals = (app: App): void => app.nav.push(approvalsScreen(app));

export const showConversation = (app: App, id: string): void =>
  app.nav.show("ask", askScreen(app, id));
/** Starts a conversation with a question asked outside the page. */
export const askQuestion = (app: App, question: string): void =>
  app.nav.show("ask", askScreen(app, undefined, question));
export const showSearch = (app: App, query: string): void =>
  app.nav.show("search", searchScreen(app, query));
/** One source, in its place in the sidebar. */
export function showSource(app: App, id: string): void {
  app.nav.show("sources");
  openSource(app, id);
}
/** The page that adds a source, at one type when it is named. */
export const showAddSource = (app: App, type = ""): void =>
  app.nav.show("sources", sourcesScreen(app, type));
export const showSettings = (app: App, section: string): void =>
  app.nav.show("settings", settingsScreen(app, section));
/** The notes the owner told Omnesis. */
export const showNotes = (app: App): void => app.nav.show("notes", notesScreen(app));
