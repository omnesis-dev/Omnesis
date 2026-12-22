// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { SourcesScreen } from "./list.js";
import { SourceScreen } from "./source.js";
import type { App } from "../../app/app.js";
import type { Screen } from "../../app/navigator.js";

/** Every source, and what needs the owner. */
export const sourcesScreen = (app: App): Screen => new SourcesScreen(app);

/** One source. */
export const sourceScreen = (app: App, source: string): Screen => new SourceScreen(app, source);

export { AddSourceScreen } from "./add.js";
export { SourceSetupScreen } from "./setup.js";
export { accessIssues, needsAttention } from "./health.js";
export { sourceName } from "./identity.js";
