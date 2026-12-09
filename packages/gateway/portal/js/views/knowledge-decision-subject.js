// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
import { html } from "htm/preact";
import { t } from "../lib/i18n.js";
import { KnowledgeIcon } from "../lib/knowledge-link-icons.js";
import { internalKnowledgeHref } from "./knowledge-claim-markdown.js";

export function DecisionSubject({ subject }) {
  if (!subject) return html`<span class="cognition-dim">${t("agent.decision.subjectUnavailable")}</span>`;
  const href =
    subject.kind === "observation"
      ? `/portal/debug/brain/observations/${encodeURIComponent(subject.id)}`
      : internalKnowledgeHref(`${["source", "loop"].includes(subject.kind) ? subject.kind : "wiki"}:${subject.id}`);
  return html`<a href=${href}><${KnowledgeIcon} kind=${subject.kind} sourceId=${subject.sourceId} />${subject.title || t("agent.decision.untitled")}</a>`;
}

