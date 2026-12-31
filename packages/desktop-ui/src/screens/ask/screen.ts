// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { notResponding, plainName, providerName } from "../../library/model-names.js";
import { Screen } from "../../app/navigator.js";
import { loadProviderLogo, providerIcon } from "../../library/provider-logo.js";
import { ui, type Children, type UiNode } from "../../runtime/element.js";
import { DocumentPictures } from "../../library/document-pictures.js";
import { firstSource } from "../first-source.js";
import { showSettings } from "../links.js";
import { Chat, type ModelInfo, type Origin } from "./chat.js";
import { composerView } from "./composer-view.js";
import { sourcesView } from "./sources-view.js";
import {
  documents,
  documentsPassing,
  researchView,
  SECONDARY_ICON,
  TurnsView,
} from "./turns-view.js";
import type { App } from "../../app/app.js";
import type { Evidence } from "./evidence.js";

const CONFIDENTIAL_GREEN = "#3FA66B";

const TASK_STATES: Readonly<Record<string, string>> = {
  open: "Open",
  snoozed: "Snoozed",
  done: "Done",
  dismissed: "Dismissed",
};

/** "ChatGPT · gpt-5": the service and the model that answer. */
const modelLine = ({ providerLabel, modelName }: ModelInfo): string =>
  [providerName(providerLabel), plainName(modelName)].filter(Boolean).join(" · ");

/** Ask: a new conversation, or a stored one. */
export class AskScreen extends Screen {
  readonly #app: App;
  readonly #chat: Chat;
  readonly #turns: TurnsView;
  readonly #pictures: DocumentPictures;
  #cited: readonly Evidence[] = [];
  #sourcesOpen = false;
  #sources: { readonly evidence: readonly Evidence[]; readonly node: UiNode } | undefined;

  constructor(app: App, conversation?: string, question?: string) {
    super();
    this.#app = app;
    this.#chat = this.adopt(new Chat(app, conversation, question));
    this.#pictures = new DocumentPictures(app, { descriptions: true });
    this.own(() => this.#pictures.dispose());
    this.#turns = new TurnsView(
      app,
      this.#pictures,
      {
        edit: (text) => this.#chat.edit(text),
        askAgain: (text) => app.run(this.#chat.send(text)),
        showSources: () => this.#showSources(true),
      },
      () => this.changed(),
    );
    this.own(() => this.#turns.dispose());
    this.own(
      app.library.catalog.subscribe(() => {
        this.#turns.reset();
        this.#sources = undefined;
      }),
    );
    this.own(
      this.#pictures.subscribe(() => {
        this.#turns.reset();
        this.#sources = undefined;
        this.changed();
      }),
    );
    const followEvidence = (): void => {
      const { items } = this.#chat.transcript.evidence;
      if (items === this.#cited) return;
      this.#cited = items;
      void this.#pictures.load(
        items.flatMap((item) =>
          "document" in item ? item.document.ref.documentId : (item.record.boundDocumentId ?? []),
        ),
      );
    };
    this.own(this.#chat.subscribe(followEvidence));
    followEvidence();
    this.own(
      this.#chat.subscribe(
        () => void this.#pictures.load(documentsPassing(this.#chat.transcript.turns)),
      ),
    );
    let provider: string | undefined;
    const followModel = (): void => {
      const next = this.#chat.model?.providerId;
      if (next === undefined || next === provider) return;
      provider = next;
      void loadProviderLogo(app, next).then(() => this.changed());
    };
    this.own(this.#chat.subscribe(followModel));
    followModel();
  }

  override shown(): void {
    this.#chat.present();
  }

  render(): UiNode {
    const chat = this.#chat;
    const { transcript } = chat;
    const talking =
      chat.opening ||
      transcript.turns.length > 0 ||
      chat.origin !== undefined ||
      chat.held !== undefined;
    return ui.page(
      {
        title: "Ask Omnesis",
        width: "full",
        scrolls: false,
        glow: !talking && !chat.missing && !chat.needsModel,
        actions: ui.button({
          name: "chat-new",
          title: "New Conversation",
          symbol: "compose",
          style: "flat",
          iconOnly: true,
          onActivate: () => this.#app.show("ask"),
        }),
        footer: (talking || chat.needsModel) && !chat.missing && this.#footer(),
      },
      chat.missing ? this.#missing() : talking ? this.#conversation() : this.#start(),
    );
  }

  #missing(): UiNode {
    return ui.empty(
      {
        title: "This conversation is no longer in your library",
        message: "It may have been deleted on another device.",
        symbol: "chat",
      },
      this.#startNew(),
    );
  }

