// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { Screen } from "../../app/navigator.js";
import { ui, type Children, type UiNode } from "../../runtime/element.js";
import {
  asksForCredentials,
  CREDENTIAL_WORDS,
  decisionChoices,
  editSection,
  mentionsCredentialRule,
  POLICY_COLUMNS,
  readPolicy,
  sectionBody,
  setCredentialApproval,
  setDecision,
  shownInField,
  type PolicyColumn,
  type PolicyDecision,
  type PolicySection,
  type ReadPolicy,
} from "./policy-sections.js";
import type { App } from "../../app/app.js";
import type { PolicyModel } from "./policy-model.js";

const COLUMNS: Readonly<Record<PolicyColumn, { title: string; note: string }>> = {
  existence: { title: "Existence", note: "That there is something, and roughly when." },
  summary: { title: "Summary", note: "The gist, without exact details." },
  exact: { title: "Exact or original", note: "Exact details, quotes and files." },
};

const DECISIONS: Readonly<Record<PolicyDecision, { title: string; detail: string }>> = {
  allow: { title: "Allow", detail: "Released without asking you." },
  reduce: {
    title: "Release with reductions",
    detail: "Released with the private details taken out or made general.",
  },
  approve: { title: "Approval required", detail: "Waits until you approve that one answer." },
  deny: { title: "Deny", detail: "Never released, and you aren’t asked." },
};

const DISAGREE =
  "The table and the written rules say different things about passwords, codes and keys.";
const CANNOT_ALIGN =
  "Omnesis can’t change the written rules by itself here. Edit the policy as text.";
const TOGETHER = "The table and the written rules change together.";

const standing = (asks: boolean): string =>
  asks
    ? "Omnesis recognizes passwords, codes and keys itself. Every answer that contains one waits for your approval."
    : "Omnesis recognizes passwords, codes and keys itself. Every answer that contains one is blocked, and you can’t approve it.";
const consequence = (asks: boolean): string =>
  asks
    ? "Answers that contain passwords, codes or keys will wait for your approval each time, instead of being blocked."
    : "Answers that contain passwords, codes or keys will be blocked, and you won’t be able to approve them.";
const actionFor = (asks: boolean): string => (asks ? "Ask Every Time" : "Block Them");

const titleOf = (section: PolicySection, index: number): string =>
  section.title || (index === 0 ? "Introduction" : "More text");

/** What saving would change about credentials, and whether the policy contradicts itself about them. */
export function credentialReview(before: string, after: string): Children {
  const { asks, agree } = readPolicy(after).credentials;
  const changed = asksForCredentials(before) !== asks;
  if (!changed && agree) return undefined;
  const said = agree ? [] : [`${DISAGREE} ${standing(asks)}`];
  const [title, message] = changed ? [consequence(asks), ...said] : said;
  return ui.statusCard({
    name: "policy-review-credentials",
    kind: "attention",
    title: title!,
    ...(message === undefined ? {} : { message }),
  });
}

/** A policy a part at a time: a row for each kind of information, then the written sections. */
export function policyParts(app: App, model: PolicyModel, policy: ReadPolicy): Children {
  const { asks, agree } = policy.credentials;
  const aligned = agree ? null : setCredentialApproval(policy.text, asks);
  return [
    !agree &&
      ui.statusCard({
        name: "policy-disagrees",
        kind: "attention",
        title: DISAGREE,
        message: aligned === null ? `${standing(asks)} ${CANNOT_ALIGN}` : standing(asks),
        actions:
          aligned !== null &&
          ui.button({
            name: "policy-agree",
            title: "Make Them Agree",
            onActivate: () => model.edit(aligned),
          }),
      }),
    ui.group(
      {
        title: "What may leave",
        description: "An answer is checked against these rules before it leaves your library.",
      },
      policy.table?.rows.map((row, index) =>
        ui.row({
          name: `policy-rule-${index}`,
          title: row.label,
          subtitle: POLICY_COLUMNS.map(
            (column) => `${COLUMNS[column].title}: ${DECISIONS[row[column]].title}`,
          ).join(" · "),
          onActivate: () => app.nav.push(new PolicyRuleScreen(app, model, row.label)),
        }),
      ),
    ),
    policy.sections.some(({ kind }) => kind === "text") &&
      ui.group(
        { title: "Written rules" },
        policy.sections.map(
          (section, index) =>
            section.kind === "text" &&
            ui.row({
              name: `policy-section-${index}`,
              title: titleOf(section, index),
              ...(section.preview ? { subtitle: section.preview, maxLines: 2 } : {}),
              onActivate: () =>
                app.nav.push(new PolicySectionScreen(app, model, section, titleOf(section, index))),
            }),
        ),
      ),
  ];
}

/** What may leave of one kind of information. */
class PolicyRuleScreen extends Screen {
  #cannotAlign = false;

  constructor(
    private readonly app: App,
    private readonly model: PolicyModel,
    private readonly label: string,
  ) {
    super();
    this.own(model.subscribe(() => this.changed()));
  }

