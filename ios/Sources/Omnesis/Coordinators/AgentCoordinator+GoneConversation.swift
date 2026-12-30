// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

@available(iOS 17.0, *)
extension AgentCoordinator {
    /// Whether the conversation the person opened is no longer in the library,
    /// so that nothing can be read or asked in it.
    var conversationIsGone: Bool {
        sessionId != nil && fatalError as? GatewayClient.Error == .notFound
    }

    /// Starts a new conversation in place of one that is gone. Words not sent
    /// there yet come along, after any already waiting in the new one.
    func replaceGoneConversation() async {
        let goneKey = composerDraftKey
        let unsent = draft(for: goneKey)
        let research = draftResearch(for: goneKey)
        newConversation()
        let key = composerDraftKey
        if !unsent.isEmpty {
            let waiting = draft(for: key)
            saveDraft(waiting.isEmpty ? unsent : waiting + "\n\n" + unsent, for: key)
            saveDraft("", for: goneKey)
            if research { saveDraftResearch(true, for: key) }
            saveDraftResearch(false, for: goneKey)
        }
        composerDraft = draft(for: key)
        await refreshConversations()
    }
}
