// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { Fragment } from "preact";
import { html } from "htm/preact";
import { useState } from "preact/hooks";

import { ConfirmModal } from "../../components/confirm-modal.js";
import { Modal } from "../../components/modal.js";
import { TextEditor } from "../../lib/json-editor.js";
import { t } from "../../lib/i18n.js";
import {
  asksForCredentials,
  CREDENTIAL_WORDS,
  decisionChoices,
  editSection,
  mentionsCredentialRule,
  POLICY_COLUMNS,
  sectionBody,
  setCredentialApproval,
  setDecision,
  shownInField,
} from "../../lib/policy-sections.js";

const DECISION_LABEL = {
  allow: "access.policySections.allow",
  reduce: "access.policySections.reduce",
  approve: "access.policySections.approve",
  deny: "access.policySections.deny",
};

function sectionTitle(section, index) {
  if (section.title) return section.title;
  return index === 0 ? t("access.policySections.introduction") : t("access.policySections.moreText");
}

const credentialStanding = (asks) =>
  asks ? t("access.policySections.credHeld") : t("access.policySections.credBlocked");

/** What the owner is asked before the gateway starts treating credentials another way. */
function CredentialQuestion({ question, onConfirm, onCancel }) {
  const asks = question?.asks;
  return html`<${ConfirmModal}
    open=${Boolean(question)}
    title=${asks ? t("access.policySections.askTitle") : t("access.policySections.blockTitle")}
    body=${html`<div class="policy-credential-question">
      ${question?.reason ? html`<p>${question.reason}</p>` : null}
      <p>${asks ? t("access.policySections.askBody") : t("access.policySections.blockBody")}</p>
      ${question?.together ? html`<p>${t("access.policySections.together")}</p>` : null}
    </div>`}
    confirmLabel=${asks ? t("access.policySections.askAction") : t("access.policySections.blockAction")}
    cancelLabel=${question?.reason ? t("access.policySections.keepEditing") : t("access.policies.cancel")}
    onConfirm=${onConfirm}
    onCancel=${onCancel}
  />`;
}

/** What saving would change about credentials, and whether the policy contradicts itself about them. */
export function CredentialReviewNote({ before, policy }) {
  const { asks, agree } = policy.credentials;
  const changed = asksForCredentials(before) !== asks;
  if (!changed && agree) return null;
  return html`<div class="privacy-banner warning" role="note">
    ${changed ? html`<p>${asks ? t("access.policySections.askBody") : t("access.policySections.blockBody")}</p>` : null}
    ${agree ? null : html`<p>${t("access.policySections.disagree")} ${credentialStanding(asks)}</p>`}
  </div>`;
}

/** The answers for one kind of information, one group of choices for each level of detail. */
function RuleDialog({ policy, label, onChange, onClose }) {
  const [question, setQuestion] = useState(null);
  const [problem, setProblem] = useState(null);
  const row = policy.table?.rows.find((candidate) => candidate.label === label);
  if (!row) return null;
  const isCredentials = label === CREDENTIAL_WORDS.rowLabel;

  function choose(column, decision) {
    setProblem(null);
    if (isCredentials && column === "exact") {
      const together = setCredentialApproval(policy.text, decision === "approve");
      if (together === null) setProblem(t("access.policySections.cannotAlign"));
      else setQuestion({ asks: decision === "approve", together });
      return;
    }
    const next = setDecision(policy.text, label, column, decision);
    if (next !== null) onChange(next);
  }

  return html`<${Fragment}>
    <${Modal} open title=${label} onClose=${onClose}>
      <div class="policy-rule-dialog">
        ${isCredentials ? html`<p class="policy-section-note">${credentialStanding(policy.credentials.asks)}</p>` : null}
        ${problem ? html`<div class="privacy-banner error" role="alert">${problem}</div>` : null}
        ${POLICY_COLUMNS.map((column) => html`<fieldset key=${column} class="policy-rule-choices">
          <legend>${t(`access.policySections.${column}`)}</legend>
          <p id=${`policy-rule-${column}`}>${t(`access.policySections.${column}Note`)}</p>
          ${decisionChoices(policy, row, column).map((decision) => html`<label key=${decision}>
            <input type="radio" name=${`policy-rule-${column}`} value=${decision}
              aria-describedby=${`policy-rule-${column}`}
              checked=${row[column] === decision}
              onChange=${() => choose(column, decision)} />
            <span><strong>${t(DECISION_LABEL[decision])}</strong>
              <small>${t(`access.policySections.${decision}Note`)}</small></span>
          </label>`)}
        </fieldset>`)}
        <div class="access-request-actions">
          <button type="button" class="btn-primary" onClick=${onClose}>${t("access.policySections.done")}</button>
        </div>
      </div>
    </${Modal}>
    <${CredentialQuestion}
      question=${question}
      onCancel=${() => setQuestion(null)}
      onConfirm=${() => { onChange(question.together); setQuestion(null); }}
    />
  </${Fragment}>`;
}

