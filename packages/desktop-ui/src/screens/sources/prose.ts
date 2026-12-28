// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { inlineSpans } from "../../app/markdown.js";
import { canFollow } from "../../app/web-links.js";
import { ui, type UiNode } from "../../runtime/element.js";
import type { App } from "../../app/app.js";
import type { TextTone } from "../../protocol/shapes.js";

/** A sentence a provider wrote, with its emphasis and links. */
export const prose = (app: App, text: string, tone?: TextTone): UiNode =>
  ui.text({
    spans: inlineSpans(text),
    selectable: true,
    ...(tone ? { tone } : {}),
    onLink: (url) => {
      if (canFollow(url)) app.run(app.call("openUrl", { url }));
    },
  });

/** What the owner has to enter somewhere else exactly as it is, which a provider writes as code. */
export const exactValues = (text: string): string[] => [
  ...new Set(
    inlineSpans(text)
      .filter(({ code }) => code)
      .map(({ text: value }) => value.trim())
      .filter(Boolean),
  ),
];
