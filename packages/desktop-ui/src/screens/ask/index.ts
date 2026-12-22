// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { AskScreen } from "./screen.js";
import type { App } from "../../app/app.js";
import type { Screen } from "../../app/navigator.js";

export { conversationsSection } from "./conversations-section.js";

/** A new conversation, or a stored one. A question is sent at once in a new one. */
export const askScreen = (app: App, conversation?: string, question?: string): Screen =>
  new AskScreen(app, conversation, question);
