// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { askScreen } from "./ask/index.js";
import { approvalsScreen } from "./assistants/index.js";
import { CollectingScreen, ConnectDeviceScreen } from "./devices/index.js";
import { documentScreen, searchScreen, type KnownDocument } from "./library/index.js";
import { notesScreen } from "./notes/index.js";
import { personScreen } from "./people/index.js";
import { settingsScreen, type SettingsSection } from "./settings/index.js";
import { AddSourceScreen, SourceSetupScreen, sourceScreen } from "./sources/index.js";
import type { App } from "../app/app.js";

/**
 * How a page opens something that belongs to another area. Opening an item keeps the page it was
 * opened from behind it; going to a place starts that place.
 */
/** One document. What the page it is opened from knows of it shows until the document is read. */
export const openDocument = (app: App, id: string, known?: KnownDocument): void =>
  app.nav.push(documentScreen(app, id, known));
/** One person, whose name shows until they are read. */
export const openPerson = (app: App, id: string, name?: string): void =>
  app.nav.push(personScreen(app, id, name));
export const openSource = (app: App, id: string): void => app.nav.push(sourceScreen(app, id));
export const openApprovals = (app: App): void => app.nav.push(approvalsScreen(app));

export const showConversation = (app: App, id: string): void =>
  app.nav.show("ask", askScreen(app, id));
/** Starts a conversation with a question asked outside the page. */
export const askQuestion = (app: App, question: string): void =>
  app.nav.show("ask", askScreen(app, undefined, question));
/** Starts a conversation with a question written but not sent. */
export function draftQuestion(app: App, question: string): void {
  app.library.conversations.unsent.drafts.set("", question);
  app.nav.show("ask");
}
export const showSearch = (app: App, query: string): void =>
  app.nav.show("search", searchScreen(app, query));
/** One source, in its place in the sidebar. */
export function showSource(app: App, id: string): void {
  app.nav.show("sources");
  openSource(app, id);
}
/** The page that adds a source, or the one that connects the type it names. */
export function showAddSource(app: App, type = ""): void {
  app.nav.show("sources");
  app.nav.push(type ? new SourceSetupScreen(app, type) : new AddSourceScreen(app));
}
export const connectPhone = (app: App): void => app.nav.push(new ConnectDeviceScreen(app, true));
/** Whether this computer adds its own items to the library. */
export const openCollecting = (app: App): void => app.nav.push(new CollectingScreen(app));
export const showSettings = (app: App, section: SettingsSection): void =>
  app.nav.show("settings", settingsScreen(app, section));
/** The notes the owner told Omnesis. */
export const showNotes = (app: App): void => app.nav.show("notes", notesScreen(app));
