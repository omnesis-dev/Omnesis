// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { PendingScreen } from "../pending.js";
import type { App } from "../../app/app.js";
import type { Screen } from "../../app/navigator.js";

/** Telling Omnesis something, and what it was told. */
export const notesScreen = (_app: App): Screen => new PendingScreen("notes");
