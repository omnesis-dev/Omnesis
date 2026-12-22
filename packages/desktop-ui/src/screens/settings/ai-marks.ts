// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { ui, type UiNode } from "../../runtime/element.js";
import type { Icon } from "../../protocol/shapes.js";
import type { AiService } from "./ai-choices.js";
import type { AiSettings } from "./ai-settings.js";

/** Marks a service that answers without being able to read what it receives. */
export const privateMark = (): UiNode =>
  ui.badge({ key: "private", text: "Private", tone: "success", icon: { symbol: "shield" } });

export const serviceIcon = (ai: AiSettings, service: AiService): Icon =>
  ai.icon(service.brand, service.kind === "custom" ? "server" : "cloud");
