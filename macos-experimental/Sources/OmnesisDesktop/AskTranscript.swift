// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import Observation
import Omnesis
import OSLog
import SwiftUI

/// Where the Ask page sends the reader: a cited document's page, or the sources column.
@MainActor @Observable
final class AskNavigation {
    var document: AgentDocRef?
    /// The sources the person opened in a window too narrow for them to dock by themselves.
    var showsSources = false
    /// Whether the sources stand beside the conversation already, so nothing needs to open them.
    var sourcesDocked = false
}

/// One question or one answer.
struct AskTurnView: View, Equatable {
    let turn: AgentTurn

    var body: some View {
        switch turn {
        case .user(_, let text): AskQuestionBubble(text: text)
        case .assistant(let answer): AskAnswerView(answer: answer)
        }
    }
}

private func copyToPasteboard(_ text: String) {
    NSPasteboard.general.clearContents()
    NSPasteboard.general.setString(text, forType: .string)
}

/// The person's question, on the trailing side, with Copy and Edit and resend.
struct AskQuestionBubble: View {
    @Environment(DesktopChat.self) private var chat
    @Environment(\.desktopContrast) private var contrast
    let text: String

    var body: some View {
        HStack {
            Spacer(minLength: 64)
            Text(text).font(DesktopDesignTokens.Typography.body).lineSpacing(4).textSelection(.enabled)
                .padding(.horizontal, 14).padding(.vertical, 10)
                .background(DesktopTheme.accent.opacity(0.10), in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large))
                .overlay(RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large).strokeBorder(
                    contrast == .increased ? DesktopTheme.strongBorder : .clear
                ))
                .contextMenu {
                    Button("Copy", systemImage: "doc.on.doc") { copyToPasteboard(text) }
                    Button("Edit and resend", systemImage: "pencil") { chat.beginEditing(text) }
                        .disabled(chat.sendingFirst)
                }
        }
    }
}

/// Every step of one answer, in order: reasoning, tools at work, prose, and how it ended.
struct AskAnswerView: View {
    @Environment(AgentCoordinator.self) private var engine
    let answer: AgentAssistantTurn

    private var parts: [AgentPart] {
        conversationPresentedParts(
            answer.parts,
            controls: engine.presentedConversationControls,
            activityDismissed: engine.dismissedConversationActivity.messageIds.contains(answer.id),
            dismissedToolCallIds: engine.dismissedConversationActivity.toolCallIds
        )
    }

    /// A part's identity that survives earlier activity leaving the answer: a tool call or researcher by
    /// its own id, and prose or reasoning by its place among the parts that never leave.
    static func ids(of parts: [AgentPart]) -> [String] {
        ids(keys: parts.map { part in
            switch part {
            case .tool(let call): "tool:\(call.toolCallId)"
            case .subagent(let card): "researcher:\(card.subagentId)"
            case .text, .thinking, .unknown: nil
            }
        })
    }

    /// Ids from each part's own key, or its place among the keyless parts when it has none.
    static func ids(keys: [String?]) -> [String] {
        var settled = 0
        var seen: Set<String> = []
        return keys.enumerated().map { index, key in
            var id = key ?? ""
            if key == nil {
                settled += 1
                id = "part:\(settled)"
            }
            // A repeated id from a malformed transcript still draws every part.
            return seen.insert(id).inserted ? id : "\(id)#\(index)"
        }
    }

    var body: some View {
        let parts = parts
        let pills = computeCitationPillRuns(parts: parts)
        let lastText = agentLastAnswerTextIndex(in: parts)
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.medium) {
            ForEach(Array(zip(Self.ids(of: parts), parts).enumerated()), id: \.element.0) { index, element in
                let part = element.1
                AskPartView(
                    part: part, pill: pills[index], thinkingActive: !answer.isComplete && index == parts.count - 1,
                    answerComplete: answer.isComplete
                )
                .environment(\.askAnswerTextFollows, index < (lastText ?? -1))
            }
            if let failure = answer.failure { AskAnswerFailure(failure: failure) }
            if answer.stopReason == "canceled" || answer.stopReason == "cancelled" || answer.stopped != nil {
                Label("Response stopped. This answer is incomplete.", systemImage: "stop.circle")
                    .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.tertiary)
            } else if answer.stopReason == "max_tokens", answer.failure == nil {
                Label("This answer reached its length limit and may be incomplete.", systemImage: "text.badge.xmark")
                    .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.tertiary)
            }
            if answer.isComplete { AskAnswerFooter(answer: answer) }
        }.frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityElement(children: .contain)
            .accessibilityLabel("Answer from Omnesis")
            .contextMenu {
                Button("Copy", systemImage: "doc.on.doc") { copyToPasteboard(AskAnswerFooter.text(of: answer)) }
            }
    }
}

