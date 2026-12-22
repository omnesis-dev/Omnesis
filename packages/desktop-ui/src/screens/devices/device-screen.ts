// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { Screen } from "../../app/navigator.js";
import {
  HoldWatch,
  securityHoldBanner,
  waitingGroup,
  type ShowsRequests,
} from "../assistants/index.js";
import type { App } from "../../app/app.js";
import type { Children } from "../../runtime/element.js";

/** A page about devices. A device that asks to join is answered on it, wherever the owner is. */
export abstract class DeviceScreen extends Screen implements ShowsRequests {
  readonly showsRequests = "devices";
  readonly #hold: HoldWatch;

  constructor(protected readonly app: App) {
    super();
    this.#hold = this.adopt(new HoldWatch(app));
  }

  /** Why new devices are held, and the ones that ask to join: the first thing on the page. */
  protected waiting(): Children {
    return [securityHoldBanner(this.app, this.#hold), waitingGroup(this.app, "devices")];
  }
}
