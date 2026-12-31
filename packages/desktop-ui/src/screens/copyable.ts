// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { ui, type UiNode } from "../runtime/element.js";
import type { App } from "../app/app.js";

/** Copies a text whose page doesn’t show it in full, and says so. */
export const copyText = (app: App, text: string): void =>
  app.run(app.call("copyText", { text }).then(() => app.call("toast", { text: "Copied" })));

/** Text that the owner takes elsewhere exactly as it is, with a button that copies it. */
export const copyable = (
  app: App,
  code: {
    key?: string;
    name?: string;
    label?: string;
    text: string;
    copyTitle?: string;
    wrap?: boolean;
  },
): UiNode =>
  ui.code({
    ...code,
    copyable: true,
    onCopy: () => app.run(app.call("copyText", { text: code.text })),
  });
