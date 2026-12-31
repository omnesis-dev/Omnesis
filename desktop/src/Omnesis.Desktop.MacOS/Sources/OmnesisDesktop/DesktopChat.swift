// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
import Observation
import Omnesis
import OSLog

/// The Ask page's connection to the library: it owns the event stream, session creation and every request the
/// person starts, and feeds the shared conversation engine, which turns them into the transcript on screen.
@MainActor @Observable
final class DesktopChat {
    /// The transcript, citations, plan, research and conversation list, reduced the same way as on the phones.
    let engine = AgentCoordinator()
    var sessionId: String?
    private(set) var conversationId: String?
    private(set) var opening = false
    private(set) var terminalFailure: String?
    private var openGeneration = UUID()
    private var snapshotCursor: Int?
    private(set) var announcement = ""
    private(set) var announcementRevision = 0
    private var lastAnnouncedTerminal: String?
    var input = ""
    /// Arms Deep Research for the next question only.
    var deepResearchArmed = false
    /// The words the composer held before the person chose Edit and resend; nil when not editing.
    private(set) var editingRestore: String?
    /// What the composer held when its words went out as a message. They leave the field as the message appears, and
    /// are kept here until the library answers: refused words return, and leaving the conversation saves them.
    private struct SentDraft {
        let id = UUID()
        let key: String
        let text: String
        let deepResearch: Bool
        let editingRestore: String?
    }

    private var sentDraft: SentDraft?

    var busy = false {
        didSet { answering.note(conversationId, busy: busy) }
    }

    let answering = DesktopAnswering()
    var failure: String?
    private(set) var historyRevision = 0
    /// Changes whenever the chat is attached to a different library connection.
    private(set) var attachRevision = 0
    private(set) var model: ModelDisplay?
    /// True exactly while a model check for the current binding is running; a check that ends in any way, including
    /// cancelled or superseded, clears it, so Send never waits on a check that will not report.
    var checkingModel: Bool {
        modelCheckID != nil
    }

    private(set) var modelCheckFailure: String?
    /// The running model check, the only one whose result is kept.
    private var modelCheckID: UUID?
    /// The Settings revision the page last asked to have checked. A check running for it already answers it.
    private var checkedRevision: Int?
    private(set) var lastAnswerStopped = false
    /// Why the latest send or conversation open ended where it did, for logs and test evidence. It changes nothing.
    @ObservationIgnored private(set) var lastSendTrace: String?
    private static let log = Logger(subsystem: "dev.omnesis.desktop", category: "chat")
    var needsModel: Bool {
        model.map { !$0.configured || !$0.available } ?? false
    }

    /// Documents the answers cite, in citation order.
    var references: [AgentDocRef] {
        engine.citations.map(\.ref)
    }

    /// The text of the newest answer, as shown.
    var latestAnswerText: String? {
        for turn in engine.turns.reversed() {
            guard case .assistant(let answer) = turn else { continue }
            return answer.parts.compactMap { part -> String? in
                if case .text(let text) = part { return text }
                return nil
            }.joined()
        }
        return nil
    }

    // A blank chat has no session to host a turn yet. Keep the draft for retry,
    // but show it as a bubble until the engine takes over the new transcript.
    private var firstSend: AgentTurn?

    var sendingFirst: Bool { firstSend != nil }

    var visibleTurns: [AgentTurn] {
        if engine.turns.isEmpty, let firstSend { return [firstSend] }
        return engine.turns
    }

    var hasTranscript: Bool {
        !visibleTurns.isEmpty
    }

    /// A follow-up typed while an answer is being written waits in the queue or answers the open question.
    var acceptsFollowUp: Bool {
        sessionId != nil && engine.conversationControlsSupported &&
            (busy || engine.presentedConversationControls?.pendingClarification != nil)
    }

    private struct Binding {
        let api: DesktopAPI
        let context: DesktopAPIContext?
        let generation: UUID
    }

    /// Authority to use one session belongs to the exact binding and draft that accepted it.
    struct AcceptedSession {
        let api: DesktopAPI
        let context: DesktopAPIContext?
        let bindingGeneration: UUID
        let draftGeneration: UUID
        let openGeneration: UUID
        let sessionId: String
    }

    private var boundAPI: DesktopAPI?
    private var boundContext: DesktopAPIContext?
    private var attached = false
    private var bindingGeneration = UUID()
    private var draftGeneration = UUID()
    private struct ActionSnapshot {
        let binding: Binding
        let draftGeneration: UUID
        let openGeneration: UUID
        let sessionId: String?
        let question: String
        var interrupt = false
    }

    private enum WorkKind { case stream, conversation, modelCheck }
    private struct Work {
        let task: Task<Void, Never>
        let kind: WorkKind
        let context: DesktopAPIContext?
        var cleanup: UUID?
    }

    private var work: [UUID: Work] = [:]
    private var streamID: UUID?
    /// The conversation whose events arrive here, so its answer is known without asking.
    var followed: String? {
        streamID == nil ? nil : conversationId
    }

    private var cursor: String?

    private var currentBinding: Binding? {
        guard attached, let api = boundAPI, boundContext?.isCurrent != false else { return nil }
        return Binding(api: api, context: boundContext, generation: bindingGeneration)
    }

