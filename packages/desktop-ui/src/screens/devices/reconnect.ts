// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { CollectingScreen } from "./collecting.js";
import { reconnectScreen } from "./connect.js";
import { thisDevice } from "./kinds.js";
import type { App } from "../../app/app.js";
import type { DeviceRow } from "../../library/library.js";

/** This computer signs in again by itself; another device needs a code from here. */
export const openReconnect = (app: App, device: DeviceRow): void =>
  app.nav.push(
    device.id === thisDevice(app) ? new CollectingScreen(app) : reconnectScreen(app, device),
  );
