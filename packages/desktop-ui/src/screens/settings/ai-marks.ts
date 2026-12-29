// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { ui, type UiNode } from "../../runtime/element.js";
import type { Icon } from "../../protocol/shapes.js";
import type { AiService } from "./ai-choices.js";
import type { AiSettings } from "./ai-settings.js";

/** Marks a service that answers without being able to read what it receives. */
export const privateMark = (): UiNode =>
  ui.badge({ key: "private", text: "Private", tone: "success", icon: { symbol: "shield" } });

/** What the mark of a private service stands for. */
export const privateExplanation = (name: string): UiNode =>
  ui.text({
    name,
    spans: [
      { text: "Private. ", bold: true, tone: "success" },
      {
        text: "What you send is encrypted for a protected machine that your library checks first, so the provider can’t read it.",
      },
    ],
  });

export const serviceIcon = (ai: AiSettings, service: AiService): Icon =>
  ai.icon(service.brand, service.kind === "custom" ? "server" : "sparkle");