    private var currentAction: ActionSnapshot? {
        guard let binding = currentBinding, accepts(binding), acceptsDraft(draftGeneration) else { return nil }
        return ActionSnapshot(
            binding: binding, draftGeneration: draftGeneration, openGeneration: openGeneration,
            sessionId: sessionId, question: input
        )
    }

    private func action(in context: DesktopAPIContext?) -> ActionSnapshot? {
        guard let snapshot = currentAction, snapshot.binding.context === context else { return nil }
        return snapshot
    }

    private func accepts(_ snapshot: ActionSnapshot) -> Bool {
        accepts(snapshot.binding) && acceptsDraft(snapshot.draftGeneration) &&
            openGeneration == snapshot.openGeneration && sessionId == snapshot.sessionId
    }

    /// Pending actions revoke conversation work before the view applies their local reset.
    private func acceptsDraft(_ generation: UUID) -> Bool {
        DesktopActionRouter.shared.pending == nil && draftGeneration == generation
    }

    /// A registered task owns cancellation and remains retained until its body finishes, even before first dispatch.
    @discardableResult private func launch(
        _ kind: WorkKind,
        binding: Binding,
        id: UUID = UUID(),
        finished: @escaping @MainActor () -> Void = {},
        operation: @escaping @MainActor () async -> Void
    )
        -> Task<Void, Never>? {
        guard accepts(binding) else { return nil }
        let task = Task { @MainActor [self] in
            defer {
                finished()
                if let owned = work.removeValue(forKey: id), let token = owned.cleanup {
                    owned.context?.releaseCleanup(token)
                }
                if streamID == id { streamID = nil }
                if modelCheckID == id { modelCheckID = nil }
            }
            guard accepts(binding) else {
                if kind == .conversation { trace("conversation work did not start: its library binding is no longer current") }
                return
            }
            await operation()
        }
        work[id] = Work(task: task, kind: kind, context: binding.context)
        if let context = binding.context {
            do {
                let token = try context.retainCleanup {
                    task.cancel()
                    await task.value
                }
                work[id]?.cleanup = token
            } catch { task.cancel() }
        }
        if kind == .stream { streamID = id }
        if kind == .modelCheck { modelCheckID = id }
        return task
    }

    @discardableResult func requestSend(in context: DesktopAPIContext?, interrupt: Bool = false) -> Task<Void, Never>? {
        guard var snapshot = action(in: context) else { return nil }
        snapshot.interrupt = interrupt
        return launch(.conversation, binding: snapshot.binding) { [self] in await send(snapshot) }
    }

    /// Sends the questions waiting in the queue at once instead of after the current answer.
    @discardableResult func requestSendQueuedNow(in context: DesktopAPIContext?) -> Task<Void, Never>? {
        guard let snapshot = action(in: context), let ids = engine.presentedConversationControls?.queued.map(\.id),
              !ids.isEmpty else { return nil }
        return launch(.conversation, binding: snapshot.binding) { [self] in
            guard accepts(snapshot) else { return }
            await engine.sendQueuedMessagesNow(submissionIds: ids)
        }
    }

    /// Answers the agent's open question with one of the choices it offered.
    @discardableResult func requestAnswer(_ choice: String, in context: DesktopAPIContext?) -> Task<Void, Never>? {
        guard var snapshot = action(in: context) else { return nil }
        snapshot = ActionSnapshot(
            binding: snapshot.binding, draftGeneration: snapshot.draftGeneration, openGeneration: snapshot.openGeneration,
            sessionId: snapshot.sessionId, question: choice
        )
        return launch(.conversation, binding: snapshot.binding) { [self] in await send(snapshot) }
    }

    /// Loads the composer with an earlier question so the person can change it and send it as a new message.
    func beginEditing(_ text: String) {
        if editingRestore == nil { editingRestore = input }
        input = text
    }

    /// Asking again waits for a running answer, and for an edited question that is not sent yet.
    var canAskAgain: Bool {
        !busy && editingRestore == nil && !needsModel
    }

    /// Sends an earlier question again. Words the person was writing return to the composer.
    @discardableResult func requestAskAgain(_ question: String, in context: DesktopAPIContext?) -> Task<Void, Never>? {
        guard canAskAgain, action(in: context) != nil else { return nil }
        beginEditing(question)
        return requestSend(in: context)
    }

    func cancelEditing() {
        guard let restore = editingRestore else { return }
        input = restore
        editingRestore = nil
    }

    /// Empties the composer because its words now show as a message. Nil when the message did not come from the
    /// composer, as with a choice offered by the agent's question.
    private func takeDraft(sending question: String) -> SentDraft? {
        guard input.trimmingCharacters(in: .whitespacesAndNewlines) == question else { return nil }
        let sent = SentDraft(
            key: engine.composerDraftKey, text: input, deepResearch: deepResearchArmed, editingRestore: editingRestore
        )
        sentDraft = sent
        input = ""
        deepResearchArmed = false
        editingRestore = nil
        return sent
    }

    /// Puts refused words back, unless the person has started writing something else.
    private func returnDraft(_ sent: SentDraft?) {
        guard let sent else { return }
        if sentDraft?.id == sent.id { sentDraft = nil }
        guard input.isEmpty, editingRestore == nil else { return }
        input = sent.text
        editingRestore = sent.editingRestore
        if sent.deepResearch { deepResearchArmed = true }
    }

