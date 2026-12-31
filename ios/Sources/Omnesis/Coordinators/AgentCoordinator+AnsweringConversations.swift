// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import Foundation

/// Which conversations of the list are having their answer written. The open one says itself
/// whether it is. An answer goes on after its conversation is left, so its end has to be asked for.
@available(iOS 17.0, *)
extension AgentCoordinator {
    static let answeringPollInterval: Duration = .seconds(3)

    func isAnswering(_ id: String) -> Bool {
        guard id == sessionId else { return answeringConversations.contains(id) }
        // While a transcript loads, nothing is known about its answer yet.
        return busy || transcriptLoading && answeringConversations.contains(id)
    }

    /// Whether a conversation other than the open one is being answered.
    var hasAnswersElsewhere: Bool {
        answeringConversations.contains { $0 != sessionId }
    }

    /// The open conversation and whether it is being answered are set one after the other, in either order.
    func noteAnswering() {
        guard busy, let sessionId, !answeringConversations.contains(sessionId) else { return }
        answeringConversations.insert(sessionId)
    }

    /// Asks after the answers left behind until none is under way. Runs while the list is on screen.
    func followAnswersElsewhere() async {
        while hasAnswersElsewhere {
            await checkAnswersElsewhere()
            do { try await Task.sleep(for: Self.answeringPollInterval) } catch { return }
        }
    }

    func checkAnswersElsewhere() async {
        guard let client else { return }
        var ended = false
        for id in answeringConversations where id != sessionId {
            let answering: Bool
            do {
                answering = try await client.conversationControls(sessionId: id).busy
            } catch {
                // A conversation the gateway let go of has no answer under way.
                answering = error as? GatewayClient.Error != .notFound
            }
            guard self.client === client else { return }
            guard !answering, id != sessionId else { continue }
            answeringConversations.remove(id)
            ended = true
        }
        if ended { await refreshConversations() }
    }
}
#endif