/// One part of an answer.
private struct AskPartView: View {
    let part: AgentPart
    let pill: AgentCitationPillRun?
    let thinkingActive: Bool
    let answerComplete: Bool
    @Environment(\.askActivityFrozen) private var frozen

    var body: some View {
        switch part {
        case .text(let text):
            DesktopAnswerText(text: text, streaming: !answerComplete)
        case .thinking(let text):
            AskThinking(text: text, active: thinkingActive)
        case .tool(let call):
            tool(call)
        case .subagent(let card):
            if !answerComplete { AskResearcherRow(card: card) }
        case .unknown:
            EmptyView()
        }
    }

    @ViewBuilder private func tool(_ call: AgentToolCall) -> some View {
        if call.tool == "annotate" {
            if call.result == nil, let pill, pill.lead { AskCitingPill(count: pill.count) }
        } else if call.tool == "annotate_many" {
            if call.result == nil { AskCitingPill(count: agentAnnotateManyPillCount(call)) }
        } else if AgentToolCards.hiddenInline(call.tool) {
            EmptyView()
        } else if agentAutomationCardHandles(call.tool) {
            AskWatchCard(call: call)
        } else if agentEphemeralTools.contains(call.tool) {
            // Activity leaves once shown; a finished answer reads clean.
            if frozen || (!call.tailDismissed && !answerComplete) {
                if agentBatchTools.contains(call.tool) { AskBatchActivity(call: call) } else { AskActivityCard(call: call) }
            }
        } else if case .error = call.result {
            AskStepProblem(tool: call.tool)
        } else {
            AskToolStep(call: call)
        }
    }
}

/// The agent reasoning before it answers. Shown only while it is the latest thing happening.
private struct AskThinking: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let text: String
    let active: Bool
    @State private var visible: Bool

    init(text: String, active: Bool) {
        self.text = text
        self.active = active
        _visible = State(initialValue: active)
    }

    var body: some View {
        Group {
            if visible {
                VStack(alignment: .leading, spacing: 4) {
                    Label("Thinking", systemImage: "sparkles").font(DesktopDesignTokens.Typography.metadata.weight(.semibold))
                        .foregroundStyle(DesktopTheme.secondary).symbolEffect(.pulse, isActive: active && !reduceMotion)
                    if let line = text.split(separator: "\n").last(where: { !$0.trimmingCharacters(in: .whitespaces).isEmpty }) {
                        Text(String(line)).font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.tertiary)
                            .lineLimit(2).truncationMode(.head)
                    }
                }.transition(.opacity)
            }
        }
        .task(id: active) {
            guard !active, visible else { return }
            try? await Task.sleep(nanoseconds: agentEphemeralHoldNs)
            guard !Task.isCancelled else { return }
            withAnimation(reduceMotion ? nil : .easeOut(duration: agentEphemeralFadeSeconds)) { visible = false }
        }
    }
}

/// Only Ask uses Swing. Short operations elsewhere keep the standard desktop indicator.
struct AskActivityIndicator: View {
    var label: String?
    var size: CGFloat = 18

    var body: some View {
        HStack(spacing: DesktopDesignTokens.Space.small) {
            AgentSwing(size: size, color: DesktopTheme.brandLogo)
            if let label { Text(label) }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(label ?? "Working")
    }
}

/// Reserve the row while waiting for a pause. Start Swing only when it becomes visible.
struct AskWorkingIndicator: View {
    let version: Int
    @State private var revealedVersion: Int?

