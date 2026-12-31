// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { friendlyDate } from "../../app/friendly-date.js";
import { markdownBlocks } from "../../app/markdown.js";
import { heldAnswerText, type Citation, type WaitingFor } from "../../library/approvals.js";
import { sourceIdentity } from "../../library/catalog.js";
import { DocumentPictures } from "../../library/document-pictures.js";
import { ui, type UiNode } from "../../runtime/element.js";
import { iconOf, nameOf } from "./agents.js";
import { openPolicy } from "./policy-page.js";
import { expiry, Loaded, OwnerMessage, quoted, refusalCode, sentence } from "./shared.js";
import { RequestScreen } from "./waiting.js";
import type { App } from "../../app/app.js";

/** One answer held for approval: what was asked, what would be sent, and the owner's decision. */
export class HeldAnswerScreen extends RequestScreen<"answer"> {
  readonly #detail = this.adopt(
    new Loaded(
      "held-answer-failure",
      "This request could not be opened. It may have expired.",
      () => this.app.library.approvals.answer(this.item.request.id),
    ),
  );

  /** For the owner, who decides: the assistant receives the row's words only. */
  readonly #pictures = this.adopt(new DocumentPictures(this.app));

  constructor(app: App, item: WaitingFor<"answer">) {
    super(app, item);
    this.own(
      this.#detail.subscribe(() => {
        const citations = this.#detail.value?.candidateCitations ?? [];
        void this.#pictures.load(citations.map(({ documentId }) => documentId));
      }),
    );
    void this.#detail.load();
  }

  protected readonly fallback = {
    approve: "This answer could not be approved. It may have expired.",
    deny: "This answer could not be declined. Try again.",
  };

  protected async approve(): Promise<void> {
    const shown = this.#detail.value;
    if (!shown) return;
    try {
      await this.app.library.approvals.decideAnswer(shown.id, true, heldAnswerText(shown).text);
    } catch (error) {
      if (refusalCode(error) !== "ANSWER_ACCESS_CHANGED") throw error;
      throw new OwnerMessage(
        "What this assistant may see changed after it asked, so this answer can’t be sent anymore.",
      );
    }
  }

  protected deny(): Promise<void> {
    return this.app.library.approvals.decideAnswer(this.item.request.id, false, "");
  }

  protected override reread(): void {
    void this.#detail.load();
  }

  render(): UiNode {
    const { app } = this;
    const detail = this.#detail.value;
    const agent = detail?.externalAgent ?? this.item.request.externalAgent;
    const name = nameOf(agent);
    const policy = detail?.review;
    const over = this.gone || (detail !== undefined && detail.status !== "pending");
    return ui.page(
      {
        name: "held-answer",
        title: over ? `${name} asked a question` : `${name} is waiting`,
        ...(over
          ? {}
          : { subtitle: `Approve only if you’re happy for ${name} to see this answer.` }),
        icon: iconOf(app, agent),
        width: "reading",
      },
      this.trouble.render(),
      this.#detail.problem(),
      this.#detail.waiting && ui.skeleton({ shape: "text", count: 3 }),
      detail && [
        ui.group({ title: "It asked" }, quoted("held-answer-question", detail.question)),
        ui.group(
          { title: "It would receive" },
          ui.card(
            { padded: true },
            detail.candidateAnswer
              ? ui.richText({
                  name: "held-answer-candidate",
                  blocks: revealLinks(markdownBlocks(detail.candidateAnswer)),
                })
              : ui.text({ name: "held-answer-candidate", text: "Nothing yet.", tone: "secondary" }),
          ),
        ),
        detail.candidateCitations.length > 0 &&
          ui.group(
            { name: "held-answer-sources", title: "Sources it would receive" },
            detail.candidateCitations.map((citation, index) =>
              citationRow(app, citation, index, this.#pictures),
            ),
          ),
        policy?.policyFamilyId &&
          ui.row({
            name: "reviewed-under",
            title: "Reviewed under",
            value: policy.policyFamilyName ?? "Privacy policy",
            icon: { symbol: "privacy" },
            onActivate: () => openPolicy(app, policy.policyFamilyId!),
          }),
        !this.gone &&
          ui.text({
            text: `${sentence(expiry(detail.expiresAt))}.`,
            style: "caption",
            tone: "secondary",
          }),
        detail.status === "pending"
          ? this.buttons({
              approve: { name: "held-answer-approve", title: "Approve" },
              deny: { name: "held-answer-deny", title: "Deny" },
            })
          : this.answered(),
      ],
    );
  }
}

/** Approving shares the title, date and links too, so each one shows in full. */
function citationRow(
  app: App,
  citation: Citation,
  index: number,
  pictures: DocumentPictures,
): UiNode {
  const source = sourceIdentity(app, citation.sourceType);
  const links = [citation.sourceUrl, citation.appUrl].flatMap((link) => link?.trim() || []);
  const date = friendlyDate(app.formats, citation.timestamp);
  return ui.row({
    name: `citation-${index}`,
    title: citation.title?.trim() || "Untitled",
    subtitle: [[source.name, date].filter(Boolean).join(" · "), ...links].join("\n"),
    icon: pictures.icon(citation.documentId, source.icon),
  });
}

/** Shows where a link leads beside its words, since the assistant receives the address too. */
export function revealLinks(
  blocks: ReturnType<typeof markdownBlocks>,
): ReturnType<typeof markdownBlocks> {
  type Spans = NonNullable<(typeof blocks)[number]["spans"]>;
  const reveal = (spans: Spans): Spans =>
    spans.flatMap(({ link, ...span }) =>
      link && link !== span.text ? [span, { text: ` (${link})`, tone: "secondary" }] : [span],
    );
  return blocks.map((block) => ({
    ...block,
    ...(block.spans ? { spans: reveal(block.spans) } : {}),
    ...(block.rows ? { rows: block.rows.map(({ cells }) => ({ cells: cells.map(reveal) })) } : {}),
  }));
}
