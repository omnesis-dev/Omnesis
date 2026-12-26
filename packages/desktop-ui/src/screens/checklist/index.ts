// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { KeepAwakeScreen } from "./keep-awake.js";
import { ChecklistScreen } from "./page.js";
import type { App } from "../../app/app.js";
import type { Screen } from "../../app/navigator.js";

/** What is left to set up. */
export const checklistScreen = (app: App): Screen => new ChecklistScreen(app);

/** How to keep the computer that holds the library awake. */
export const keepAwakeScreen = (app: App): Screen => new KeepAwakeScreen(app);

export { ChecklistReadiness } from "./readiness.js";
