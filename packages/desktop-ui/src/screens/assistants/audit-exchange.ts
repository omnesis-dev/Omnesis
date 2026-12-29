// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { friendlyDate, friendlyDay } from "../../app/friendly-date.js";
import { markdownBlocks } from "../../app/markdown.js";
import { Screen } from "../../app/navigator.js";
import { sourceIdentity } from "../../library/catalog.js";
import { ui, type Children, type UiNode } from "../../runtime/element.js";
import { DocumentPictures } from "../../library/document-pictures.js";
import { openDocument } from "../links.js";
import { iconOf } from "./agents.js";
import { openRequest } from "./approvals-page.js";
import {
  deleteConversation,
  readRecord,
  type AuditEvent,
  type AuditRecord,
  type Exchange,
} from "./audit.js";
import {
  LiveAnswer,
  liveAttempt,
  Openings,
  storedAttempt,
  transcripts,
} from "./audit-transcript.js";
import {
  callerName,
  checkFailed,
  citationChanges,
  comparisonLines,
  comparisonNote,
  decisionText,
  draftOf,
  findingLabels,
  generationFailed,
  modelText,
  stepText,
  stepTitle,
  outcomeStatus,
  outcomeTitle,
  sameCitations,
  stepStatus,
  storyOf,
  type CitationChange,
  type StoryStep,
} from "./audit-wording.js";
import { revealLinks } from "./held-answer.js";
import { openPolicy } from "./policy-page.js";
import { Loaded, OwnerMessage, quotedInside, Trouble } from "./shared.js";
import { openWatch } from "./watches-page.js";
import type { App } from "../../app/app.js";
import type { Citation } from "../../library/approvals.js";

const CHECKING_MS = 2_000;
const WAITING_MS = 5_000;

/** The heading over what happened before anything left, and the band those steps share. */
const INSIDE = { group: "Your machine", inside: true } as const;

type Clock = (at: number | null | undefined) => string | undefined;

/** One question from an assistant, and everything that happened to its answer. */
export class ExchangeScreen extends Screen {
  readonly #record: Loaded<AuditRecord>;
  readonly #openings = this.adopt(new Openings());
  readonly #pictures: DocumentPictures;
  readonly #trouble = this.adopt(new Trouble("audit-delete-failure"));
  #live: LiveAnswer | undefined;
  #deleting = false;
  #lastRead = 0;

