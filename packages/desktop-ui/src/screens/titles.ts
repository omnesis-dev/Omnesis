// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { Place } from "../app/navigator.js";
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
