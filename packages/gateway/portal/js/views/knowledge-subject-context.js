// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
import { html } from "htm/preact";
import { internalKnowledgeHref } from "./knowledge-claim-markdown.js";
import { KnowledgeIcon } from "../lib/knowledge-link-icons.js";
import { t, tRich } from "../lib/i18n.js";

/** Subject identity comes from the canonical owner and person registry, never the claim text. */
export function KnowledgeSubjectContext({ node }) {
  if (!["person_annotation", "doc_annotation"].includes(node.kind)) return null;
  const subject = node.subjectRef;
  if (node.kind === "doc_annotation") {
    const available = subject?.kind === "source" && typeof subject.id === "string" && subject.id;
    return html`<div class="kn-subject-context">${available
      ? tRich("content.knowledge.aboutSubject", { subject: html`<a href=${internalKnowledgeHref(`source:${subject.id}`)}><${KnowledgeIcon} kind="source" sourceId=${subject.sourceId} />${typeof subject.title === "string" && subject.title.trim() ? subject.title : t("content.knowledge.untitledDocument")}</a>` })
      : t("content.knowledge.documentUnavailable")}</div>`;
  }
  const available = subject?.kind === "person" && typeof subject.id === "string" && subject.id;
  return html`<div class="kn-subject-context">${available
    ? tRich("content.knowledge.aboutSubject", { subject: html`<a href=${`/portal/people/${encodeURIComponent(subject.id)}`}>${typeof subject.name === "string" && subject.name.trim() ? subject.name : t("content.knowledge.unnamedPerson")}</a>` })
    : t("content.knowledge.personUnavailable")}</div>`;
}