  async #choose(column: PolicyColumn, decision: PolicyDecision): Promise<void> {
    this.#cannotAlign = false;
    if (this.label === CREDENTIAL_WORDS.rowLabel && column === "exact") {
      await this.#chooseCredentials(decision === "approve");
    } else {
      const next = setDecision(this.model.draft, this.label, column, decision);
      if (next !== null) this.model.edit(next);
    }
    // Shows what the policy says, also when it did not take the choice.
    if (!this.disposed) this.changed();
  }

  async #chooseCredentials(asks: boolean): Promise<void> {
    const { draft } = this.model;
    const next = setCredentialApproval(draft, asks);
    if (next === null) {
      this.#cannotAlign = true;
      return;
    }
    const agreed = await this.app.nav.confirm({
      name: "policy-credentials-confirm",
      title: asks ? "Ask you about passwords, codes and keys?" : "Block passwords, codes and keys?",
      message: `${consequence(asks)} ${TOGETHER}`,
      action: actionFor(asks),
    });
    if (agreed && !this.disposed && this.model.draft === draft) this.model.edit(next);
  }

  render(): UiNode {
    const policy = readPolicy(this.model.draft);
    const row = policy.table?.rows.find(({ label }) => label === this.label);
    return ui.page(
      { name: "policy-rule-page", title: this.label, subtitle: this.model.name, width: "reading" },
      row === undefined
        ? ui.statusCard({
            name: "policy-rule-gone",
            kind: "attention",
            title: "This kind of information is no longer in the policy.",
          })
        : [
            this.label === CREDENTIAL_WORDS.rowLabel &&
              ui.text({
                name: "policy-rule-credentials",
                text: standing(policy.credentials.asks),
                tone: "secondary",
              }),
            this.#cannotAlign &&
              ui.statusCard({
                name: "policy-rule-failure",
                kind: "attention",
                title: CANNOT_ALIGN,
              }),
            POLICY_COLUMNS.map((column) =>
              ui.group(
                { key: column, title: COLUMNS[column].title },
                ui.text({ text: COLUMNS[column].note, tone: "secondary" }),
                ui.radioGroup({
                  name: `policy-rule-${column}`,
                  style: "plain",
                  label: COLUMNS[column].title,
                  value: row[column],
                  options: decisionChoices(policy, row, column).map((value) => ({
                    value,
                    ...DECISIONS[value],
                  })),
                  onChange: (decision) => void this.#choose(column, decision as PolicyDecision),
                }),
              ),
            ),
          ],
    );
  }
}

/** The words of one section, written into the draft as they are typed. */
class PolicySectionScreen extends Screen {
  /** The policy the section was read from, and the draft as this page last left it. */
  readonly #opened: string;
  #written: string;
  #typed: string | undefined;
  #moved = false;

  constructor(
    private readonly app: App,
    private readonly model: PolicyModel,
    private readonly section: PolicySection,
    private readonly title: string,
  ) {
    super();
    this.#opened = model.draft;
    this.#written = model.draft;
  }

  #type(typed: string): void {
    this.#typed = typed;
    const edit =
      this.model.draft === this.#written ? editSection(this.#opened, this.section, typed) : null;
    this.#moved = edit === null;
    if (edit) {
      this.#written = edit.text;
      this.model.edit(edit.text);
    }
    this.changed();
  }

  /** What the words typed here do to answers that hold a credential. */
  #credentials(): Children {
    const edit =
      this.#typed === undefined ? null : editSection(this.#opened, this.section, this.#typed);
    if (edit && edit.asks !== null) {
      const { asks, together } = edit;
      return ui.statusCard({
        name: "policy-section-credentials",
        kind: "attention",
        title: asks
          ? "This section now has the exact line Omnesis looks for."
          : "This section no longer has the exact line Omnesis looks for.",
        message: `${consequence(asks)} ${together === null ? CANNOT_ALIGN : TOGETHER}`,
        actions:
          together !== null &&
          ui.button({
            name: "policy-section-align",
            title: actionFor(asks),
            onActivate: () => {
              this.model.edit(together);
              this.app.nav.leave(this);
            },
          }),
      });
    }
    const note = asksForCredentials(this.section.text)
      ? "Omnesis looks for the exact line that starts with “Credential release”. If you change or remove it, answers that contain passwords, codes or keys are blocked, and you can’t approve them."
      : mentionsCredentialRule(this.section)
        ? "This section describes what happens to passwords, codes and keys, but changing its words doesn’t change that. Choose it under “What may leave”."
        : undefined;
    return note && ui.text({ name: "policy-section-note", text: note, tone: "secondary" });
  }

  render(): UiNode {
    return ui.page(
      {
        name: "policy-section-page",
        title: this.title,
        subtitle: this.model.name,
        width: "reading",
      },
      this.#moved
        ? ui.statusCard({
            name: "policy-section-moved",
            kind: "attention",
            title:
              "The policy changed while this section was open. Copy your text, close the section and open it again.",
          })
        : this.#credentials(),
      ui.card(
        { padded: true },
        ui.textRow({
          name: "policy-section-text",
          label: "Section text",
          input: "multiline",
          bare: true,
          document: true,
          value: this.#typed ?? shownInField(sectionBody(this.section)),
          onChange: (text) => this.#type(text),
        }),
      ),
    );
  }
}
