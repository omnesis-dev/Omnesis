// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { PendingScreen } from "../pending.js";
import type { App } from "../../app/app.js";
import type { Screen } from "../../app/navigator.js";

/** Everyone in the library. */
export const peopleScreen = (_app: App): Screen => new PendingScreen("people");

/** One person. */
export const personScreen = (_app: App, _person: string): Screen => new PendingScreen("people");