  constructor(
    private readonly app: App,
    /** The question as the list showed it, until its record has been read. */
    private readonly from: Exchange,
  ) {
    super();
    this.#record = this.adopt(
      new Loaded("audit-record-failure", "The full history could not be loaded.", async () => {
        const record = await readRecord(app.library, from);
        if (!record) throw new OwnerMessage("This question is no longer in the record.");
        return record;
      }),
    );
    this.#pictures = this.adopt(new DocumentPictures(app));
    this.own(
      this.#record.subscribe(() => {
        const { draftCitations, pendingCitations, sharedCitations } = this.#exchange;
        const cited = [draftCitations, pendingCitations, sharedCitations].flat();
        void this.#pictures.load(cited.map(({ documentId }) => documentId));
      }),
    );
    this.own(app.library.approvals.subscribe(() => this.changed()));
    this.every(CHECKING_MS, () => this.#tick());
  }

  override shown(): void {
    if (this.#lastRead > 0) void this.#read();
  }

  get #exchange(): Exchange {
    return this.#record.value?.exchange ?? this.from;
  }

  /** Reads until the answer is settled: often while it is written, less while it waits. */
  async #tick(): Promise<void> {
    if (this.#record.trouble.title !== undefined) return;
    const { status, outcome } = this.#exchange;
    const waits = outcome === "needs_review" || outcome === "ready";
    const moves = status === "running" || outcome === "checking";
    if (this.#lastRead > 0 && !moves && !waits) return;
    if (waits && Date.now() - this.#lastRead < WAITING_MS - 500) return;
    await this.#read();
  }

  async #read(): Promise<void> {
    this.#lastRead = Date.now();
    await this.#record.load();
    if (this.disposed || this.#live || this.#exchange.status !== "running") return;
    this.#live = this.adopt(
      new LiveAnswer(this.app.library.api, this.from.taskId, () => void this.#read()),
    );
  }

  async #delete(): Promise<void> {
    const { app } = this;
    const agreed = await app.nav.confirm({
      name: "audit-delete-confirm",
      title: "Delete this conversation from Audit?",
      message:
        "It removes the record of every question and answer in it. What an assistant already received stays with it. This can’t be undone.",
      action: "Delete",
      destructive: true,
    });
    if (!agreed || this.#deleting) return;
    this.#deleting = true;
    this.#trouble.clear();
    this.changed();
    try {
      await deleteConversation(app.library, this.from.conversationId);
      app.nav.leave(this);
    } catch (error) {
      this.#trouble.show(error, "This conversation could not be deleted. Try again.");
    } finally {
      this.#deleting = false;
      if (!this.disposed) this.changed();
    }
  }

  render(): UiNode {
    const { app } = this;
    const exchange = this.#exchange;
    const firing = exchange.watchFiring;
    const firedWatch = firing?.watchId ?? undefined;
    return ui.page(
      {
        name: "audit-exchange",
        title: outcomeTitle(exchange),
        subtitle: `${callerName(exchange.externalAgent)} asked on ${app.formats.dateTime(exchange.createdAt)}`,
        icon: iconOf(app, exchange.externalAgent),
        width: "reading",
        actions: ui.menuButton({
          name: "audit-actions",
          title: "More",
          symbol: "more",
          iconOnly: true,
          busy: this.#deleting,
          items: [
            {
              id: "delete",
              title: "Delete Conversation…",
              symbol: "delete",
              destructive: true,
            },
          ],
          onChoose: () => void this.#delete(),
        }),
      },
      this.#trouble.render(),
      this.#record.problem(),
      firing &&
        ui.row({
          name: "audit-watch-firing",
          title: "About a watch that fired",
          icon: { symbol: "watch" },
          ...(firedWatch ? { onActivate: () => openWatch(app, firedWatch) } : {}),
        }),
      this.#story(),
      this.#record.waiting &&
        ui.skeleton({ name: "audit-detail-loading", shape: "rows", count: 3 }),
    );
  }

  #story(): UiNode {
    const { app } = this;
    const exchange = this.#exchange;
    const loaded = this.#record.value;
    const story = storyOf(exchange, loaded?.events ?? []);
    const at = this.#clock();
    const name = callerName(exchange.externalAgent);
    const shared = exchange.outcome === "shared" || exchange.outcome === "shared_with_reductions";
    const left = shared || story.released !== undefined || story.afterRelease.length > 0;
    const outside =
      shared || story.afterRelease.length > 0
        ? "Left your machine"
        : "Released, waiting to be collected";
    return ui.timeline(
      { name: "audit-story", label: "What happened to this question" },
      ui.timelineItem(
        {
          key: "asked",
          title: `${name} asked`,
          time: at(story.askedAt),
          icon: iconOf(app, exchange.externalAgent),
        },
        quotedInside("audit-question", exchange.question),
        ui.facts({
          name: "audit-caller",
          items: [
            { label: "Assistant", value: exchange.externalAgent.displayName },
            ...(exchange.externalAgent.connectionName
              ? [{ label: "Connection", value: exchange.externalAgent.connectionName }]
              : []),
            { label: "Workflow", value: exchange.workflow?.name || "Unnamed workflow" },
            { label: "Stated purpose", value: exchange.workflow?.purpose || "None given." },
          ],
        }),
      ),
      // Before the record is read, a missing step is not known to be missing.
      loaded && story.inside.map((step) => this.#step(step, at, shared)),
      left &&
        loaded &&
        ui.timelineItem(
          {
            key: "released",
            title: shared ? `${name} received the answer` : "The answer was released",
            time: at(exchange.sharedAt ?? story.released?.createdAt),
            group: outside,
            icon: { symbol: "external" },
          },
          this.#released(story.released, shared),
        ),
      loaded && story.afterRelease.map((event) => this.#recorded(event, at, { group: outside })),
    );
  }

  /** The time of each step, with its day wherever that is not the day of the one before. */
  #clock(): Clock {
    const { formats } = this.app;
    let day: string | undefined;
    return (at) => {
      if (at === null || at === undefined) return undefined;
      const own = friendlyDay(formats, new Date(at).toISOString());
      const time = formats.time(at);
      const label = own === day ? time : `${own}, ${time}`;
      day = own;
      return label;
    };
  }

  #step(step: StoryStep, at: Clock, shared: boolean): UiNode {
    if (step.kind === "step") return this.#recorded(step.event!, at, INSIDE);
    const exchange = this.#exchange;
    if (step.kind === "draft") {
      const failed = generationFailed(exchange);
      const drafting = exchange.status === "running" && draftOf(exchange) === undefined;
      return ui.timelineItem(
        {
          key: step.key,
          title: failed
            ? "Omnesis could not write an answer"
            : drafting
              ? "Omnesis is writing an answer"
              : "Omnesis wrote an answer",
          time: at(step.event?.createdAt),
          ...INSIDE,
          icon: { symbol: "sparkle" },
          ...(failed
            ? { status: { kind: "failed", label: "Failed" } }
            : drafting
              ? { status: { kind: "working" } }
              : {}),
        },
        this.#draft(step.event, drafting, shared, failed),
      );
    }
    const failed = checkFailed(exchange);
    // Without an answer there was nothing to check, or there is nothing to check yet.
    const checked =
      !generationFailed(exchange) &&
      (exchange.outcome !== "checking" || draftOf(exchange) !== undefined);
    return ui.timelineItem(
      {
        key: step.key,
        title: "Privacy check",
        time: at(step.event?.createdAt ?? exchange.resolvedAt),
        ...INSIDE,
        icon: { symbol: "privacy" },
        ...(failed
          ? { status: { kind: "failed", label: "Failed" } }
          : checked
            ? { status: outcomeStatus(exchange.outcome) }
            : {}),
      },
      this.#check(step.event, failed),
    );
  }

  #draft(
    event: AuditEvent | undefined,
    drafting: boolean,
    shared: boolean,
    failed: boolean,
  ): Children {
    const { app } = this;
    const exchange = this.#exchange;
    const draft = draftOf(exchange);
    const live = this.#live?.transcript;
    const omitted = exchange.agentTraceOmittedAttempts ?? 0;
    const stored = exchange.agentTraces.map((trace) => storedAttempt(app, trace));
    const last = Math.max(0, ...stored.map(({ number }) => number), stored.length + omitted);
    return [
      draft === undefined
        ? ui.text({
            key: "no-draft",
            tone: "secondary",
            text: drafting
              ? "There is no draft yet. Nothing has left your library."
              : "The draft is not available. Nothing of it left your library.",
          })
        : [
            answerText("audit-draft", draft),
            !shared &&
              ui.text({
                key: "stays",
                style: "caption",
                tone: "secondary",
                text: "This draft has not left your library.",
              }),
            this.#citations(
              "draft",
              "Cited in this draft",
              citationChanges(exchange.draftCitations),
            ),
          ],
      failed && this.#failure("draft", exchange),
      this.#model("Written by", modelText(event?.display)),
      transcripts(
        app,
        this.#openings,
        [...stored, ...(live ? [liveAttempt(live, last + 1)] : [])],
        omitted,
      ),
    ];
  }

  #check(event: AuditEvent | undefined, failed: boolean): Children {
    const { app } = this;
    const exchange = this.#exchange;
    const { review } = exchange;
    const why = review?.rationale?.trim() || event?.display.text?.trim();
    const findings = findingLabels(review);
    const waiting = app.library.approvals.find(`answer:${exchange.approval?.id}`);
    const policy = review?.policyFamilyId;
    return [
      ui.text({ name: "audit-decision", text: decisionText(exchange) }),
      failed && this.#failure("check", exchange),
      why && quotedInside("audit-reason", why),
      findings.length > 0 &&
        ui.stack(
          { key: "findings", direction: "horizontal", gap: "tight", wrap: true },
          findings.map((text) => ui.badge({ key: text, text })),
        ),
      reductionList("audit-reductions", exchange.reductions),
      policy &&
        review.policyFamilyName &&
        ui.row({
          name: "reviewed-under",
          title: "Reviewed under",
          value: review.policyFamilyName,
          icon: { symbol: "privacy" },
          onActivate: () => openPolicy(app, policy),
        }),
      this.#model("Checked by", modelText(event?.display)),
      waiting && [
        this.#citations(
          "pending",
          "Citations that would be shared",
          citationChanges(exchange.pendingCitations, this.#draftCitations),
        ),
        ui.button({
          name: "audit-review-answer",
          title: "Review",
          style: "suggested",
          onActivate: () => openRequest(app, waiting),
        }),
      ],
    ];
  }

  #released(event: AuditEvent | undefined, shared: boolean): Children {
    const exchange = this.#exchange;
    const comparison = event?.answerComparison;
    const lines = comparisonLines(comparison);
    const note = comparisonNote(comparison);
    const changes = citationChanges(exchange.sharedCitations, this.#draftCitations);
    return [
      event && this.#details(event, false),
      // The same words twice would only make the reader compare them.
      comparison?.kind !== "identical" &&
        exchange.sharedAnswer &&
        answerText("audit-shared-answer", exchange.sharedAnswer),
      lines &&
        ui.group(
          {
            key: "comparison",
            title: "Compared with the draft",
            description: "Removed lines were in the draft and did not leave your library.",
          },
          ui.diff({
            name: "audit-comparison",
            label: "The draft beside the released answer",
            lines,
          }),
        ),
      note !== undefined && ui.text({ key: "comparison-note", tone: "secondary", text: note }),
      shared &&
        !(this.#draftCitations && sameCitations(changes)) &&
        this.#citations("shared", "Citations shared", changes),
    ];
  }

  /** What to compare a release with: nothing when no draft was recorded. */
  get #draftCitations(): readonly Citation[] | undefined {
    const { draftAnswer, draftCitations } = this.#exchange;
    return draftAnswer ? draftCitations : undefined;
  }

  #recorded(event: AuditEvent, at: Clock, place: { group: string; inside?: true }): UiNode {
    const status = stepStatus(event);
    return ui.timelineItem(
      {
        key: event.id,
        title: stepTitle(event),
        time: at(event.createdAt),
        ...place,
        ...(status ? { status } : {}),
      },
      this.#details(event, true),
    );
  }

  #details(event: AuditEvent, withText: boolean): Children {
    const { detail, reductions } = event.display;
    const text = stepText(event);
    // The privacy check already lists what was removed from this answer.
    const known = this.#exchange.reductions;
    const others = reductions.filter((reduction) => !known.includes(reduction));
    const failure = event.display.failureMessage ?? event.display.failure?.message;
    return [
      withText && text && ui.text({ key: "text", text, selectable: true }),
      detail && ui.text({ key: "detail", text: detail, tone: "secondary", selectable: true }),
      failure &&
        failure !== text &&
        failure !== detail &&
        ui.text({ key: "failure", text: failure, tone: "danger", selectable: true }),
      reductionList(`audit-reductions-${event.id}`, others),
      this.#model("Model", modelText(event.display)),
    ];
  }

  #model(label: string, model: string | undefined): Children {
    return (
      model &&
      ui.text({
        key: `model-${label}`,
        style: "caption",
        tone: "secondary",
        text: `${label} ${model}`,
      })
    );
  }

  /** What went wrong in plain words, with what the model's provider said behind it. */
  #failure(step: string, { failure }: Exchange): Children {
    if (!failure) return undefined;
    const name = `audit-failure-${step}`;
    const technical = [failure.code, failure.detail].filter(Boolean).join("\n");
    return ui.statusCard({
      key: "failure",
      name,
      kind: "failed",
      title: failure.message?.trim() || "Omnesis recorded no reason.",
      ...(technical
        ? {
            detailsTitle: "Details",
            expanded: this.#openings.isOpen(name),
            details: ui.text({ text: technical, tone: "secondary", selectable: true }),
            onToggle: (open: boolean) => this.#openings.set(name, open),
          }
        : {}),
    });
  }

  #citations(step: string, title: string, changes: readonly CitationChange[]): Children {
    if (changes.length === 0) return undefined;
    const { app } = this;
    const withheld = !sameCitations(changes);
    return ui.group(
      {
        key: `citations-${step}`,
        name: `audit-citations-${step}`,
        title,
        ...(withheld
          ? { description: "Withheld: in the draft, and removed before anything left." }
          : {}),
      },
      changes.map((change, index) => {
        const { citation, removed, withheld: hidden } = change;
        const source = sourceIdentity(app, citation.sourceType);
        const date = friendlyDate(app.formats, citation.timestamp) ?? citation.timestamp;
        const mark = (field: (typeof hidden)[number]): string =>
          hidden.includes(field) ? " (withheld)" : "";
        const links = (["sourceUrl", "appUrl"] as const).flatMap((field) => {
          const link = citation[field]?.trim();
          return link ? [`${link}${mark(field)}`] : [];
        });
        return ui.row({
          name: `audit-citation-${step}-${index}`,
          title: `${citation.title?.trim() || "Untitled"}${mark("title")}`,
          subtitle: [
            [source.name, date && `${date}${mark("timestamp")}`].filter(Boolean).join(" · "),
            ...links,
          ].join("\n"),
          // The picture would say what a withheld title or citation no longer does.
          icon:
            removed || hidden.includes("title")
              ? source.icon
              : this.#pictures.icon(citation.documentId, source.icon),
          ...(removed || hidden.length > 0
            ? {
                status: {
                  kind: "off" as const,
                  label: removed ? "Withheld" : "Partly withheld",
                },
              }
            : {}),
          onActivate: () => openDocument(app, citation.documentId),
        });
      }),
    );
  }
}

/** An answer as it was written, with the address behind each of its links. */
const answerText = (name: string, answer: string): UiNode =>
  ui.card(
    { key: name, padded: true, tone: "secondary" },
    ui.richText({ name, blocks: revealLinks(markdownBlocks(answer)) }),
  );

const reductionList = (name: string, reductions: readonly string[]): Children =>
  reductions.length > 0 &&
  ui.group(
    { key: name, name, title: "Details removed before sharing" },
    reductions.map((title, index) =>
      ui.row({ key: `reduction-${index}`, title, icon: { symbol: "eyeOff" } }),
    ),
  );
