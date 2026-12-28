// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { RecoveryScreen } from "./recovery.js";
import { RemovalScreen } from "./removal.js";
import { RestoreFlow } from "./restore-flow.js";
import { RestoreScreen } from "./restore.js";
import { UpdatesScreen } from "./updates.js";
import type { App } from "../../app/app.js";
import type { Screen } from "../../app/navigator.js";

export { startFresh } from "./removing.js";
export { resetOmnesis } from "./reset.js";
export { relaunchButton, UpdateSteps } from "./updates.js";

/** New versions of Omnesis for this computer. */
export const updatesScreen = (app: App): Screen => new UpdatesScreen(app);
/** Replacing this computer's library with a saved backup. */
export const restoreScreen = (app: App): Screen => new RestoreScreen(app, new RestoreFlow(app));
/** Whether a page is the one that replaces this computer's library with a backup. */
export const restores = (screen: Screen): boolean => screen instanceof RestoreScreen;
/** Whether a restore waits only for the sign-in, so its owner may still turn back. */
export const postponable = (screen: Screen): boolean =>
  screen instanceof RestoreScreen && screen.postponable;
/** The key that opens backups when this computer's own key is lost. */
export const recoveryScreen = (app: App): Screen => new RecoveryScreen(app);
/** Stopping Omnesis here for good, with or without its data. */
export const removalScreen = (app: App): Screen => new RemovalScreen(app);
