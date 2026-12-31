// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Observation

/// Conversations with an answer under way, as far as this Mac knows. The conversation on Ask reports its own;
/// an answer goes on after its conversation is left, so its end has to be asked for.
@MainActor @Observable
final class DesktopAnswering {
    static let interval: Duration = .seconds(3)
    private(set) var conversations: Set<String> = []

    func note(_ conversation: String?, busy: Bool) {
        guard let conversation, conversations.contains(conversation) != busy else { return }
        if busy { conversations.insert(conversation) } else { conversations.remove(conversation) }
    }

    func reset() {
        if !conversations.isEmpty { conversations = [] }
    }

    /// Asks about each conversation other than `open`. True when at least one answer ended. `isAnswering` throws
    /// when the library could not say, which changes nothing.
    func check(except open: String?, isAnswering: @MainActor (String) async throws -> Bool) async -> Bool {
        var ended = false
        for conversation in conversations.subtracting([open].compactMap(\.self)) {
            guard let answering = try? await isAnswering(conversation), !answering, !Task.isCancelled,
                  conversations.contains(conversation) else { continue }
            note(conversation, busy: false)
            ended = true
        }
        return ended
    }
}

extension DesktopChat {
    /// Keeps the sidebar's marks true for the answers this chat no longer follows.
    func checkAnswering(in context: DesktopAPIContext) async {
        guard !answering.conversations.isEmpty, context.isCurrent else { return }
        let ended = await answering.check(except: followed) { id in
            do {
                return try await context.perform { try await $0.agent.conversationControls(sessionId: id).busy }
            } catch where Self.isGone(error) {
                // The library no longer has the conversation, so nothing answers in it.
                return false
            }
        }
        if ended, context.isCurrent { await engine.refreshConversations() }
    }
}
