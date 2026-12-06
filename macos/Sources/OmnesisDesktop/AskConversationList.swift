// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Omnesis
import SwiftUI

/// Saved conversations: pinned first, unread in bold, searchable, loading more as the list scrolls.
/// It keeps itself current; there is nothing to refresh by hand.
struct AskConversationList: View {
    @Environment(DesktopChat.self) private var chat
    @Environment(\.scenePhase) private var scenePhase
    let context: DesktopAPIContext?
    let open: (String) -> Void
    let startNew: () -> Void
    @State private var query = ""
    @State private var pendingDelete: ConversationSummary?

    private var engine: AgentCoordinator {
        chat.engine
    }

    var body: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.small) {
            HStack(spacing: 4) {
                Text("Conversations").font(DesktopDesignTokens.Typography.secondary.weight(.semibold))
                    .accessibilityAddTraits(.isHeader)
                Spacer(minLength: 4)
                Button("New conversation", systemImage: "square.and.pencil", action: startNew)
                    .labelStyle(.iconOnly).buttonStyle(.borderless).frame(width: 28, height: 28)
                    .foregroundStyle(DesktopTheme.secondary).accessibilityLabel("New conversation")
                    .accessibilityIdentifier("chat-history-new").help("New conversation")
            }.padding(.horizontal, 12).padding(.top, 12)
            HStack(spacing: 6) {
                Image(systemName: "magnifyingglass").font(.system(size: 11)).foregroundStyle(DesktopTheme.tertiary)
                TextField("Search conversations", text: $query).textFieldStyle(.plain)
                    .font(DesktopDesignTokens.Typography.secondary).accessibilityIdentifier("chat-history-search")
            }
            .padding(.horizontal, 8).padding(.vertical, 6)
            .background(DesktopTheme.elevated, in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.medium))
            .overlay(RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.medium).strokeBorder(DesktopTheme.border))
            .padding(.horizontal, 10)
            if engine.conversations.isEmpty, !engine.conversationsLoading {
                Text(engine.conversationQuery == nil ? "Your conversations appear here." : "No conversations match.")
                    .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.tertiary)
                    .padding(.horizontal, 12).padding(.top, 4)
            }
            if engine.conversationActionError != nil {
                Text("That change couldn't be saved. Try again.").font(DesktopDesignTokens.Typography.metadata)
                    .foregroundStyle(DesktopTheme.danger).padding(.horizontal, 12)
            }
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 2) {
                    ForEach(engine.conversations) { conversation in
                        row(conversation)
                    }
                    if engine.conversationsNextCursor != nil {
                        ProgressView().controlSize(.small).frame(maxWidth: .infinity).padding(8)
                            .onAppear { Task { await engine.loadMoreConversations() } }
                    }
                }.padding(.horizontal, 6)
            }
        }
        .background(DesktopTheme.panel)
        .task(id: query) {
            // Wait for typing to settle before asking the library.
            if !query.isEmpty { try? await Task.sleep(for: .milliseconds(250)) }
            guard !Task.isCancelled else { return }
            await engine.searchConversations(query)
        }
        .task(id: [chat.historyRevision, chat.attachRevision]) {
            // Every answer can rename or reorder conversations; a slow refresh also catches other devices.
            while !Task.isCancelled {
                await engine.refreshConversations()
                try? await Task.sleep(for: .seconds(30))
            }
        }
        // Another library's search never carries over to this one's conversations.
        .onChange(of: chat.attachRevision) { query = "" }
        .onChange(of: scenePhase) { if scenePhase == .active { Task { await engine.refreshConversations() } } }
        .confirmationDialog(
            "Delete this chat?", isPresented: Binding(get: { pendingDelete != nil }, set: { if !$0 { pendingDelete = nil } }),
            presenting: pendingDelete
        ) { conversation in
            Button("Delete", role: .destructive) { delete(conversation) }
        } message: { _ in
            Text("This chat will be permanently deleted.")
        }
    }

    private func row(_ conversation: ConversationSummary) -> some View {
        let selected = conversation.sessionId == chat.conversationId
        return Button { open(conversation.sessionId) } label: {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                if conversation.unread {
                    Circle().fill(DesktopTheme.accent).frame(width: 6, height: 6).accessibilityLabel("Unread")
                }
                Text(conversation.title.isEmpty ? "New conversation" : conversation.title)
                    .font(conversation.unread ? DesktopDesignTokens.Typography.navigation.weight(.semibold) : DesktopDesignTokens.Typography
                        .navigation)
                    .foregroundStyle(selected || conversation.unread ? DesktopTheme.ink : DesktopTheme.secondary)
                    .lineLimit(1)
                Spacer(minLength: 4)
                if conversation.pinned {
                    Image(systemName: "pin.fill").font(.system(size: 9)).foregroundStyle(DesktopTheme.tertiary)
                        .accessibilityLabel("Pinned")
                }
                Text(Self.relative(conversation.updatedAt)).font(DesktopDesignTokens.Typography.caption)
                    .foregroundStyle(DesktopTheme.tertiary).monospacedDigit()
            }
            .padding(.horizontal, 8).padding(.vertical, 7)
            .background(selected ? DesktopTheme.selected : .clear, in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.medium))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("chat-conversation-" + conversation.sessionId)
        .accessibilityAddTraits(selected ? .isSelected : [])
        .contextMenu {
            Button(conversation.pinned ? "Unpin" : "Pin", systemImage: conversation.pinned ? "pin.slash" : "pin") {
                Task { await engine.togglePin(id: conversation.sessionId, pinned: !conversation.pinned) }
            }
            if conversation.isDeletable {
                Button("Delete…", systemImage: "trash", role: .destructive) { pendingDelete = conversation }
            }
        }
    }

    private func delete(_ conversation: ConversationSummary) {
        let open = conversation.sessionId == chat.conversationId || conversation.sessionId == chat.sessionId
        Task {
            await engine.deleteConversation(id: conversation.sessionId)
            if open, engine.conversationActionError == nil { startNew() }
        }
    }

    private static let parser: ISO8601DateFormatter = {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter
    }()

    private static let plainParser = ISO8601DateFormatter()

    /// "Today 14:05", "Yesterday", "Mon", "3 Mar".
    static func relative(_ iso: String, now: Date = Date()) -> String {
        guard let date = parser.date(from: iso) ?? plainParser.date(from: iso) else { return "" }
        let calendar = Calendar.current
        if calendar.isDate(date, inSameDayAs: now) { return date.formatted(date: .omitted, time: .shortened) }
        if calendar.isDateInYesterday(date) { return "Yesterday" }
        if let days = calendar.dateComponents([.day], from: date, to: now).day, days < 7 {
            return date.formatted(.dateTime.weekday(.abbreviated))
        }
        return date.formatted(.dateTime.day().month(.abbreviated))
    }
}
