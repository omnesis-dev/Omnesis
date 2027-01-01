// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { isSecureUrl } from "../../app/lifecycle.js";
import { bareIcon, sourceIdentity } from "../../library/catalog.js";
import { ui, type Children, type UiNode } from "../../runtime/element.js";
import { openDocument, showSettings } from "../links.js";
import { AnswerText } from "./answer-text.js";
import { fields, words } from "./events.js";
import { citationsOf } from "./history.js";
import { toolArgument, toolCard, toolScope } from "./tools.js";
import { latestThought } from "./transcript.js";
import type { App } from "../../app/app.js";
import type { DocumentPictures } from "../../library/document-pictures.js";
import type { Icon } from "../../protocol/shapes.js";
import type { ActivityCard, ResearcherPart, TextPart, ToolPart, Turn } from "./history.js";

const COPIED_MS = 1_500;

/** How many of the sources a researcher reached stand beside its name. */
const MOST_SOURCES = 5;

// Both desktop hosts choose the matching outline when the window changes theme.
const brain = (stroke: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="${stroke}" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5.4a3.4 3.4 0 0 0-6.8 0v.7a4.2 4.2 0 0 0-2 6.4 4.4 4.4 0 0 0 2.1 7.3A3.6 3.6 0 0 0 12 18V5.4Zm0 0a3.4 3.4 0 0 1 6.8 0v.7a4.2 4.2 0 0 1 2 6.4 4.4 4.4 0 0 1-2.1 7.3A3.6 3.6 0 0 1 12 18M5.2 6.1q0 2 2.3 2.6m11.3-2.6q0 2-2.3 2.6M3.2 12.5q1-1 2.5-1m15.1 1q-1-1-2.5-1M7 16a3 3 0 0 0 3-3m7 3a3 3 0 0 1-3-3"/></svg>`;

/** A symbol beside secondary text, readable on light and dark. */
export const SECONDARY_ICON = "#7C8794";

export const documents = (count: number): string =>
  count === 1 ? "1 document" : `${count} documents`;

export const researcherStatus = ({ status, documents: read }: ResearcherPart): string => {
  switch (status) {
    case "complete":
    case "completed":
    case "done":
      return `Done · ${documents(read.length)}`;
    case "failed":
      return "Couldn’t finish";
    case "budget_exhausted":
      return "Stopped at its limit";
    case undefined:
    case "running":
      return read.length === 0 ? "Starting…" : `Reading ${documents(read.length)}`;
    default:
      return "Stopped";
  }
};

export interface TurnActions {
  edit(text: string): void;
  askAgain(text: string): void;
  showSources(): void;
}

interface Drawn {
  readonly state: string;
  readonly node: UiNode;
}

/** Draws the turns of a conversation. A turn that did not change stays the node it was. */
export class TurnsView {
  readonly #app: App;
  readonly #actions: TurnActions;
  readonly #changed: () => void;
  readonly #pictures: DocumentPictures;
  readonly #brain: Icon;
  readonly #drawn = new Map<string, Drawn>();
  /** Failures whose details show, by the turn they belong to. */
  readonly #expanded = new Set<string>();
  readonly #texts = new WeakMap<TextPart, AnswerText>();
  readonly #pieces = new WeakMap<object, UiNode>();
  #copied: string | undefined;
  #copiedTimer: NodeJS.Timeout | undefined;

  constructor(app: App, pictures: DocumentPictures, actions: TurnActions, changed: () => void) {
    this.#app = app;
    this.#brain = {
      asset: app.runtime.asset("image/svg+xml", brain("#000000"), "ask-brain"),
      darkAsset: app.runtime.asset("image/svg+xml", brain("#ffffff"), "ask-brain-dark"),
    };
    this.#pictures = pictures;
    this.#actions = actions;
    this.#changed = changed;
  }

  dispose(): void {
    clearTimeout(this.#copiedTimer);
  }

  /** The names or icons of sources, or the pictures of documents, changed, so every turn is drawn again. */
  reset(): void {
    this.#drawn.clear();
  }

  /** `inWorkspace`: the researchers of the last answer show below it instead. */
  draw(turns: readonly Turn[], waiting: boolean, inWorkspace: boolean, idle: boolean): UiNode[] {
    const names = new Set<string>();
    const nodes = turns.map((turn, index) => {
      const last = index === turns.length - 1;
      const question = turns[index - 1];
      const answers = question?.role === "user" ? question : undefined;
      // The answer has its place before its first event arrives.
      const key = answers && turn.role === "assistant" ? `answer-${answers.key}` : turn.key;
      const again = last && idle ? answers?.text : undefined;
      const state = [
        turn.revision,
        turn.id,
        turn.done,
        last && waiting,
        last && inWorkspace,
        again !== undefined,
        this.#copied === key,
        this.#expanded.has(key),
      ].join();
      names.add(key);
      const known = this.#drawn.get(key);
      if (known?.state === state) return known.node;
      const node =
        turn.role === "user"
          ? this.#question(key, turn)
          : this.#answer(key, turn, last && waiting, last && inWorkspace, again);
      this.#drawn.set(key, { state, node });
      return node;
    });
    for (const key of this.#drawn.keys()) if (!names.has(key)) this.#drawn.delete(key);
    const tail = turns.at(-1);
    if (waiting && tail?.role === "user") {
      nodes.push(
        ui.answer({ key: `answer-${tail.key}`, blocks: [], streaming: true, thinking: true }),
      );
    }
    return nodes;
  }

  #question(key: string, turn: Turn): UiNode {
    return ui.userMessage({
      key,
      text: turn.text,
      menu: [
        { id: "copy", title: "Copy", symbol: "copy" },
        { id: "edit", title: "Edit and Resend", symbol: "edit" },
      ],
      onMenu: (choice) => {
        if (choice === "edit") this.#actions.edit(turn.text);
        else this.#app.run(this.#app.call("copyText", { text: turn.text }));
      },
    });
  }

  #answer(
    key: string,
    turn: Turn,
    waiting: boolean,
    inWorkspace: boolean,
    again: string | undefined,
  ): UiNode {
    const text = turn.parts
      .flatMap((part) => (part.kind === "text" ? [part.text] : []))
      .join("\n\n");
    return ui.answer(
      {
        key,
        blocks: [],
        streaming: !turn.done,
        thinking: waiting,
        actions: turn.done && [
          turn.citations > 0 &&
            ui.button({
              name: `chat-citations-${key}`,
              title: turn.citations === 1 ? "1 citation" : `${turn.citations} citations`,
              symbol: "quote",
              style: "pill",
              tooltip: "Show the cited documents",
              onActivate: () => this.#actions.showSources(),
            }),
          text !== "" &&
            ui.button({
              key: "copy",
              title: this.#copied === key ? "Copied" : "Copy Answer",
              symbol: this.#copied === key ? "check" : "copy",
              style: "flat",
              iconOnly: true,
              onActivate: () => this.#copy(key, text),
            }),
        ],
      },
      turn.parts.map((part, index): Children => {
        const growing = !turn.done && index === turn.parts.length - 1;
        switch (part.kind) {
          case "text":
            return this.#text(part, index, growing);
          case "thinking":
            return ui.toolActivity({
              key: `part-${index}`,
              kind: "thought",
              title: "Thinking",
              detail: latestThought(part.text) || undefined,
              icon: { symbol: "sparkle" },
              state: "running",
            });
          case "tool":
            return this.#tool(part);
          case "researcher":
            // A finished answer reads clean: the researchers' work is in its citations.
            return !inWorkspace && !turn.done && this.#researcher(part);
        }
      }),
      this.#ending(key, turn, again),
    );
  }

  #text(part: TextPart, index: number, growing: boolean): UiNode[] {
    let text = this.#texts.get(part);
    if (!text) this.#texts.set(part, (text = new AnswerText()));
    return text.update(part.text, growing).map((piece, at) => {
      let node = this.#pieces.get(piece);
      if (!node) {
        node = ui.richText({
          key: `part-${index}-${at}`,
          blocks: piece.blocks,
          // An answer can repeat what a document says, so only an ordinary web address opens.
          onLink: (url) => {
            if (isSecureUrl(url)) this.#app.run(this.#app.call("openUrl", { url }));
          },
        });
        this.#pieces.set(piece, node);
      }
      return node;
    });
  }

  #tool(part: ToolPart): Children {
    const { presentation, label, symbol } = toolCard(part.tool);
    if (presentation === "ephemeral") return part.cards.map((card) => this.#activity(card));
    if (presentation === "citation") {
      return (
        !part.result &&
        ui.toolActivity({
          key: `tool-${part.id}`,
          kind: "citing",
          title: `Citing ${documents(citationsOf(part.tool, part.args))}`,
          state: "running",
        })
      );
    }
    const key = `tool-${part.id}`;
    const { result } = part;
    if (!result) {
      return ui.toolActivity({
        key,
        kind: "step",
        title: label ?? "Setting up a watch…",
        icon: { symbol },
        state: "running",
      });
    }
    const outcome = fields(result);
    const name = words(outcome.name);
    if (result.kind === "error") {
      return ui.toolActivity({
        key,
        kind: "step",
        title: `${label ?? "Setting up a watch"} couldn’t finish. Omnesis carried on without it.`,
        icon: { symbol: "warning" },
        state: "failed",
      });
    }
    const verb =
      result.kind === "trigger.toggled"
        ? outcome.enabled === true
          ? "Turned on watch"
          : "Turned off watch"
        : result.kind === "watch.upserted" || result.kind === "trigger.upserted"
          ? outcome.action === "created"
            ? "Created watch"
            : "Updated watch"
          : undefined;
    if (!verb) {
      return ui.toolActivity({
        key,
        kind: "step",
        title: label ?? toolArgument(part.args, part.summary),
        detail: label && toolArgument(part.args, part.summary),
        icon: { symbol },
        state: "done",
      });
    }
    return ui.card(
      { key, padded: true },
      ui.stack(
        { direction: "horizontal" },
        ui.icon({ icon: { symbol: "watch", tint: "accent" }, size: 20 }),
        ui.stack(
          { gap: "tight" },
          ui.text({
            spans: [
              { text: `${verb} `, tone: "secondary" },
              { text: name, bold: true },
            ],
          }),
          words(outcome.summary) &&
            ui.text({ text: words(outcome.summary), tone: "secondary", maxLines: 2 }),
        ),
      ),
    );
  }

  #activity(card: ActivityCard): UiNode {
    const { label = "", symbol } = toolCard(card.tool);
    const scope = toolScope(card.args);
    const line = card.lines[card.line];
    const icon: Icon | undefined = line?.sourceId
      ? bareIcon(sourceIdentity(this.#app, line.sourceId).icon)
      : line?.symbol && { symbol: line.symbol };
    return ui.toolActivity({
      name: `ask-tool-activity-${card.key}`,
      kind: "look",
      title: label,
      detail: toolArgument(card.args, card.summary) || undefined,
      icon: symbol === "brain" ? this.#brain : { symbol },
      scope: scope === undefined ? undefined : bareIcon(sourceIdentity(this.#app, scope).icon),
      state: card.phase === "running" ? "running" : card.failed ? "failed" : "done",
      fading: card.phase === "fading" || undefined,
      current: line?.text,
      currentIcon:
        line?.documentId === undefined || !this.#app.library.imageUnderstanding
          ? icon
          : this.#pictures.icon(line.documentId, icon ?? { symbol: "document" }),
    });
  }

  #researcher(part: ResearcherPart): UiNode {
    const sources = [...new Set(part.documents.flatMap(({ sourceId }) => sourceId ?? []))];
    return ui.toolActivity({
      key: `researcher-${part.id}`,
      kind: "researcher",
      title: part.title,
      detail: researcherStatus(part),
      icon: { symbol: "search" },
      sources: sources
        .slice(0, MOST_SOURCES)
        .map((id) => bareIcon(sourceIdentity(this.#app, id).icon)),
      state: part.status === undefined ? "running" : part.status === "failed" ? "failed" : "done",
    });
  }

  #ending(key: string, { ending, failure, parts }: Turn, again: string | undefined): Children {
    if (failure) {
      return ui.statusCard({
        key: "failure",
        kind: "failed",
        title: failure.message,
        ...(failure.details ? { detailsTitle: "Details", expanded: this.#expanded.has(key) } : {}),
        onToggle: (expanded) => {
          if (expanded) this.#expanded.add(key);
          else this.#expanded.delete(key);
          this.#changed();
        },
        details: failure.details && ui.code({ text: failure.details, wrap: true }),
        actions: [
          failure.remedy &&
            ui.button({
              key: "remedy",
              name: "chat-failure-remedy",
              title: failure.remedy === "model" ? "Choose a Model" : "Open AI Settings",
              onActivate: () => showSettings(this.#app, "ai"),
            }),
          failure.remedy !== "model" &&
            again !== undefined &&
            ui.button({
              key: "again",
              name: "chat-ask-again",
              title: "Ask Again",
              onActivate: () => this.#actions.askAgain(again),
            }),
        ],
      });
    }
    return (
      ending &&
      ui.stack(
        { key: "ending", direction: "horizontal", gap: "tight", align: "center" },
        ui.icon({
          icon: { symbol: ending === "stopped" ? "stop" : "info", color: SECONDARY_ICON },
          size: 16,
        }),
        ui.text({
          tone: "secondary",
          text:
            ending === "stopped"
              ? parts.length > 0
                ? "Response stopped. This answer is incomplete."
                : "Response stopped."
              : "This answer reached its length limit and may be incomplete.",
        }),
      )
    );
  }

  #copy(key: string, text: string): void {
    this.#app.run(this.#app.call("copyText", { text }));
    this.#copied = key;
    clearTimeout(this.#copiedTimer);
    this.#copiedTimer = setTimeout(() => {
      this.#copied = undefined;
      this.#changed();
    }, COPIED_MS);
    this.#changed();
  }
}

/** The documents named by the steps that pass by under the last answer. */
export function documentsPassing(turns: readonly Turn[]): string[] {
  return (turns.at(-1)?.parts ?? []).flatMap((part) => {
    if (part.kind === "researcher") return part.documents.map(({ id }) => id);
    if (part.kind !== "tool") return [];
    return part.cards.flatMap(({ lines }) => lines.flatMap(({ documentId }) => documentId ?? []));
  });
}

/** The documents a researcher read last, by name. */
const readDocuments = (app: App, part: ResearcherPart, pictures: DocumentPictures): UiNode[] =>
  part.documents.slice(-3).map(({ id, title, sourceId }) =>
    ui.stack(
      { key: id, direction: "horizontal", gap: "tight", align: "center" },
      ui.icon({
        icon: pictures.icon(
          id,
          sourceId ? sourceIdentity(app, sourceId).icon : { symbol: "document" },
        ),
        size: 16,
      }),
      ui.text({
        style: "caption",
        maxLines: 1,
        spans: [{ text: title, link: id, tone: "secondary" }],
        onLink: () => openDocument(app, id, { title, sourceId }),
      }),
    ),
  );

/** The researchers of a Deep Research question while they read. */
export const researchView = (
  app: App,
  parts: readonly ResearcherPart[],
  pictures: DocumentPictures,
): UiNode =>
  ui.stack(
    { name: "chat-research" },
    ui.stack(
      { direction: "horizontal", gap: "tight", align: "center" },
      ui.icon({ icon: { symbol: "search", color: SECONDARY_ICON }, size: 16 }),
      ui.text({ text: "Researching", tone: "secondary" }),
    ),
    ui.grid(
      { minTileWidth: 200 },
      parts.map((part) =>
        ui.tile(
          {
            key: part.id,
            title: part.title,
            detail: researcherStatus(part),
            status: {
              kind:
                part.status === undefined || part.status === "running"
                  ? "working"
                  : researcherStatus(part).startsWith("Done")
                    ? "ready"
                    : "attention",
            },
          },
          readDocuments(app, part, pictures),
        ),
      ),
    ),
  );