    /// Forgets accepted words. After an edit, the words it had set aside return to the composer.
    private func settleDraft(_ sent: SentDraft?) {
        guard let sent else {
            deepResearchArmed = false
            editingRestore = nil
            return
        }
        if sentDraft?.id == sent.id { sentDraft = nil }
        if input.isEmpty, editingRestore == nil, let restore = sent.editingRestore { input = restore }
    }

    /// Forgets words accepted after their conversation was left, where they had been saved in case of a refusal.
    private func settleLeftDraft(_ sent: SentDraft?) {
        guard let sent else { return }
        if sentDraft?.id == sent.id { sentDraft = nil }
        let restore = sent.editingRestore ?? ""
        if engine.draft(for: sent.key) == sent.text { engine.saveDraft(restore, for: sent.key) }
        if engine.composerDraftKey == sent.key, input == sent.text { input = restore }
    }

    @discardableResult func requestCancel(in context: DesktopAPIContext?) -> Task<Void, Never>? {
        guard let snapshot = action(in: context) else { return nil }
        return launch(.conversation, binding: snapshot.binding) { [self] in await cancel(snapshot) }
    }

    private func leaveFirstSend() {
        guard sendingFirst else { return }
        firstSend = nil
        input = ""
        deepResearchArmed = false
    }

    @discardableResult func requestOpen(_ id: String, in context: DesktopAPIContext?) -> Task<Void, Never>? {
        guard !id.isEmpty, let captured = action(in: context) else { return nil }
        leaveFirstSend()
        let generation = UUID()
        openGeneration = generation
        opening = true
        let snapshot = ActionSnapshot(
            binding: captured.binding, draftGeneration: captured.draftGeneration, openGeneration: generation,
            sessionId: captured.sessionId, question: captured.question
        )
        return launch(.conversation, binding: snapshot.binding, finished: { [self] in
            if isBound(snapshot.binding), openGeneration == generation { opening = false }
        }) { [self] in
            _ = await open(snapshot, id: id)
        }
    }

    /// Makes sure the model is being checked, as when the app comes back to the front: a check already running is
    /// enough, so the page never asks the library twice at once.
    @discardableResult func requestModelCheck(in context: DesktopAPIContext?) -> Task<Void, Never>? {
        guard let binding = currentBinding, binding.context === context else { return nil }
        return ensureModelCheck(binding)
    }

    /// The running check for this binding, or a new one when none is running.
    @discardableResult private func ensureModelCheck(_ binding: Binding) -> Task<Void, Never>? {
        if let running = modelCheckID, let task = work[running]?.task { return task }
        return startModelCheck(binding)
    }

    /// Replaces any running model check with a new one for this binding.
    @discardableResult private func startModelCheck(_ binding: Binding) -> Task<Void, Never>? {
        if let running = modelCheckID { work[running]?.task.cancel() }
        modelCheckID = nil
        let id = UUID()
        return launch(.modelCheck, binding: binding, id: id) { [self] in await fetchModel(binding, check: id) }
    }

    private func isBound(_ binding: Binding) -> Bool {
        attached && boundAPI === binding.api && boundContext === binding.context &&
            bindingGeneration == binding.generation && binding.context?.isCurrent != false
    }

    private func accepts(_ binding: Binding) -> Bool {
        !Task.isCancelled && isBound(binding)
    }

    private func accepts(_ receipt: AcceptedSession) -> Bool {
        accepts(Binding(api: receipt.api, context: receipt.context, generation: receipt.bindingGeneration)) &&
            acceptsDraft(receipt.draftGeneration) && openGeneration == receipt.openGeneration && sessionId == receipt.sessionId
    }

    private func perform<T>(_ binding: Binding, _ operation: @escaping @MainActor (DesktopAPI) async throws -> T) async throws -> T {
        guard accepts(binding) else { throw CancellationError() }
        let scoped: @MainActor (DesktopAPI) async throws -> T = { [self] api in
            guard accepts(binding) else { throw CancellationError() }
            return try await operation(api)
        }
        let result: T = if let context = binding.context { try await context.perform(scoped) }
        else { try await scoped(binding.api) }
        guard accepts(binding) else { throw CancellationError() }
        return result
    }

    func attach(_ api: DesktopAPI, context: DesktopAPIContext? = nil) {
        guard context == nil || (context?.api === api && context?.isCurrent == true) else { detach()
            return
        }
        if attached, boundAPI === api, boundContext === context, streamID != nil { return }
        detach()
        bind(api, context: context)
        attached = true
        guard let binding = currentBinding else { return }
        launch(.stream, binding: binding) { [self] in await listen(binding) }
        // Until a model is known, Send waits on a check this binding owns.
        if model == nil { startModelCheck(binding) }
    }