    var body: some View {
        Color.clear.frame(width: 24, height: 24)
            .overlay {
                if revealedVersion == version {
                    AskActivityIndicator(size: 24)
                        .accessibilityLabel("Omnesis is working")
                        .accessibilityIdentifier("chat-working")
                }
            }
            .task(id: version) {
                do { try await Task.sleep(for: .milliseconds(350)) } catch { return }
                revealedVersion = version
            }
    }
}

/// "Citing 3 documents" while the agent records what supports its answer.
private struct AskCitingPill: View {
    let count: Int
    var body: some View {
        let label = "Citing \(max(1, count)) document\(count == 1 ? "" : "s")"
        HStack(spacing: 6) {
            AskActivityIndicator()
            Text(label).font(DesktopDesignTokens.Typography.caption).foregroundStyle(DesktopTheme.secondary)
        }
        .padding(.horizontal, 8).padding(.vertical, 3)
        .background(DesktopTheme.accent.opacity(0.08), in: Capsule())
        .accessibilityElement().accessibilityLabel(label)
    }
}

/// A step that leaves a lasting result, shown as a compact line.
private struct AskToolStep: View {
    let call: AgentToolCall
    var body: some View {
        HStack(spacing: 8) {
            Image(systemName: AgentToolCards.symbol(for: call.tool)).font(.system(size: 11, weight: .medium))
                .foregroundStyle(DesktopTheme.accent)
            Text(AgentToolCards.label(for: call.tool)).font(DesktopDesignTokens.Typography.metadata.weight(.medium))
            if !call.argsSummary.isEmpty {
                Text(call.argsSummary).font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.tertiary)
                    .lineLimit(1)
            }
            if call.result == nil { AskActivityIndicator() }
        }
        .padding(.horizontal, 10).padding(.vertical, 6)
        .background(DesktopTheme.panel, in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.medium))
    }
}

/// A step that failed. The answer carries on; the person needs to know only that this part is missing.
private struct AskStepProblem: View {
    let tool: String
    var body: some View {
        Label("\(AgentToolCards.label(for: tool)) couldn't finish. Omnesis carried on without it.", systemImage: "exclamationmark.triangle")
            .font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.warning)
    }
}

/// A watch the agent set up or changed. Watches keep running after the conversation, so this stays.
private struct AskWatchCard: View {
    let call: AgentToolCall

    var body: some View {
        switch call.result {
        case nil:
            Label("Setting up a watch…", systemImage: "bolt").font(DesktopDesignTokens.Typography.secondary)
                .foregroundStyle(DesktopTheme.tertiary)
        case .error?:
            AskStepProblem(tool: call.tool)
        case .watchUpserted(_, let name, let action, _, let summary)?, .triggerUpserted(_, let name, let action, _, let summary)?:
            card(verb: action == "created" ? "Created watch" : "Updated watch", name: name, summary: summary)
        case .triggerToggled(_, let name, let enabled)?:
            card(verb: enabled ? "Turned on watch" : "Turned off watch", name: name, summary: nil)
        default:
            EmptyView()
        }
    }

    private func card(verb: String, name: String, summary: String?) -> some View {
        HStack(alignment: .top, spacing: 10) {
            Image(systemName: "bolt.fill").font(.system(size: 12, weight: .semibold)).foregroundStyle(DesktopTheme.accent)
                .frame(width: 24, height: 24).background(DesktopTheme.accent.opacity(0.12), in: Circle())
            VStack(alignment: .leading, spacing: 2) {
                (Text(verb + " ").foregroundStyle(DesktopTheme.secondary) + Text(name).fontWeight(.semibold))
                    .font(DesktopDesignTokens.Typography.secondary)
                if let summary, !summary.isEmpty {
                    Text(summary).font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary).lineLimit(2)
                }
            }
            Spacer(minLength: 0)
        }
        .padding(DesktopDesignTokens.Space.medium)
        .background(DesktopTheme.accent.opacity(0.06), in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large))
        .accessibilityElement(children: .combine)
    }
}

/// One researcher working on part of a Deep Research question.
private struct AskResearcherRow: View {
    let card: AgentSubagentCard

    var body: some View {
        HStack(spacing: 8) {
            Image(systemName: "binoculars").font(.system(size: 11, weight: .medium)).foregroundStyle(DesktopTheme.accent)
            Text(card.title.isEmpty ? card.task : card.title).font(DesktopDesignTokens.Typography.metadata.weight(.medium))
                .lineLimit(1)
            Text(AskResearch.status(card.status, documents: card.docs.count)).font(DesktopDesignTokens.Typography.metadata)
                .foregroundStyle(DesktopTheme.tertiary)
            AskSourceStack(sources: card.docs.map(\.sourceId))
        }
    }
}

/// Up to five overlapping source icons.
struct AskSourceStack: View {
    let sources: [String]
    var body: some View {
        let unique = sources.reduce(into: [String]()) { if !$0.contains($1) { $0.append($1) } }
        HStack(spacing: -4) {
            ForEach(unique.prefix(5), id: \.self) { source in
                AskSourceIcon(sourceId: source, size: 14)
                    .background(Circle().fill(DesktopTheme.canvas).padding(-1))
            }
        }.accessibilityHidden(true)
    }
}

