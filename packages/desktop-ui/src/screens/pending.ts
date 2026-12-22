// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { Screen, type Place } from "../app/navigator.js";
import { ui, type UiNode } from "../runtime/element.js";
import { placeTitles } from "./titles.js";

/** Stands in for a page that is not written yet. */
export class PendingScreen extends Screen {
  constructor(private readonly place: Place) {
    super();
  }

  render(): UiNode {
    const { title, symbol } = placeTitles[this.place];
    return ui.page({ title }, ui.empty({ title, symbol }));
  }
}
