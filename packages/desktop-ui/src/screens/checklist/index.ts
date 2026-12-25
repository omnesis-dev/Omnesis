// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { ChecklistScreen } from "./page.js";
import type { App } from "../../app/app.js";
import type { Screen } from "../../app/navigator.js";

/** What is left to set up. */
export const checklistScreen = (app: App): Screen => new ChecklistScreen(app);

export { ChecklistReadiness } from "./readiness.js";