  #startNew(): UiNode {
    return ui.button({
      name: "chat-start-new",
      title: "Start a New Conversation",
      style: "suggested",
      onActivate: () => {
        this.#chat.carryDraft();
        this.#app.show("ask");
      },
    });
  }

  /** The page of a conversation that has not begun. */
  #start(): UiNode {
    const chat = this.#chat;
    if (chat.needsModel) {
      const why = {
        name: "chat-empty-title",
        symbol: "sparkle",
        ...(chat.model?.configured
          ? {
              title: "Omnesis can’t answer right now",
              message: `${notResponding(chat.model)} Until it does, or you choose another model, you can still search your library and read past conversations.`,
            }
          : {
              title: "Choose an AI model to get answers",
              message:
                "Omnesis uses an AI model to answer questions about your information. Until you choose one, you can still search your library and read past conversations.",
            }),
      } as const;
      return ui.stack(
        { key: "needs-model", align: "center", justify: "center" },
        ui.card({}, ui.empty(why, this.#chooseModel())),
      );
    }
    const first = firstSource(
      this.#app,
      "Add your first source to give Omnesis information to search. Your originals stay where they are.",
    );
    return ui.landing(
      {
        name: "chat-empty-title",
        title: "Ask Omnesis about your library",
        message: first?.message,
        caption: this.#model(false),
      },
      first?.action,
      this.#composer(),
    );
  }

  #chooseModel(): UiNode {
    return ui.button({
      name: "chat-setup-model",
      title: "Choose a Model",
      style: "suggested",
      onActivate: () => showSettings(this.#app, "ai"),
    });
  }

  #conversation(): UiNode {
    const chat = this.#chat;
    const { transcript } = chat;
    const evidence = transcript.evidence.items;
    const { researchers, plan } = transcript;
    return ui.split(
      {
        key: `conversation-${chat.key}`,
        name: "chat-panes",
        ratio: 0.66,
        secondaryTitle: "Sources",
        secondaryOpen: this.#sourcesOpen,
        onToggle: (open) => this.#showSources(open),
        secondary: evidence.length > 0 && this.#evidence(evidence),
      },
      chat.opening
        ? ui.skeleton({ name: "chat-history-loading", shape: "conversation" })
        : ui.transcript(
            {
              name: "chat-transcript",
              conversation: chat.key,
              atAnswer: chat.opensAtAnswer,
              ...(chat.hasOlder ? { onReachStart: () => void chat.loadOlder() } : {}),
            },
            chat.hasOlder &&
              ui.progress({ key: "earlier-messages", label: "Loading earlier messages" }),
            chat.origin && this.#origin(chat.origin),
            this.#turns.draw(
              transcript.turns,
              transcript.waiting,
              researchers.length > 0,
              chat.canSend && !chat.busy,
            ),
            chat.held && ui.userMessage({ key: chat.held.id, text: chat.held.text, pending: true }),
            plan.length > 0 &&
              ui.steps({
                name: "chat-plan",
                plan: true,
                title: `Plan · ${plan.filter(({ status }) => status === "done").length} of ${plan.length} done`,
                items: plan.map(({ id, label, status }) => ({
                  id,
                  title: label,
                  state:
                    status === "done" ? "done" : status === "in_progress" ? "active" : "pending",
                })),
              }),
            researchers.length > 0 && researchView(this.#app, researchers, this.#pictures),
          ),
    );
  }

  #evidence(evidence: readonly Evidence[]): UiNode {
    if (this.#sources?.evidence !== evidence) {
      this.#sources = { evidence, node: sourcesView(this.#app, evidence, this.#pictures) };
    }
    return this.#sources.node;
  }

  #showSources(open: boolean): void {
    this.#sourcesOpen = open;
    this.changed();
  }

  #footer(): Children {
    return [this.#composer(), this.#model(true)];
  }

  /** Where the next question is written, below what there is to say about it. */
  #composer(): Children {
    const chat = this.#chat;
    return [
      this.#notice(),
      chat.waiting &&
        !chat.usable &&
        ui.text({
          name: "chat-held-question",
          text: "Omnesis will send your question as soon as an AI model can answer it.",
          tone: "secondary",
        }),
      composerView(this.#app, chat),
    ];
  }

  /** One plain sentence about the state of the conversation, when there is something to say. */
  #notice(): Children {
    const chat = this.#chat;
    if (chat.terminal) {
      // The answer that failed has said why.
      if (chat.transcript.turns.at(-1)?.failure) {
        return ui.stack(
          { key: "notice-ended", direction: "horizontal", justify: "center" },
          this.#startNew(),
        );
      }
      return ui.statusCard({
        key: "notice-ended",
        kind: "info",
        title:
          chat.terminal === "tooLong"
            ? "This conversation no longer fits in the selected model’s context window. Start a new conversation to continue."
            : chat.terminal === "missing"
              ? "This conversation is no longer in your library. Start a new conversation to keep asking."
              : "This conversation can’t continue. Start a new conversation to keep asking.",
        actions: this.#startNew(),
      });
    }
    if (chat.needsModel && chat.conversation !== undefined && !chat.opening) {
      return ui.statusCard({
        key: "notice-model",
        ...(chat.model?.configured
          ? {
              kind: "attention",
              title: `${notResponding(chat.model)} You can still read this conversation.`,
            }
          : {
              kind: "info",
              symbol: "sparkle",
              title: "Choose an AI model to keep asking. You can still read this conversation.",
            }),
        actions: this.#chooseModel(),
      });
    }
    if (chat.failure === undefined) return null;
    if (chat.canDismissFailure) {
      return ui.statusCard({
        name: "chat-notice",
        kind: "attention",
        title: chat.failure,
        onClose: () => chat.dismissFailure(),
      });
    }
    // Omnesis is already putting this right, so it asks nothing of the owner.
    return ui.stack(
      { key: "notice-passing", direction: "horizontal", gap: "tight", align: "center" },
      ui.icon({ icon: { symbol: "offline", color: SECONDARY_ICON }, size: 16 }),
      ui.text({ name: "chat-notice", tone: "secondary", text: chat.failure }),
    );
  }

  /** Which model answers. Stored answers do not say who wrote them, so there it is the next one. */
  #model(next: boolean): Children {
    const { model, usable } = this.#chat;
    if (!model || !usable) return undefined;
    const line = modelLine(model);
    return ui.stack(
      {
        name: "chat-model",
        direction: "horizontal",
        gap: "tight",
        align: "center",
        justify: "center",
      },
      ui.icon({ icon: providerIcon(this.#app, model.providerId), size: 12 }),
      ui.text({ text: next ? `Next answer: ${line}` : line, style: "caption", tone: "tertiary" }),
      model.confidential === true &&
        ui.icon({
          key: "confidential",
          icon: { symbol: "shield", color: CONFIDENTIAL_GREEN },
          size: 12,
          description:
            "Your questions reach this model only encrypted, inside verified secure hardware.",
        }),
    );
  }

  /** What the conversation was started from. */
  #origin(origin: Origin): Children {
    const { watch, task } = origin;
    if (origin.kind === "watch_firing" && watch) {
      const noticed = this.#app.formats.dateTime(watch.firedAt);
      return this.#originCard(
        "Watch",
        "eye",
        watch.name,
        `${watch.condition} · Noticed ${noticed}`,
      );
    }
    if (origin.kind === "task" && task) {
      const details = [
        TASK_STATES[task.state] ?? task.state,
        task.due && `Due ${this.#day(task.due)}`,
        task.sourceCount && documents(task.sourceCount),
      ];
      return this.#originCard("Task", "checklist", task.title, details.filter(Boolean).join(" · "));
    }
    return (
      origin.kind === "daily_brief" &&
      this.#originCard(
        "Morning brief",
        "calendar",
        "Your morning brief",
        "Reply to ask about anything in it.",
      )
    );
  }

  /** A day kept as "2026-12-18", as a date is written elsewhere. */
  #day(day: string): string {
    if (!/^\d{4}-\d{2}-\d{2}$/u.test(day)) return day;
    return this.#app.formats.date(`${day}T12:00:00Z`, { dateStyle: "medium", timeZone: "UTC" });
  }

  #originCard(
    kind: string,
    symbol: "eye" | "checklist" | "calendar",
    title: string,
    detail: string,
  ): UiNode {
    return ui.card(
      { name: "chat-origin", padded: true },
      ui.stack(
        { direction: "horizontal" },
        ui.icon({ icon: { symbol, badge: true } }),
        ui.stack(
          { gap: "tight" },
          ui.text({ text: kind, style: "caption", tone: "tertiary" }),
          ui.text({ text: title, style: "heading", maxLines: 2 }),
          ui.text({ text: detail, tone: "secondary", maxLines: 3 }),
        ),
      ),
    );
  }
}
