// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { PendingScreen } from "../pending.js";
import type { App } from "../../app/app.js";
import type { Screen } from "../../app/navigator.js";

/** Settings, at one section when it is named. */
export const settingsScreen = (_app: App, _section?: string): Screen =>
  new PendingScreen("settings");
