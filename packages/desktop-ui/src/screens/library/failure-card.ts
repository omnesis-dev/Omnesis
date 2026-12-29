// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { ui, type UiNode } from "../../runtime/element.js";

/** Why a part of a page is missing or what did not work, where that part would stand, with another try. */
export const failureCard = (
  name: string,
  text: string,
  retry?: { readonly name: string; readonly again: () => void },
): UiNode =>
  ui.statusCard({
    key: name,
    name,
    kind: "failed",
    title: text,
    actions: retry && ui.button({ name: retry.name, title: "Try Again", onActivate: retry.again }),
  });
