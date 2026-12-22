// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { PendingScreen } from "../pending.js";
import type { App } from "../../app/app.js";
import type { Screen } from "../../app/navigator.js";

/** Every device of the library. */
export const devicesScreen = (_app: App): Screen => new PendingScreen("devices");
