// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Omnesis
import SwiftUI

/// The question field and everything that changes what the next message does: Deep Research, an edit,
/// an answer to the agent's question, and follow-ups waiting while an answer is written.
struct AskComposer: View {
    @Environment(DesktopChat.self) private var chat
    @Environment(\.desktopContrast) private var contrast
    let context: DesktopAPIContext?
    var focus: FocusState<Bool>.Binding
    var placeholder = "Ask Omnesis…"

    private var landing: Bool { !chat.hasTranscript && !chat.opening && !chat.needsModel }
    private var fieldBorder: Color {
        if contrast == .increased { return focus.wrappedValue ? DesktopTheme.focusRing : DesktopTheme.strongBorder }
        if landing, !focus.wrappedValue { return DesktopTheme.accent.opacity(0.26) }
        return focus.wrappedValue ? DesktopTheme.focusRing : DesktopTheme.border
    }

    private var controls: ConversationControls? {
        chat.engine.presentedConversationControls
    }

    private var slashMenu: SlashMenuState {
        matchSlashCommands(chat.input)
    }

    private var question: String {
        chat.input.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private var canSend: Bool {
        !question.isEmpty && !chat.needsModel && !chat.checkingModel && !chat.opening && !chat.sendingFirst &&
            chat.terminalFailure == nil &&
            chat.modelCheckFailure == nil && (!chat.busy || chat.acceptsFollowUp)
    }

    var body: some View {
        @Bindable var chat = chat
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.small) {
            if let clarification = controls?.pendingClarification { AskClarification(question: clarification, context: context) }
            if let controls, !controls.queuedBubbleTexts.isEmpty { AskQueuedMessages(controls: controls, context: context) }
            if chat.editingRestore != nil { editBanner }
            if !chat.sendingFirst, slashMenu.isOpen, !slashMenu.matches.isEmpty { commandMenu(slashMenu.matches) }
            VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.small) {
                if chat.deepResearchArmed, !chat.sendingFirst { deepResearchPill }
                HStack(alignment: .bottom, spacing: DesktopDesignTokens.Space.medium) {
                    TextField(placeholder, text: chat.sendingFirst ? .constant("") : $chat.input, axis: .vertical)
                        .lineLimit(1 ... 8).disabled(chat.sendingFirst)
                        .textFieldStyle(.plain).font(DesktopDesignTokens.Typography.body)
                        .onSubmit { submit() }
                        .focused(focus)
                        .accessibilityLabel("Message to Omnesis")
                        .frame(minHeight: landing ? 52 : 32, alignment: landing ? .topLeading : .leading)
                        .accessibilityIdentifier("chat-input")
                    if chat.busy {
                        if !chat.sendingFirst, chat.acceptsFollowUp, !question.isEmpty {
                            Button { chat.requestSend(in: context, interrupt: true) } label: {
                                Image(systemName: "arrow.uturn.up").font(.system(
                                    size: DesktopDesignTokens.Icon.standard,
                                    weight: .semibold
                                ))
                            }
                            .buttonStyle(DesktopButtonStyle(iconOnly: true)).accessibilityLabel("Stop this answer and send")
                            .help("Stop this answer and send your message now")
                        }
                        Button { chat.requestCancel(in: context) } label: {
                            Image(systemName: "stop.fill").font(DesktopDesignTokens.Typography.button.weight(.semibold))
                        }
                        .buttonStyle(DesktopButtonStyle(iconOnly: true)).accessibilityLabel("Stop response").disabled(chat.opening)
                        .keyboardShortcut(".", modifiers: .command)
                        .accessibilityIdentifier("chat-stop").help("Stop response (⌘.)")
                    }
                    if !chat.busy || (!chat.sendingFirst && chat.acceptsFollowUp && !question.isEmpty) {
                        Button { submit() } label: {
                            Image(systemName: "arrow.up").font(.system(size: DesktopDesignTokens.Icon.standard, weight: .semibold))
                        }
                        .buttonStyle(DesktopButtonStyle(primary: true, iconOnly: true))
                        .accessibilityLabel(chat.busy ? "Send after this answer" : "Send message")
                        .disabled(!canSend)
                        .accessibilityIdentifier("chat-send").help(chat.busy ? "Send after this answer" : "Send message")
                    }
                }
            }
            .padding(DesktopDesignTokens.Space.regular)
            .background(landing ? DesktopTheme.Landing.composer : DesktopTheme.elevated,
                        in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.composer))
            .overlay(RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.composer).strokeBorder(
                fieldBorder,
                lineWidth: (focus.wrappedValue && !landing) || contrast == .increased ? 2 : 1
            ))
            .shadow(color: .black.opacity(0.06), radius: 12, y: 4)
        }
    }

    private func submit() {
        if slashMenu.isOpen, let command = slashMenu.matches.first {
            choose(command)
            return
        }
        guard canSend else { return }
        chat.requestSend(in: context)
    }

    private func choose(_ command: SlashCommand) {
        chat.deepResearchArmed = command.deepResearch
        chat.input = ""
        focus.wrappedValue = true
    }

    private var deepResearchPill: some View {
        HStack(spacing: 6) {
            Image(systemName: "binoculars").font(.system(size: 11, weight: .semibold))
            Text("Deep Research").font(DesktopDesignTokens.Typography.metadata.weight(.semibold))
            Button { chat.deepResearchArmed = false } label: { Image(systemName: "xmark").font(.system(size: 9, weight: .bold)) }
                .buttonStyle(.borderless).accessibilityLabel("Don't use Deep Research").help("Don't use Deep Research")
        }
        .foregroundStyle(DesktopTheme.accent)
        .padding(.horizontal, 8).padding(.vertical, 3)
        .background(DesktopTheme.accent.opacity(0.12), in: Capsule())
        .accessibilityIdentifier("chat-deep-research")
    }

    private func commandMenu(_ commands: [SlashCommand]) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            ForEach(commands) { command in
                Button { choose(command) } label: {
                    HStack(spacing: DesktopDesignTokens.Space.medium) {
                        Image(systemName: command.systemImage).font(.system(size: 14, weight: .medium))
                            .foregroundStyle(DesktopTheme.accent).frame(width: 28, height: 28)
                            .background(DesktopTheme.accent.opacity(0.12), in: RoundedRectangle(cornerRadius: 7))
                        VStack(alignment: .leading, spacing: 1) {
                            Text(command.deepResearch ? "Deep Research" : command.label)
                                .font(DesktopDesignTokens.Typography.secondary.weight(.semibold))
                            Text(command.deepResearch ? "Looks into your question in depth and writes a report with its sources." : command
                                .hint)
                                .font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary)
                        }
                        Spacer(minLength: 0)
                    }.padding(DesktopDesignTokens.Space.small).contentShape(Rectangle())
                }.buttonStyle(.plain)
            }
        }
        .padding(DesktopDesignTokens.Space.xSmall)
        .background(DesktopTheme.elevated, in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large))
        .overlay(RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large).strokeBorder(DesktopTheme.border))
        .accessibilityIdentifier("chat-commands")
    }

    private var editBanner: some View {
        HStack(spacing: DesktopDesignTokens.Space.small) {
            Image(systemName: "pencil").foregroundStyle(DesktopTheme.accent)
            Text("Editing as a new message. The original exchange stays in this conversation.")
                .font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary)
            Spacer(minLength: 0)
            Button("Cancel edit") { chat.cancelEditing() }.buttonStyle(.borderless).font(DesktopDesignTokens.Typography.metadata)
        }.padding(.horizontal, DesktopDesignTokens.Space.small)
    }
}