/// How an answer failed, in one plain sentence, with a way forward when the model is the cause. The
/// library's own wording and the provider's detail go to the log, not the reader.
struct AskAnswerFailure: View {
    @Environment(DesktopStore.self) private var store
    let failure: AgentTurnFailure
    private static let log = Logger(subsystem: "dev.omnesis.desktop", category: "ask")
    private static let modelCodes: Set<String> = [
        "remote_inference_disabled", "model_not_allowed", "model_unavailable", "no_model", "model_not_configured",
        "agent_unconfigured",
    ]

    static func sentence(for code: String?) -> String {
        switch code ?? "" {
        case let code where modelCodes.contains(code): "Your AI model can't answer this conversation."
        case "context_window_exceeded": "This conversation is too long for your AI model. Start a new conversation to continue."
        case "session_busy": "This conversation is still working on another question. Try again in a moment."
        case "output_truncated": "The answer was cut off before it finished. Try asking again."
        case "http_api_error", "provider_error", "agent_unavailable":
            "Your AI model's service didn't answer. Try again, or choose another model."
        default: "Omnesis couldn't finish this answer. Try asking again."
        }
    }

    var body: some View {
        let needsModel = Self.modelCodes.contains(failure.code ?? "")
        HStack(alignment: .center, spacing: DesktopDesignTokens.Space.medium) {
            Image(systemName: "exclamationmark.circle.fill").foregroundStyle(DesktopTheme.danger)
            Text(Self.sentence(for: failure.code))
                .font(DesktopDesignTokens.Typography.secondary).fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
            if needsModel {
                Button("Choose a model") { store.openSettings("ai") }.buttonStyle(DesktopButtonStyle())
            }
        }
        .padding(DesktopDesignTokens.Space.medium)
        .background(DesktopTheme.dangerSurface, in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large))
        .accessibilityElement(children: .combine)
        .onAppear {
            Self.log.error("Answer failed: \(failure.detailLine ?? "no code", privacy: .public): \(failure.message, privacy: .private)")
        }
    }
}

/// Under a finished answer: how many citations it made, which opens them on the timeline beside the
/// conversation, and Copy.
private struct AskAnswerFooter: View {
    @Environment(AgentCoordinator.self) private var engine
    @Environment(AskNavigation.self) private var navigation
    let answer: AgentAssistantTurn
    @State private var copied = false

    static func text(of answer: AgentAssistantTurn) -> String {
        answer.parts.compactMap { part -> String? in
            if case .text(let text) = part { return text }
            return nil
        }.joined()
    }

    private var cited: [AgentDocRef] {
        var refs: [AgentDocRef] = []
        func add(_ ref: AgentDocRef) {
            if !refs.contains(where: { $0.documentId == ref.documentId }) { refs.append(ref) }
        }
        func collect(_ result: AgentToolResult?) {
            switch result {
            case .annotateRecorded(_, let ref, _, _, _, _)?: add(ref)
            case .annotateBatch(let items)?: items.forEach(collect)
            default: break
            }
        }
        for part in answer.parts {
            if case .tool(let call) = part { collect(call.result) }
        }
        for citation in engine.citations where citation.entries.contains(where: { $0.messageId == answer.id }) {
            add(citation.ref)
        }
        return refs
    }

    var body: some View {
        let count = max(answer.citationCount, cited.count)
        HStack(spacing: DesktopDesignTokens.Space.small) {
            Spacer(minLength: 0)
            if count > 0 {
                let label = "\(count) citation\(count == 1 ? "" : "s")"
                Button { if !navigation.sourcesDocked { navigation.showsSources = true } } label: {
                    HStack(spacing: 4) {
                        Image(systemName: "quote.opening").font(.system(size: 9, weight: .semibold))
                        Text(label).font(.system(size: 11))
                    }
                    .padding(.horizontal, 8).padding(.vertical, 2)
                    .overlay(Capsule().strokeBorder(DesktopTheme.border))
                    .contentShape(Capsule())
                }
                .buttonStyle(.plain).foregroundStyle(DesktopTheme.accent)
                .help("Show the cited documents").accessibilityLabel(label)
                .accessibilityIdentifier("chat-citations")
            }
            Button {
                copyToPasteboard(Self.text(of: answer))
                copied = true
            } label: {
                Image(systemName: copied ? "checkmark" : "doc.on.doc").font(.system(size: 12))
            }
            .buttonStyle(.borderless).foregroundStyle(DesktopTheme.tertiary)
            .accessibilityLabel(copied ? "Copied" : "Copy answer").help("Copy answer")
            .task(id: copied) {
                guard copied else { return }
                try? await Task.sleep(for: .seconds(1.5))
                copied = false
            }
        }
    }
}
