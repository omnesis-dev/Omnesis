// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { PendingScreen } from "../pending.js";
import type { App } from "../../app/app.js";
import type { Screen } from "../../app/navigator.js";

/** Connected assistants and what each may do. */
export const assistantsScreen = (_app: App): Screen => new PendingScreen("assistants");

/** What waits for the owner’s decision. */
export const approvalsScreen = (_app: App): Screen => new PendingScreen("assistants");

/** What assistants asked for and received. */
export const auditScreen = (_app: App): Screen => new PendingScreen("audit");
