// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { friendlyDay } from "../../app/friendly-date.js";
import { Screen } from "../../app/navigator.js";
import { item as waitingItem } from "../../library/approvals.js";
import { ui, type Children, type UiNode } from "../../runtime/element.js";
import { agentIcon } from "./agents.js";
import { openRequest, waitingGroup } from "./approvals-page.js";
import { MOST_SESSIONS, readReviewerTrouble, type WatchReview } from "./audit.js";
import { DirectSessionScreen } from "./audit-direct.js";
import { ExchangeScreen } from "./audit-exchange.js";
import { AuditFeed, type AuditEntry, type AuditKind } from "./audit-feed.js";
import { activityText } from "./audit-watch-activity.js";
import {
  connectionOf,
  outcomeFilters,
  outcomeStatus,
  passesOutcome,
  reviewOutcome,
  sessionLabel,
} from "./audit-wording.js";
import { plural, Trouble } from "./shared.js";
import { openWatch } from "./watches-page.js";
import type { App } from "../../app/app.js";

const QUIET_MS = 30_000;
const MOVING_MS = 5_000;

const kinds: readonly { readonly id: AuditKind | "all"; readonly title: string }[] = [
  { id: "all", title: "All" },
  { id: "answer", title: "Answers" },
  { id: "direct", title: "Direct" },
  { id: "watches", title: "Watches" },
];

const EVERYONE = "All assistants";

const nothing: { readonly [K in AuditKind | "all"]: string } = {
  all: "No activity recorded",
  answer: "Nothing has left your library",
  direct: "No direct reads recorded",
  watches: "No activity recorded",
};

/** What assistants asked, read and watched, and what became of it. */
export class AuditScreen extends Screen {
  readonly #feed: AuditFeed;
  readonly #trouble = this.adopt(new Trouble("audit-failure"));
  #shownFailure: unknown;
  #kind: AuditKind | "all" = "all";
  #outcome = "all";
  #agent: string | undefined;
  #reviewerTrouble = false;
  #lastRead = 0;

  constructor(private readonly app: App) {
    super();
    const { approvals } = app.library;
    this.#feed = this.adopt(new AuditFeed(app.library));
    this.every(MOVING_MS, () => this.#tick());
    // A request that arrived or was answered shows here at once, whatever the interval.
    let waiting = this.#waitingKeys();
    let { watches } = approvals.features;
    this.own(
      approvals.subscribe(() => {
        const keys = this.#waitingKeys();
        const kept = approvals.features.watches;
        if (keys !== waiting || kept !== watches) void this.#read();
        waiting = keys;
        watches = kept;
        this.changed();
      }),
    );
  }

  #waitingKeys(): string {
    return this.app.library.approvals.waiting.map(({ key }) => key).join("\n");
  }

  override shown(): void {
    if (this.#lastRead > 0) void this.#read();
  }

  async #tick(): Promise<void> {
    const age = Date.now() - this.#lastRead;
    if (this.#feed.isMoving || age >= QUIET_MS - 500) await this.#read();
  }

  async #read(): Promise<void> {
    this.#lastRead = Date.now();
    await this.#follow(this.#feed.refresh());
  }

  /** Says at once what a read could not get. */
  async #follow(reading: Promise<void>): Promise<void> {
    await Promise.all([
      reading,
      readReviewerTrouble(this.app.library).then(
        (trouble) => (this.#reviewerTrouble = trouble),
        () => undefined,
      ),
    ]);
    if (this.disposed) return;
    const failure = this.#feed.failure(undefined);
    // The same trouble stays closed once the owner closed it, until something was read again.
    if (failure === undefined) this.#trouble.clear();
    else if (this.#shownFailure === undefined) {
      this.#trouble.show(failure, "Some activity could not be loaded.");
    }
    this.#shownFailure = failure;
    this.changed();
  }

