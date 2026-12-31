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

    /// Says why a message was not accepted. The composer's sender decides what an
    /// unknown conversation means, so that refusal is its to answer.
    func reportRefusedSend(_ error: Error) {
        if error as? GatewayClient.Error == .notFound {
            submissionError = error
        } else {
            lastTurnError = "Send failed: \(error)"
        }
    }

    /// Sends the composer's words, opening the conversation again first when the
    /// gateway does not know it. The gateway lets go of a conversation nobody
    /// used for a while and has not seen the words; one it cannot open again was
    /// deleted, and the words stay in its draft for the new one.
    @discardableResult
    func submitDraftReopening(text: String, deepResearch: Bool = false) async -> Bool {
        if await submitDraft(text: text, deepResearch: deepResearch) { return true }
        guard let id = sessionId, submissionError as? GatewayClient.Error == .notFound else { return false }
        await resumeConversation(id: id, forceRefresh: true)
        guard sessionId == id, canComposeMessage else { return false }
        await refreshConversationControls()
        guard sessionId == id else { return false }
        return await submitDraft(text: text, deepResearch: deepResearch)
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
