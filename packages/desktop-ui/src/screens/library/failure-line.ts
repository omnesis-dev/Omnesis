// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { ui, type UiNode } from "../../runtime/element.js";

/**
 * Why a part of a page is missing: one line where that part would stand, with another try beside
 * it, or below it where there is no room.
 */
export const failureLine = (
  name: string,
  text: string,
  retry?: { readonly name: string; readonly again: () => void },
): UiNode =>
  ui.stack(
    { key: name, direction: "horizontal", gap: "tight", align: "center", wrap: true },
    ui.stack(
      { direction: "horizontal", gap: "tight", align: "center" },
      ui.icon({ icon: { symbol: "error", tint: "rose" }, size: 18 }),
      ui.text({ name, text }),
    ),
    retry &&
      ui.button({
        name: retry.name,
        title: "Try Again",
        style: "link",
        onActivate: retry.again,
      }),
  );
