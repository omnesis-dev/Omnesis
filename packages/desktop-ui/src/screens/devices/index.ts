// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { DevicesScreen } from "./list.js";
import type { App } from "../../app/app.js";
import type { Screen } from "../../app/navigator.js";

/** Every device of the library. */
export const devicesScreen = (app: App): Screen => new DevicesScreen(app);

export { CollectingScreen } from "./collecting.js";
export { ConnectDeviceScreen } from "./connect.js";