    /// Points the conversation list at `api` without opening the event stream, so the sidebar lists conversations
    /// before the Ask page is first shown. Binding the same connection again changes nothing.
    func bind(_ api: DesktopAPI, context: DesktopAPIContext? = nil) {
        guard context == nil || (context?.api === api && context?.isCurrent == true) else { return }
        guard boundAPI !== api || boundContext !== context else { return }
        boundAPI = api
        boundContext = context
        engine.attachHosted(client: api.agent)
        answering.reset()
        attachRevision += 1
        prepareLocalDraft(question: nil)
        model = nil
        modelCheckFailure = nil
        checkedRevision = nil
        cursor = nil
        if let question = resuming {
            resuming = nil
            input = question.text
            if let conversation = question.conversation { show(conversation: conversation, in: context) }
        }
    }

    /// Words from an earlier connection to the same library, put back once this chat has a connection.
    @ObservationIgnored private var resuming: DesktopUnsent.Question?

    func resumeAfterBinding(_ question: DesktopUnsent.Question) {
        resuming = question
    }

    /// What the composer holds, or the words the library has not answered yet.
    var unsent: DesktopUnsent.Question? {
        if let resuming { return resuming }
        let words = input.isEmpty ? sentDraft?.text ?? "" : input
        guard !words.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
        return DesktopUnsent.Question(conversation: selectedConversationId, text: words)
    }

    struct SidebarRequest: Equatable {
        let id: String
        let token = UUID()
    }

    private(set) var sidebarRequest: SidebarRequest?
    @ObservationIgnored private var openingSelection: UUID?

    var selectedConversationId: String? {
        sidebarRequest?.id ?? conversationId
    }

    /// Selection can arrive before Ask is attached, or while its old page is disappearing.
    /// Revoke the previous open immediately, but let the visible page start the new one.
    func show(conversation id: String, in context: DesktopAPIContext?) {
        guard !id.isEmpty, context === boundContext, context?.isCurrent != false, id != selectedConversationId else { return }
        leaveFirstSend()
        openGeneration = UUID()
        failure = nil
        sidebarRequest = SidebarRequest(id: id)
        opening = true
    }

    func resumeSelection(_ request: SidebarRequest, in context: DesktopAPIContext) {
        guard !Task.isCancelled, context.isCurrent, boundContext === context, sidebarRequest == request else { return }
        attach(context.api, context: context)
        guard openingSelection != request.token, requestOpen(request.id, in: context) != nil else { return }
        openingSelection = request.token
    }

    /// The question this draft sends once a model can answer it. It stops waiting when the person changes the words
    /// or starts another conversation.
    private(set) var heldQuestion: String?

    /// True while a question is still in the composer, waiting for Omnesis to be able to send it.
    var waitingToSend: Bool {
        heldQuestion != nil && heldQuestion == input
    }

    /// Only the AI model stands in the way of the question in the composer.
    var canHold: Bool {
        !question.isEmpty && !waitingToSend && !opening && !sendingFirst && !busy && terminalFailure == nil &&
            (needsModel || checkingModel || modelCheckFailure != nil)
    }