/** The words of one section. Closing keeps them in the draft; only Cancel leaves them out. */
function SectionDialog({ text, section, title, onChange, onClose }) {
  const [typed, setTyped] = useState(null);
  const [question, setQuestion] = useState(null);
  const [problem, setProblem] = useState(null);

  function finish() {
    if (typed === null) return onClose();
    const edit = editSection(text, section, typed);
    if (edit === null) return setProblem(t("access.policySections.moved"));
    if (edit.asks !== null) {
      return setQuestion({
        ...edit,
        reason: edit.asks ? t("access.policySections.lineAdded") : t("access.policySections.lineGone"),
      });
    }
    onChange(edit.text);
    return onClose();
  }

  const note = asksForCredentials(section.text)
    ? t("access.policySections.clauseNote")
    : mentionsCredentialRule(section) ? t("access.policySections.sentenceNote") : null;
  return html`<${Fragment}>
    <${Modal} open title=${title} size="lg" onClose=${finish}>
      <div class="policy-section-dialog">
        ${note ? html`<p class="policy-section-note">${note}</p>` : null}
        ${problem ? html`<div class="privacy-banner error" role="alert">${problem}</div>` : null}
        <div class="privacy-policy-code-editor">
          <${TextEditor} value=${typed ?? shownInField(sectionBody(section))} ariaLabel=${title} wrap onChange=${setTyped} />
        </div>
        <div class="access-request-actions">
          <button type="button" class="btn-secondary" onClick=${onClose}>${t("access.policies.cancel")}</button>
          <button type="button" class="btn-primary" onClick=${finish}>${t("access.policySections.done")}</button>
        </div>
      </div>
    </${Modal}>
    <${CredentialQuestion}
      question=${question}
      onCancel=${() => setQuestion(null)}
      onConfirm=${() => { onChange(question.together ?? question.text); onClose(); }}
    />
  </${Fragment}>`;
}

function RulesTable({ rows, onOpen }) {
  return html`<div class="portal-table-wrap"><table class="portal-table policy-rules-table">
    <thead><tr>
      <th>${t("access.policySections.information")}</th>
      ${POLICY_COLUMNS.map((column) => html`<th key=${column}>${t(`access.policySections.${column}`)}</th>`)}
    </tr></thead>
    <tbody>
      ${rows.map((row) => html`<tr key=${row.label} class="policy-rule-row" onClick=${() => onOpen(row.label)}>
        <td><button type="button" class="policy-rule-open" onClick=${(event) => { event.stopPropagation(); onOpen(row.label); }}>
          ${row.label}</button></td>
        ${POLICY_COLUMNS.map((column) => html`<td key=${column} data-column=${t(`access.policySections.${column}`)}
          class=${`policy-decision policy-decision--${row[column]}`}>${t(DECISION_LABEL[row[column]])}</td>`)}
      </tr>`)}
    </tbody>
  </table></div>`;
}

/**
 * A policy a part at a time: the rules table with a row for each kind of
 * information, and the sections written in words. Every change is a new whole
 * text handed to `onChange`.
 */
export function PolicySectionsEditor({ policy, onChange }) {
  const [openRule, setOpenRule] = useState(null);
  const [openSection, setOpenSection] = useState(null);
  const [problem, setProblem] = useState(null);
  const { asks, agree } = policy.credentials;
  const written = policy.sections
    .map((section, index) => ({ section, title: sectionTitle(section, index) }))
    .filter(({ section }) => section.kind === "text");

  function align() {
    const next = setCredentialApproval(policy.text, asks);
    if (next === null) setProblem(t("access.policySections.cannotAlign"));
    else { setProblem(null); onChange(next); }
  }

  return html`<div class="policy-sections">
    ${agree ? null : html`<div class="privacy-banner warning" role="alert">
      <p>${t("access.policySections.disagree")} ${credentialStanding(asks)}</p>
      ${problem ? html`<p>${problem}</p>` : null}
      <button type="button" class="btn-secondary" onClick=${align}>${t("access.policySections.align")}</button>
    </div>`}
    <section aria-label=${t("access.policySections.rulesTitle")}>
      <h3>${t("access.policySections.rulesTitle")}</h3>
      <${RulesTable} rows=${policy.table.rows} onOpen=${setOpenRule} />
    </section>
    ${written.length ? html`<section aria-label=${t("access.policySections.writtenTitle")}>
      <h3>${t("access.policySections.writtenTitle")}</h3>
      <ul class="policy-section-list">
        ${written.map(({ section, title }) => html`<li key=${section.start}>
          <button type="button" onClick=${() => setOpenSection({ section, title })}>
            <strong>${title}</strong>
            ${section.preview ? html`<span>${section.preview}</span>` : null}
          </button>
        </li>`)}
      </ul>
    </section>` : null}
    ${openRule === null ? null : html`<${RuleDialog} policy=${policy} label=${openRule}
      onChange=${onChange} onClose=${() => setOpenRule(null)} />`}
    ${openSection === null ? null : html`<${SectionDialog} text=${policy.text} section=${openSection.section}
      title=${openSection.title} onChange=${onChange} onClose=${() => setOpenSection(null)} />`}
  </div>`;
}
