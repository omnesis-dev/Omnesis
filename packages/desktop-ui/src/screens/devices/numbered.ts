// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { ui, type UiNode } from "../../runtime/element.js";

/** What to do, in order. */
export const numbered = (steps: readonly string[]): UiNode =>
  ui.group(
    {},
    steps.map((step, index) => ui.row({ key: index, title: `${index + 1}. ${step}` })),
  );