    /// The composer's words, without the spaces around them.
    var question: String {
        input.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// Sends the draft as soon as the model check allows it, as if the person had pressed Send then. Starting
    /// another conversation, or editing the words first, leaves the draft unsent.
    @discardableResult func sendPreparedDraft(in context: DesktopAPIContext?) -> Task<Void, Never>? {
        guard let snapshot = action(in: context),
              !snapshot.question.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
        let draft = snapshot.draftGeneration
        heldQuestion = snapshot.question
        return launch(.conversation, binding: snapshot.binding, finished: { [self] in
            if draftGeneration == draft { heldQuestion = nil }
        }) { [self] in
            guard await waitUntilSendable(snapshot), accepts(snapshot), input == snapshot.question else { return }
            await send(snapshot)
        }
    }

    private func waitUntilSendable(_ snapshot: ActionSnapshot) async -> Bool {
        repeat {
            while checkingModel {
                do { try await Task.sleep(for: Self.modelWaitPoll) } catch { return false }
                guard accepts(snapshot) else { return false }
            }
            guard await waitForUsableModel(snapshot.binding), accepts(snapshot) else { return false }
        } while checkingModel
        return true
    }

    /// Preparing a draft neither submits a question nor changes an existing server conversation.
    func prepareLocalDraft(question: String?) {
        for owned in work.values where owned.kind == .conversation {
            owned.task.cancel()
        }
        sidebarRequest = nil
        firstSend = nil
        draftGeneration = UUID()
        openGeneration = UUID()
        opening = false
        saveDraft()
        sentDraft = nil
        sessionId = nil
        conversationId = nil
        engine.newConversation()
        snapshotCursor = nil
        terminalFailure = nil
        failure = nil
        busy = false
        input = question ?? ""
        heldQuestion = nil
        editingRestore = nil
        deepResearchArmed = false
        lastAnswerStopped = false
        lastAnnouncedTerminal = nil
        announcement = ""
    }

    @discardableResult func open(_ id: String? = nil) async -> AcceptedSession? {
        guard let snapshot = currentAction else { return nil }
        return await open(snapshot, id: id)
    }

    @discardableResult private func open(_ snapshot: ActionSnapshot, id: String?) async -> AcceptedSession? {
        guard accepts(snapshot) else {
            trace("open skipped: \(staleness(of: snapshot))")
            return nil
        }
        let binding = snapshot.binding
        guard id != nil || (!needsModel && !checkingModel && modelCheckFailure == nil) else {
            trace("open skipped: needsModel=\(needsModel) checkingModel=\(checkingModel) modelCheckFailed=\(modelCheckFailure != nil)")
            return nil
        }
        let generation = UUID(), draft = draftGeneration
        openGeneration = generation
        opening = true
        defer { if isBound(binding), openGeneration == generation { opening = false } }
        failure = nil
        let leaving = sessionId
        var delay = Self.openRetryFirst
        while true {
            do {
                let session = try await perform(binding) { [self] api in
                    guard acceptsDraft(draft), openGeneration == generation else { throw CancellationError() }
                    return try await api.agent.createSession(resumeFromId: id, transcriptLimit: id == nil ? nil : Self.transcriptPage)
                }
                guard accepts(binding), acceptsDraft(draft), openGeneration == generation else {
                    trace("open discarded: the binding, draft or open request changed while the library answered")
                    return nil
                }
                if leaving != session.sessionId {
                    saveDraft()
                    // What was typed stays with the conversation it was typed in.
                    if leaving != nil, let id, id != conversationId {
                        input = ""
                        editingRestore = nil
                    }
                }
                sessionId = session.sessionId
                conversationId = session.conversationId ?? session.sessionId
                terminalFailure = session.terminalFailure.map { Self.terminalSentence($0.code) }
                lastAnswerStopped = !session.busy && session.lastTurnFailure?.code == "canceled"
                busy = session.busy
                snapshotCursor = session.eventCursor
                await engine.applyHostedSession(session)
                guard accepts(binding), acceptsDraft(draft), openGeneration == generation else { return nil }
                if id != nil, leaving != session.sessionId, input.isEmpty { input = engine.draft(for: engine.composerDraftKey) }
                if sidebarRequest?.id == id { sidebarRequest = nil }
                historyRevision += 1
                if failure == Self.openFailure { failure = nil }
                return AcceptedSession(
                    api: binding.api, context: binding.context, bindingGeneration: binding.generation,
                    draftGeneration: draft, openGeneration: generation, sessionId: session.sessionId
                )
            } catch {
                guard accepts(binding), acceptsDraft(draft), openGeneration == generation, !(error is CancellationError) else {
                    trace("open ended: \(error is CancellationError ? "cancelled" : "superseded after \(error)")")
                    return nil
                }
                if id == nil, sendingFirst {
                    trace("first send could not open a conversation: \(error)")
                    failure = Self.answered(error) ? Self.notStarted : Self.unreachable
                    return nil
                }
                if let id, Self.isGone(error) {
                    conversationGone(id)
                    return nil
                }
                trace("open failed, retrying: \(error)")
                if let id, Self.refusedForModel(error) {
                    // No model can answer, but saved conversations stay readable.
                    await openStored(id, binding: binding, draft: draft, generation: generation)
                    return nil
                }
                failure = Self.openFailure
            }
            // Try again, further apart each time, for as long as this is still the conversation asked for.
            opening = false
            do { try await Task.sleep(for: delay) } catch { return nil }
            guard accepts(binding), acceptsDraft(draft), openGeneration == generation else { return nil }
            delay = min(delay * 2, Self.openRetryLongest)
            opening = true
        }
    }

    /// Records why a send or open ended without changing anything the person sees.
    private func trace(_ line: String) {
        lastSendTrace = line
        Self.log.notice("\(line, privacy: .public)")
    }

    private func staleness(of snapshot: ActionSnapshot) -> String {
        "cancelled=\(Task.isCancelled) bound=\(isBound(snapshot.binding)) draftCurrent=\(acceptsDraft(snapshot.draftGeneration)) " +
            "openCurrent=\(openGeneration == snapshot.openGeneration) sessionCurrent=\(sessionId == snapshot.sessionId)"
    }

    private func sendBlockers(question: String) -> String {
        "emptyQuestion=\(question.isEmpty) opening=\(opening) terminal=\(terminalFailure != nil) needsModel=\(needsModel) " +
            "checkingModel=\(checkingModel) modelCheckFailed=\(modelCheckFailure != nil) busy=\(busy)"
    }

    static let openFailure = "This conversation couldn't be opened. Omnesis keeps trying while the connection returns."
    static let openRetryFirst: Duration = .seconds(2)
    static let openRetryLongest: Duration = .seconds(30)

    private func openStored(_ id: String, binding: Binding, draft: UUID, generation: UUID) async {
        var delay = Self.openRetryFirst
        while true {
            do {
                let page = try await perform(binding) { api in
                    try await api.agent.loadConversationMessages(id: id, limit: Self.transcriptPage)
                }
                guard accepts(binding), acceptsDraft(draft), openGeneration == generation else { return }
                saveDraft()
                sessionId = nil
                conversationId = id
                busy = false
                snapshotCursor = nil
                lastAnswerStopped = false
                engine.applyHostedStoredTranscript(page, conversationId: id)
                if sidebarRequest?.id == id { sidebarRequest = nil }
                if failure == Self.openFailure { failure = nil }
                return
            } catch {
                guard accepts(binding), acceptsDraft(draft), openGeneration == generation, !(error is CancellationError) else { return }
                if Self.isGone(error) { return conversationGone(id) }
                failure = Self.openFailure
            }
            do { try await Task.sleep(for: delay) } catch { return }
            guard accepts(binding), acceptsDraft(draft), openGeneration == generation else { return }
            delay = min(delay * 2, Self.openRetryLongest)
        }
    }

    /// The library no longer has this conversation, so nothing can be asked in it. What was read of it stays on
    /// the page, and so do the words not sent yet.
    private func conversationGone(_ id: String) {
        trace("the library no longer has this conversation")
        if id != conversationId {
            saveDraft()
            sessionId = nil
            conversationId = id
            snapshotCursor = nil
            engine.newConversation()
        }
        if sidebarRequest?.id == id { sidebarRequest = nil }
        busy = false
        failure = nil
        terminalFailure = Self.gone
        historyRevision += 1
    }

    static let gone = "This conversation is no longer in your library. Start a new conversation to keep asking."
    static let notStarted = "Omnesis couldn’t start the conversation. Send your message again to retry."
    static let unreachable =
        "Omnesis can’t reach your library right now. Your question is still here, so send it again once the library is back."

    static func isGone(_ error: Error) -> Bool {
        error as? GatewayClient.Error == .notFound
    }

    /// Whether the library itself said no, rather than being out of reach.
    static func answered(_ error: Error) -> Bool {
        switch error as? GatewayClient.Error {
        case nil, .invalidResponse, .invalidURL: false
        default: true
        }
    }

    /// Keeps the unsent words of the conversation being left, so they come back when it is reopened.
    private func saveDraft() {
        guard sessionId != nil else { return }
        let sent = sentDraft?.key == engine.composerDraftKey ? sentDraft?.text : nil
        sentDraft = nil
        let words = editingRestore == nil ? input : ""
        engine.saveDraft(words.isEmpty ? sent ?? "" : words, for: engine.composerDraftKey)
    }

    static let transcriptPage = 25

    static func terminalSentence(_ code: String) -> String {
        code == "context_window_exceeded"
            ? "This conversation no longer fits in the selected model's context window. Start a new conversation to continue."
            : "This conversation can't continue. Start a new conversation to keep asking."
    }

    /// Checks the model again and waits for that check to end.
    func checkModel(_ api: DesktopAPI) async {
        guard let binding = currentBinding, binding.api === api else { return }
        await startModelCheck(binding)?.value
    }

    /// Checks the model for one revision of the Settings that choose it, and waits for that check to end. The check
    /// binding the page started already answers the first revision asked about, and a check running for the same
    /// revision answers it again; a newer revision always gets a check of its own, since what it changed may not
    /// be in an earlier answer.
    func checkModel(_ api: DesktopAPI, revision: Int) async {
        guard let binding = currentBinding, binding.api === api else { return }
        let joins = checkedRevision == nil || checkedRevision == revision
        checkedRevision = revision
        await (joins ? ensureModelCheck(binding) : startModelCheck(binding))?.value
    }

    private func fetchModel(_ binding: Binding, check: UUID) async {
        do {
            let display: ModelDisplay = try await perform(binding) { api in try await api.request("GET", "agent/model") }
            guard accepts(binding), modelCheckID == check else { return }
            model = display
            modelCheckFailure = nil
        } catch is CancellationError {} catch {
            guard accepts(binding), modelCheckID == check else { return }
            model = nil
            modelCheckFailure = "Omnesis couldn't reach your AI model. It will try again in a moment."
        }
    }

    func send() async {
        guard let snapshot = currentAction else { return }
        await send(snapshot)
    }

    private func send(_ snapshot: ActionSnapshot, reopened: Bool = false) async {
        guard accepts(snapshot) else { return trace("send skipped: \(staleness(of: snapshot))") }
        let binding = snapshot.binding
        let question = snapshot.question.trimmingCharacters(in: .whitespacesAndNewlines)
        let draft = snapshot.draftGeneration
        let deepResearch = deepResearchArmed
        guard !question.isEmpty, !opening, !sendingFirst, terminalFailure == nil, !needsModel, !checkingModel,
              modelCheckFailure == nil else { return trace("send skipped: \(sendBlockers(question: question))") }
        if acceptsFollowUp {
            trace("send handed to follow-up")
            await follow(snapshot, up: question, deepResearch: deepResearch)
            return
        }
        guard !busy else { return trace("send skipped: an answer is already being written") }
        let firstID = snapshot.sessionId == nil && conversationId == nil ? UUID().uuidString : nil
        if let firstID { firstSend = .user(id: firstID, text: question) }
        defer {
            if let firstID, firstSend?.id == firstID { firstSend = nil }
        }
        let receipt: AcceptedSession? = if let sessionId = snapshot.sessionId {
            AcceptedSession(
                api: binding.api, context: binding.context, bindingGeneration: binding.generation,
                draftGeneration: draft, openGeneration: snapshot.openGeneration, sessionId: sessionId
            )
        } else { await open(snapshot, id: conversationId) }
        guard let receipt else { return trace("send skipped: no conversation was opened (\(lastSendTrace ?? "no reason recorded"))") }
        guard receipt.bindingGeneration == binding.generation, receipt.draftGeneration == draft, accepts(receipt) else {
            return trace("send skipped after opening: the binding, draft or session changed")
        }
        guard !busy, !opening, terminalFailure == nil, !needsModel, !checkingModel, modelCheckFailure == nil else {
            return trace("send skipped after opening: \(sendBlockers(question: question))")
        }
        trace("send posting to session")
        failure = nil
        busy = true
        lastAnswerStopped = false
        let placeholder = engine.presentHostedSend(text: question, deepResearch: deepResearch)
        let sent = takeDraft(sending: question)
        do {
            let response = try await perform(binding) { [self] api in
                guard accepts(receipt) else { throw CancellationError() }
                return try await api.agent.sendMessage(sessionId: receipt.sessionId, text: question, deepResearch: deepResearch)
            }
            guard accepts(receipt) else {
                settleLeftDraft(sent)
                return trace("send accepted by the library after its session was replaced")
            }
            trace("send accepted by the library")
            engine.confirmHostedSend(placeholderId: placeholder, userMessageId: response.userMessageId)
            engine.saveDraft("", for: engine.composerDraftKey)
            settleDraft(sent)
            historyRevision += 1
        } catch {
            guard accepts(receipt) else { return trace("send failed after its session was replaced: \(error)") }
            trace("send failed: \(error)")
            engine.withdrawHostedSend(placeholderId: placeholder)
            returnDraft(sent)
            busy = false
            if !reopened, Self.isGone(error), let id = conversationId {
                // The library lets go of a conversation nobody used for a while, and has not seen the question.
                let words = input
                guard await open(id) != nil, input == words, let retry = currentAction else { return }
                await send(retry, reopened: true)
                return
            }
            // Never resend on the person's behalf: the library may already have the message.
            failure = refusal(of: error)
        }
    }

    /// Why a message in a conversation did not go out. Only a library that said nothing leaves a doubt about whether
    /// it has the message.
    private func refusal(of error: Error) -> String? {
        guard Self.answered(error) else { return Self.unconfirmed }
        switch error as? GatewayClient.Error {
        case .decoding?:
            // An answer this version cannot read may be the library accepting it.
            return Self.unconfirmed
        case .serverError(status: 503, _)?:
            // No model can answer. The page says so itself once the check ends.
            if let binding = currentBinding { ensureModelCheck(binding) }
        case .some(let refused) where refused.gatewayCode?.lowercased() == "context_window_exceeded":
            terminalFailure = Self.terminalSentence("context_window_exceeded")
            return nil
        case .serverError(status: 409, _)?:
            return Self.stillAnswering
        default: break
        }
        return Self.notSent
    }

    static let unconfirmed =
        "Omnesis may not have received your message. Check the conversation, then send it again if it’s missing."
    static let stillAnswering = "This conversation is still working on another question. Try again in a moment."
    static let notSent = "Omnesis couldn’t send your message. Try again."
    static let earlierFailure = "Earlier messages couldn’t be loaded. Scroll up to try again."

    /// The failure shown is not one Omnesis is already putting right, so the person may close it.
    var canDismissFailure: Bool {
        failure != nil && modelCheckFailure == nil && failure != Self.interrupted && failure != Self.openFailure
    }

    private func follow(_ snapshot: ActionSnapshot, up question: String, deepResearch: Bool) async {
        // One follow-up goes out at a time; words typed meanwhile stay in the composer.
        guard !engine.submitting else { return trace("follow-up skipped: another one is being sent") }
        let sent = takeDraft(sending: question)
        let accepted = await engine.submitDraft(text: question, interrupt: snapshot.interrupt, deepResearch: deepResearch)
        guard accepts(snapshot) else { return trace("follow-up ended after its conversation was left") }
        guard accepted else {
            returnDraft(sent)
            if let error = engine.submissionError {
                if Self.isGone(error), let id = conversationId, await open(id) == nil { return }
                failure = refusal(of: error)
            }
            return
        }
        settleDraft(sent)
        failure = nil
    }

    func cancel() async {
        guard let snapshot = currentAction else { return }
        await cancel(snapshot)
    }

    private func cancel(_ snapshot: ActionSnapshot) async {
        guard accepts(snapshot), let sessionId = snapshot.sessionId, !opening else { return }
        let binding = snapshot.binding
        let receipt = AcceptedSession(
            api: binding.api, context: binding.context, bindingGeneration: binding.generation,
            draftGeneration: snapshot.draftGeneration, openGeneration: snapshot.openGeneration, sessionId: sessionId
        )
        do {
            _ = try await perform(binding) { [self] api in
                guard accepts(receipt) else { throw CancellationError() }
                return try await api.agent.cancel(sessionId: receipt.sessionId)
            }
        } catch {
            guard accepts(receipt) else { return }
            failure = "The answer couldn't be stopped. Press Stop to try again."
        }
    }

    func detach() {
        attached = false
        // The task that would answer for these words is cancelled below.
        returnDraft(sentDraft)
        openingSelection = nil
        firstSend = nil
        bindingGeneration = UUID()
        for owned in work.values {
            owned.task.cancel()
        }
        streamID = nil
        modelCheckID = nil
        openGeneration = UUID()
        opening = false
    }

    /// The page currently showing this chat. A page SwiftUI replaces can disappear after its successor appeared.
    @ObservationIgnored private var presenter: UUID?

    func present(by page: UUID) {
        presenter = page
    }

    /// Detaches only when the page leaving is the one presenting the chat; false when a successor already took it.
    @discardableResult func dismiss(by page: UUID) -> Bool {
        guard presenter == page else { return false }
        presenter = nil
        detach()
        return true
    }

    func stopAndJoin() async {
        detach()
        for owned in Array(work.values) {
            await owned.task.value
        }
    }

    private func listen(_ binding: Binding) async {
        while accepts(binding) {
            // The only place the model is checked again on its own: until one can answer, wait here before
            // reopening the stream, so choosing a model anywhere shows on this page within a few seconds.
            guard await waitForUsableModel(binding) else { return }
            do {
                // Before this stream has seen an event, the open conversation's snapshot says where to resume, so
                // nothing said between opening the conversation and connecting is lost.
                let position = cursor ?? snapshotCursor.map(String.init)
                try await perform(binding) { [self] api in
                    let subscription = api.agent.eventSubscription(lastEventId: position) { [weak self] in
                        guard let self, self.accepts(binding), self.failure == Self.interrupted else { return }
                        self.failure = nil
                    }
                    try await withTaskCancellationHandler {
                        do { try await consume(subscription, binding: binding) }
                        catch {
                            subscription.cancel()
                            await subscription.join()
                            throw error
                        }
                        subscription.cancel()
                        await subscription.join()
                    } onCancel: { subscription.cancel() }
                }
                // The library closed the stream, as it does when a newly chosen model takes over the
                // conversation: reconnect quietly to the one that answers now.
                guard accepts(binding) else { return }
            } catch is CancellationError { return }
            catch {
                guard accepts(binding) else { return }
                if Self.refusedForModel(error) {
                    // The gateway refuses the stream while no answer model can serve. The Ask view
                    // already explains the model state, so this is not a connection failure.
                    await ensureModelCheck(binding)?.value
                    guard accepts(binding) else { return }
                    if needsModel {
                        if failure == Self.interrupted { failure = nil }
                        continue
                    }
                }
                failure = Self.interrupted
            }
            do { try await Task.sleep(for: .seconds(2)) } catch { return }
        }
    }

    /// Checks the model every few seconds while none can answer or the check itself failed, and goes on as soon
    /// as any check finds one, such as the one choosing a model in Settings starts. False once this binding is no
    /// longer current.
    private func waitForUsableModel(_ binding: Binding) async -> Bool {
        var lastCheck = ContinuousClock.now
        while needsModel || modelCheckFailure != nil {
            do { try await Task.sleep(for: Self.modelWaitPoll) } catch { return false }
            guard accepts(binding) else { return false }
            guard needsModel || modelCheckFailure != nil else { break }
            if ContinuousClock.now - lastCheck >= Self.modelRecheckInterval {
                await ensureModelCheck(binding)?.value
                lastCheck = ContinuousClock.now
                guard accepts(binding) else { return false }
            }
        }
        return true
    }

    static let interrupted = "Your connection was interrupted. Reconnecting…"
    static let modelRecheckInterval: Duration = .seconds(5)
    static let modelWaitPoll: Duration = .milliseconds(200)

    /// `/agent/events` answers 503 while the agent has no usable model.
    static func refusedForModel(_ error: Error) -> Bool {
        if case .serverError(status: 503, _) = error as? GatewayClient.Error { return true }
        return false
    }

    private func consume(_ subscription: AgentEventSubscription, binding: Binding) async throws {
        for try await item in subscription.stream {
            guard accepts(binding) else { return }
            if let id = item.id { cursor = id }
            if let sequence = item.id.flatMap(Int.init), let snapshotCursor, sequence <= snapshotCursor { continue }
            if case .resync = item.event {
                if sidebarRequest == nil, let id = conversationId ?? sessionId { await open(id) }
            } else if item.event.sessionId == sessionId {
                await reduce(item.event, binding: binding)
            }
        }
    }

    private func reduce(_ event: AgentEvent, binding: Binding) async {
        guard accepts(binding), acceptsDraft(draftGeneration), event.sessionId == sessionId else { return }
        await engine.receiveHostedEvent(event)
        guard accepts(binding), acceptsDraft(draftGeneration), event.sessionId == sessionId else { return }
        switch event {
        case .messageStart:
            busy = true
            failure = nil
            lastAnswerStopped = false
        case .messageEnd(let session, let message, let reason, _):
            let key = session + ":" + message + ":" + reason
            if key != lastAnnouncedTerminal {
                lastAnnouncedTerminal = key
                announcement = reason == "end_turn" ? "Omnesis finished answering." : Self.stopped(reason) ?
                    "Response stopped. The answer is incomplete." : "The response was interrupted. Review the conversation before trying again."
                announcementRevision += 1
            }
            lastAnswerStopped = Self.stopped(reason)
            busy = false
            historyRevision += 1
        case .outputTruncated:
            busy = false
            historyRevision += 1
        case .contextWindowExceeded(_, _, _, let failure, _):
            busy = false
            terminalFailure = Self.terminalSentence(failure.code)
            historyRevision += 1
        case .error:
            busy = engine.busy
        default: break
        }
    }

    private static func stopped(_ reason: String) -> Bool {
        reason == "canceled" || reason == "cancelled"
    }
}
