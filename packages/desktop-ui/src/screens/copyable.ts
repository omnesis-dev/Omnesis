// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { ui, type UiNode } from "../runtime/element.js";
import type { App } from "../app/app.js";

/** Text that the owner takes elsewhere exactly as it is, with a button that copies it. */
export const copyable = (
  app: App,
  code: { name?: string; label?: string; text: string; wrap?: boolean },
): UiNode =>
  ui.code({
    ...code,
    copyable: true,
    onCopy: () => app.run(app.call("copyText", { text: code.text })),
  });
