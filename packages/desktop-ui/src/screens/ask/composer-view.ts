// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { ui, type Children, type UiNode } from "../../runtime/element.js";
import type { App } from "../../app/app.js";
import type { Chat } from "./chat.js";

const PLACEHOLDERS: Readonly<Record<string, string>> = {
  task: "Ask about this task…",
  daily_brief: "Reply about today’s brief…",
};

/** Whether what is typed so far names the Deep Research command. */
const offersResearch = (draft: string): boolean => {
  if (!/^\/\S*$/.test(draft)) return false;
  const typed = draft.slice(1).toLowerCase();
  return ["deep-research", "deepresearch"].some((command) => command.includes(typed));
};

/** Where a question is written, below what the conversation waits for. */
export function composerView(app: App, chat: Chat): Children {
  const { draft, controls, queued } = chat;
  const clarification = controls?.pendingClarification;
  const commands = offersResearch(draft);
  const arm = (): void => {
    chat.setResearch(true);
    chat.write("");
  };
  const send = (text: string): void => {
    chat.write(text);
    if (offersResearch(text)) arm();
    else app.run(chat.send());
  };
  return [
    clarification &&
      ui.card(
        { name: "chat-clarification", tone: "accent", padded: true },
        ui.stack(
          { gap: "tight" },
          ui.text({ text: clarification.question, style: "heading" }),
          ui.stack(
            { direction: "horizontal", gap: "tight", wrap: true },
            clarification.choices.map(({ label, description }, index) =>
              ui.button({
                name: `chat-clarification-choice-${index}`,
                title: label,
                tooltip: description ?? undefined,
                disabled: chat.submitting,
                onActivate: () => app.run(chat.send(label)),
              }),
            ),
          ),
          ui.text({
            text: "Or type your own answer below.",
            style: "caption",
            tone: "tertiary",
          }),
        ),
      ),
    queued.length > 0 &&
      ui.stack(
        { key: "queued", gap: "tight", align: "end" },
        queued.map(({ id, text }) => ui.userMessage({ key: id, text, pending: true })),
        ui.stack(
          { direction: "horizontal", gap: "tight", align: "center", justify: "end" },
          ui.text({
            text: "Sends when this answer finishes",
            style: "caption",
            tone: "tertiary",
          }),
          controls?.capabilities?.queueSendNow === true &&
            ui.button({
              name: "chat-send-now",
              title: "Send Now",
              style: "flat",
              disabled: chat.submitting,
              onActivate: () => app.run(chat.sendQueuedNow()),
            }),
        ),
      ),
    chat.editing &&
      ui.stack(
        { key: "editing", direction: "horizontal", gap: "tight", align: "center" },
        ui.icon({ icon: { symbol: "edit" }, size: 16 }),
        ui.text({
          text: "Editing as a new message. The original exchange stays in this conversation.",
          style: "caption",
          tone: "secondary",
        }),
        ui.button({
          name: "chat-cancel-edit",
          title: "Cancel Edit",
          style: "flat",
          onActivate: () => chat.cancelEdit(),
        }),
      ),
    commands &&
      ui.group(
        { name: "chat-commands" },
        ui.row({
          name: "chat-command-deep-research",
          title: "Deep Research",
          subtitle: "Looks into your question in depth and writes a report with its sources.",
          icon: { symbol: "search" },
          onActivate: arm,
        }),
      ),
    composer(app, chat, send),
  ];
}

const composer = (app: App, chat: Chat, send: (text: string) => void): UiNode =>
  ui.composer({
    name: "chat-input",
    value: chat.draft,
    placeholder: PLACEHOLDERS[chat.origin?.kind ?? ""] ?? "Ask Omnesis…",
    sending: chat.busy && !chat.stopping,
    followUps: chat.busy && chat.canSend,
    disabled: chat.terminal !== undefined,
    focus: chat.typing,
    onChange: (text) => chat.write(text),
    onSubmit: send,
    onStop: () => app.run(chat.stop()),
    options: [
      chat.research &&
        ui.chips({
          name: "chat-deep-research",
          label: "How to answer",
          items: [
            {
              id: "research",
              title: "Deep Research",
              icon: { symbol: "search" },
              selected: true,
              removable: true,
            },
          ],
          onRemove: () => chat.setResearch(false),
        }),
      chat.busy &&
        chat.takesFollowUps &&
        chat.draft.trim() !== "" &&
        ui.button({
          name: "chat-interrupt",
          title: "Stop This Answer and Send",
          symbol: "send",
          style: "flat",
          iconOnly: true,
          tooltip: "Stop this answer and send your message now",
          onActivate: () => app.run(chat.send(undefined, true)),
        }),
    ],
  });
