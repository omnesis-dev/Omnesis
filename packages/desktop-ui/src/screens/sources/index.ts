// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { PendingScreen } from "../pending.js";
import type { App } from "../../app/app.js";
import type { Screen } from "../../app/navigator.js";

export { accessIssues, needsAttention } from "./health.js";
export { sourceName } from "./identity.js";

/** Every source, or the way to add one. */
export const sourcesScreen = (_app: App, _add?: string): Screen => new PendingScreen("sources");

/** One source. */
export const sourceScreen = (_app: App, _source: string): Screen => new PendingScreen("sources");
