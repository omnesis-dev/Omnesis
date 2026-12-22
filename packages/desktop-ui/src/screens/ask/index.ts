// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { PendingScreen } from "../pending.js";
import type { App } from "../../app/app.js";
import type { Screen } from "../../app/navigator.js";

/** A new conversation, or the one named. */
export const askScreen = (_app: App, _conversation?: string, _question?: string): Screen =>
  new PendingScreen("ask");
