// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import "./chrome-api.js";
import { bootstrapContent } from "./content-bootstrap.js";
import { startPortalBridge } from "./portal-bridge.js";

/** Content-script entry, registered only for the portal of the paired gateway. */
bootstrapContent(
  globalThis,
  chrome.runtime,
  () => startPortalBridge({ window, origin: location.origin, runtime: chrome.runtime }),
  "__omnesisPortalAliveV1",
);

export {};
