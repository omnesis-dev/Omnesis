// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { DocumentScreen, type KnownDocument } from "./document.js";
import { SearchScreen } from "./search.js";
import type { App } from "../../app/app.js";
import type { Screen } from "../../app/navigator.js";

export type { KnownDocument };

/** Search, started with a query when one is given. */
export const searchScreen = (app: App, query?: string): Screen => new SearchScreen(app, query);

export const documentScreen = (app: App, document: string, known?: KnownDocument): Screen =>
  new DocumentScreen(app, document, known);
