// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { html } from "htm/preact";
import { AssistantMarkdown } from "./agent/assistant-markdown.js";

/**
 * Source-owned setup prose; code spans are exact values to copy elsewhere. An
 * address written as one also opens, unless `linkValues` is false: a guide's
 * redirect address is typed into another site and leads nowhere by itself.
 */
export function SetupMarkdown({ text, className = "", linkValues = true }) {
  return html`<${AssistantMarkdown}
    text=${text}
    copyable=${true}
    blockImages=${true}
    plainValueFences=${false}
    linkCodeUrls=${linkValues}
    className=${`setup-markdown ${className}`}
  />`;
}
