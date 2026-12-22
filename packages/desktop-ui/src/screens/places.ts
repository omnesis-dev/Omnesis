// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { Screen, type Place } from "../app/navigator.js";
import { ui, type UiNode } from "../runtime/element.js";
import type { App } from "../app/app.js";
import type { SymbolName } from "../protocol/shapes.js";

export const placeTitles: { readonly [P in Place]: { title: string; symbol: SymbolName } } = {
  ask: { title: "Ask", symbol: "ask" },
  search: { title: "Search", symbol: "search" },
  sources: { title: "Sources", symbol: "source" },
  people: { title: "People", symbol: "people" },
  notes: { title: "Tell Omnesis", symbol: "microphone" },
  devices: { title: "Devices", symbol: "devices" },
  assistants: { title: "Assistants", symbol: "assistants" },
  audit: { title: "Audit", symbol: "audit" },
  setup: { title: "Setup", symbol: "checklist" },
  settings: { title: "Settings", symbol: "settings" },
};

/** Stands in for a place whose pages are not written yet. */
class PendingScreen extends Screen {
  constructor(private readonly place: Place) {
    super();
  }

  render(): UiNode {
    const { title, symbol } = placeTitles[this.place];
    return ui.page({ title }, ui.empty({ title, symbol }));
  }
}

/** The first page of each place in the sidebar. */
export const placeScreens: { readonly [P in Place]: (app: App) => Screen } = {
  ask: () => new PendingScreen("ask"),
  search: () => new PendingScreen("search"),
  sources: () => new PendingScreen("sources"),
  people: () => new PendingScreen("people"),
  notes: () => new PendingScreen("notes"),
  devices: () => new PendingScreen("devices"),
  assistants: () => new PendingScreen("assistants"),
  audit: () => new PendingScreen("audit"),
  setup: () => new PendingScreen("setup"),
  settings: () => new PendingScreen("settings"),
};