/// The agent asked something; the person answers with a choice or by typing.
private struct AskClarification: View {
    @Environment(DesktopChat.self) private var chat
    let question: ConversationClarification
    let context: DesktopAPIContext?

    var body: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.small) {
            Label(question.question, systemImage: "questionmark.bubble").font(DesktopDesignTokens.Typography.secondary.weight(.semibold))
            FlowChoices(choices: question.choices) { choice in chat.requestAnswer(choice.label, in: context) }
            Text("Or type your own answer below.").font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.tertiary)
        }
        .padding(DesktopDesignTokens.Space.medium)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(DesktopTheme.accent.opacity(0.06), in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large))
        .accessibilityIdentifier("chat-clarification")
    }

    private struct FlowChoices: View {
        let choices: [ConversationClarification.Choice]
        let choose: (ConversationClarification.Choice) -> Void
        var body: some View {
            ViewThatFits(in: .horizontal) {
                HStack(spacing: DesktopDesignTokens.Space.small) { buttons }
                VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.small) { buttons }
            }
        }

        private var buttons: some View {
            ForEach(choices.indices, id: \.self) { index in
                Button(choices[index].label) { choose(choices[index]) }.buttonStyle(DesktopButtonStyle())
                    .help(choices[index].description ?? choices[index].label)
            }
        }
    }
}

/// Messages typed while an answer is being written. They go out when it finishes, or now on request.
private struct AskQueuedMessages: View {
    @Environment(DesktopChat.self) private var chat
    let controls: ConversationControls
    let context: DesktopAPIContext?

    var body: some View {
        VStack(alignment: .trailing, spacing: 6) {
            ForEach(controls.queuedBubbleTexts.indices, id: \.self) { index in
                Text(controls.queuedBubbleTexts[index]).font(DesktopDesignTokens.Typography.secondary).lineLimit(3)
                    .padding(.horizontal, 12).padding(.vertical, 8)
                    .background(DesktopTheme.panel, in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large))
                    .overlay(RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large)
                        .strokeBorder(DesktopTheme.border, style: StrokeStyle(lineWidth: 1, dash: [4, 3])))
            }
            HStack(spacing: DesktopDesignTokens.Space.small) {
                Text("Sends when this answer finishes").font(DesktopDesignTokens.Typography.metadata)
                    .foregroundStyle(DesktopTheme.tertiary)
                if controls.capabilities?.queueSendNow == true {
                    Button("Send now") { chat.requestSendQueuedNow(in: context) }.buttonStyle(DesktopButtonStyle())
                        .disabled(chat.engine.submitting).accessibilityIdentifier("chat-send-now")
                }
            }
        }.frame(maxWidth: .infinity, alignment: .trailing)
    }
}
