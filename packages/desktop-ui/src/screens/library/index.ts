// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { PendingScreen } from "../pending.js";
import type { App } from "../../app/app.js";
import type { Screen } from "../../app/navigator.js";

/** Search, started with a query when one is given. */
export const searchScreen = (_app: App, _query?: string): Screen => new PendingScreen("search");

/** One document. */
export const documentScreen = (_app: App, _document: string): Screen => new PendingScreen("search");