  get #wanted(): AuditKind | undefined {
    return this.#kind === "all" ? undefined : this.#kind;
  }

  /** A request that waits is listed at the top instead. */
  #isPinned(entry: AuditEntry): boolean {
    const { approvals } = this.app.library;
    if (entry.source === "review") return !!approvals.find(`watchRequest:${entry.value.id}`);
    if (entry.source !== "answer" || entry.value.outcome !== "needs_review") return false;
    return !!approvals.find(`answer:${entry.value.approval?.id}`);
  }

  #passes(entry: AuditEntry): boolean {
    if (this.#isPinned(entry)) return false;
    if (this.#agent !== undefined && entry.agent !== this.#agent) return false;
    if (this.#kind !== "answer") return true;
    return entry.source === "answer" && passesOutcome(this.#outcome, entry.value.outcome);
  }

  render(): UiNode {
    const { app } = this;
    const feed = this.#feed;
    const window = feed.window(this.#wanted);
    const entries = window.entries.filter((entry) => this.#passes(entry));
    const waiting = feed.waiting(this.#wanted);
    const pinned = waitingGroup(app, "assistants");
    return ui.page(
      {
        name: "audit",
        title: "Audit",
        width: "wide",
        subtitle: "What assistants asked, read and watched, and what left your library.",
      },
      this.#reviewerTrouble &&
        ui.statusCard({
          name: "audit-reviewer-trouble",
          kind: "attention",
          title:
            "Some recent privacy checks could not finish. Those answers stay here until you review them.",
        }),
      this.#trouble.render(
        ui.button({
          name: "try-again",
          title: "Try Again",
          busy: feed.reading || feed.readingOlder,
          onActivate: () => void this.#follow(this.#feed.retry(this.#wanted)),
        }),
      ),
      pinned,
      this.#filters(window.entries),
      feed.showsOlder &&
        ui.button({
          name: "audit-show-newest",
          title: "Show Newest",
          symbol: "refresh",
          onActivate: () => void feed.showNewest(),
        }),
      this.#days(entries),
      // One list still loads: what the others hold cannot be placed yet.
      waiting && entries.length === 0 && ui.skeleton({ shape: "rows", count: 6 }),
      !waiting &&
        entries.length === 0 &&
        !pinned &&
        feed.failure(this.#wanted) === undefined &&
        this.#none(window.next.length > 0 || window.entries.length > 0),
      window.next.length > 0 &&
        ui.button({
          name: "audit-older",
          title: "Show Older",
          busy: feed.readingOlder,
          onActivate: () => void this.#follow(feed.readOlder(this.#wanted)),
        }),
      this.#directEnds(window.entries, window.next.length > 0) &&
        ui.text({
          style: "caption",
          tone: "secondary",
          text: `Direct reads show the ${MOST_SESSIONS} most recent sessions.`,
        }),
    );
  }

  #directEnds(entries: readonly AuditEntry[], more: boolean): boolean {
    return !more && entries.filter(({ source }) => source === "direct").length >= MOST_SESSIONS;
  }

  #none(filtered: boolean): UiNode {
    return ui.empty({
      name: "audit-none",
      title: filtered ? "No matching activity loaded" : nothing[this.#kind],
      ...(filtered
        ? {}
        : {
            message:
              "Questions, direct reads and watch activity appear here as assistants use Omnesis.",
          }),
      symbol: "audit",
    });
  }

  #filters(entries: readonly AuditEntry[]): Children {
    const { watches } = this.app.library.approvals.features;
    const agents = new Set(entries.map(({ agent }) => agent));
    if (this.#agent !== undefined) agents.add(this.#agent);
    const names = [...agents].sort((left, right) => left.localeCompare(right));
    const kindTabs = ui.tabs({
      name: "audit-kind",
      style: "segments",
      selected: this.#kind,
      items: kinds
        .filter(({ id }) => watches || id !== "watches")
        .map(({ id, title }) => ({ id, title })),
      onSelect: (id) => {
        this.#kind = kinds.find((kind) => kind.id === id)?.id ?? "all";
        this.changed();
      },
    });
    return [
      names.length > 1 || this.#agent !== undefined
        ? ui.stack(
            { direction: "horizontal", justify: "fill", align: "center" },
            kindTabs,
            ui.menuButton({
              name: "audit-agent",
              title: this.#agent ?? EVERYONE,
              items: [
                { id: "", title: EVERYONE, checked: this.#agent === undefined },
                ...names.map((name, index) => ({
                  id: name,
                  title: name,
                  checked: name === this.#agent,
                  sectionStart: index === 0,
                })),
              ],
              onChoose: (name) => {
                this.#agent = name || undefined;
                this.changed();
              },
            }),
          )
        : kindTabs,
      this.#kind === "answer" &&
        ui.chips({
          name: "audit-outcome",
          label: "Outcome",
          items: outcomeFilters.map((filter) => ({
            ...filter,
            selected: filter.id === this.#outcome,
          })),
          onSelect: (id) => {
            this.#outcome = id;
            this.changed();
          },
        }),
    ];
  }

  #days(entries: readonly AuditEntry[]): Children {
    const { formats } = this.app;
    const days = new Map<string, AuditEntry[]>();
    for (const entry of entries) {
      const day = friendlyDay(formats, new Date(entry.at).toISOString()) ?? "";
      days.set(day, [...(days.get(day) ?? []), entry]);
    }
    return [...days].map(([title, items]) => ui.group({ key: title, title }, items.map(this.#row)));
  }

  readonly #row = (entry: AuditEntry): UiNode => {
    const { app } = this;
    const row = (
      kind: string,
      about: readonly (string | false | null | undefined)[],
      options: Omit<Parameters<typeof ui.row>[0], "icon" | "subtitle">,
    ): UiNode =>
      ui.row({
        icon: agentIcon(app, entry.client),
        // Under one kind, the segment above already says it.
        subtitle: [this.#kind === "all" && kind, ...about].filter(Boolean).join(" · "),
        maxLines: 2,
        ...options,
      });
    const time = app.formats.time(entry.at);
    switch (entry.source) {
      case "answer": {
        const { value } = entry;
        const about = [
          entry.agent,
          connectionOf(value.externalAgent),
          value.watchFiring && "About a watch that fired",
          time,
        ];
        return row("Answer", about, {
          name: `audit-exchange-${value.taskId}`,
          title: value.question,
          status: outcomeStatus(value.outcome),
          onActivate: () => app.nav.push(new ExchangeScreen(app, value)),
        });
      }
      case "direct": {
        const { value } = entry;
        const about = [sessionLabel(value), plural(app, value.eventCount, "call"), time];
        return row("Direct", about, {
          name: `audit-direct-${value.id}`,
          title: `${entry.agent} read your library`,
          status: { kind: "info", label: "No privacy review" },
          onActivate: () => app.nav.push(new DirectSessionScreen(app, value)),
        });
      }
      case "review": {
        const { value } = entry;
        return row("Watch", [time, `“${value.interpretedCondition.summary}”`], {
          name: `audit-review-${value.id}`,
          title: `${entry.agent} ${value.revision > 1 ? "asked to change a watch" : "asked for a watch"}`,
          status: reviewOutcome(value).status,
          onActivate: () => this.#openReview(value),
        });
      }
      case "activity": {
        const { title, detail, status, watchId } = activityText(entry.value);
        return row("Watch", [time, detail], {
          name: `audit-activity-${entry.id}`,
          title,
          ...(status ? { status } : {}),
          ...(watchId
            ? { onActivate: () => openWatch(app, watchId, entry.value.watch?.label ?? undefined) }
            : {}),
        });
      }
    }
  };

  #openReview(review: WatchReview): void {
    openRequest(this.app, waitingItem("watchRequest", review.id, review, review.expiresAt));
  }
}
