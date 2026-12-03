// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// Where the iPhone keeps a watch recording from the moment it arrives until
/// it has been handed to the note pipeline.
///
/// WatchConnectivity deletes a received file as soon as its delegate call
/// returns, and the work that follows — an on-device transcription, then the
/// save — can outlast the background time the delivery was granted. So each
/// recording is moved here first, beside a small state file recording its
/// metadata and progress; one still here when iOS ended the process is
/// picked up at the next launch, from where it got to.
///
/// Every item has one owner in the process: whoever admitted it, or the
/// launch scan that claimed it. Only the owner updates or discards it, so a
/// recording arriving while the scan runs is never handled twice. Nothing
/// here is backed up.
final class WatchVoiceInbox: @unchecked Sendable {
    let directory: URL
    private let lock = NSLock()
    private var owned: Set<String> = []

    /// Metadata and progress of one recording, persisted beside it.
    struct State: Codable, Equatable, Sendable {
        var metadata: [String: String]
        let owner: NotePairingOwner?
        /// How many times processing has started. An item that keeps ending
        /// the process before it finishes is given up rather than retried
        /// forever.
        var attempts = 0
        var captureRoute: WatchCaptureRoute?
        var askStarted: Bool?
        var failureNotified: Bool?
        /// The phone's transcript, once attempted — empty when it heard
        /// nothing — so a later attempt goes straight to saving the note.
        var transcript: String?
    }

    /// One recording held in the inbox, owned by whoever received it.
    struct Item: Sendable {
        let id: String
        var state: State
    }

    init(directory: URL = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        .appendingPathComponent("WatchVoiceInbox", isDirectory: true)) {
        self.directory = directory
    }

    func audioURL(_ id: String) -> URL {
        directory.appendingPathComponent("\(id).\(WatchVoiceFormat.fileExtension)")
    }

    private func stateURL(_ id: String) -> URL {
        directory.appendingPathComponent("\(id).json")
    }

    /// Move a just-received recording in, owned by the caller. Nil when it
    /// could not be kept, in which case there is nothing to process.
    func admit(file: URL, metadata: [String: Any]) -> Item? {
        let capture = WatchVoiceRecording(metadata: metadata)
        if metadata["captureRoute"] != nil {
            guard let capture, capture.route != nil, UUID(uuidString: capture.ref) != nil else { return nil }
        }
        // All copies of a complication capture share one state file, including
        // the durable Ask-start marker. Legacy notes retain their own inbox IDs.
        let id: String = if let capture, capture.route != nil {
            "capture-" + capture.ref.lowercased()
        } else { UUID().uuidString }
        let item = Item(id: id, state: State(metadata: metadata.compactMapValues { $0 as? String }, owner: capture?.owner))
        lock.lock()
        guard !owned.contains(id) else { lock.unlock()
            return nil
        }
        owned.insert(id)
        lock.unlock()
        if let data = try? Data(contentsOf: stateURL(id)),
           let state = try? JSONDecoder().decode(State.self, from: data),
           FileManager.default.fileExists(atPath: audioURL(id).path) {
            return Item(id: id, state: state)
        }
        do {
            try prepareDirectory()
            try FileManager.default.moveItem(at: file, to: audioURL(id))
            try save(item)
        } catch {
            discard(item)
            return nil
        }
        return item
    }

    /// Move a retained recording into the phone's local recovery queue.
    /// Unknown owners remain unknown; accepting the file never adopts a pairing.
    func holdForRecovery(_ item: Item, store: PendingNoteStore, forceManual: Bool = false) async -> Bool {
        guard let recording = WatchVoiceRecording(metadata: item.state.metadata) else {
            release(item)
            return false
        }
        let copy = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".m4a")
        do {
            try FileManager.default.copyItem(at: audioURL(item.id), to: copy)
            let manual = forceManual || recording.route == .ask || recording.route == .automatic
            let kind: PendingNoteDeliveryFailure.Kind = manual ? .manualRecovery
                : item.state.owner == nil ? .ownerUnknown : .pairingChanged
            try await store.enqueue(PendingNote(
                owner: item.state.owner,
                noteId: UUID(uuidString: recording.ref)?.uuidString.lowercased(),
                text: item.state.transcript ?? "",
                capturedAt: recording.captureTime.capturedAt,
                capturedTimeZoneId: recording.captureTime.timeZoneId,
                capturedUtcOffsetSeconds: recording.captureTime.utcOffsetSeconds,
                surface: NoteSurface.watch.rawValue,
                deliveryDiagnostics: PendingNoteDeliveryDiagnostics(
                    attemptCount: 0,
                    lastAttemptAt: nil,
                    lastFailure: PendingNoteDeliveryFailure(kind: kind),
                    redeliveryFailed: true
                ),
                voice: PendingNoteVoice(locale: recording.locale)
            ), audio: copy)
            try recordDurableCustody(recording.ref)
            discard(item)
            return true
        } catch {
            try? FileManager.default.removeItem(at: copy)
            release(item)
            return false
        }
    }

    /// Claim the recordings a previous process left behind. An item already
    /// owned in this process is skipped; a state file without its recording,
    /// or a recording without its state file, is deleted.
    func claimLeftovers(only requestedId: String? = nil) -> [Item] {
        let files = (try? FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)) ?? []
        let ids = Set(files.filter { ["json", WatchVoiceFormat.fileExtension].contains($0.pathExtension) }
            .map { $0.deletingPathExtension().lastPathComponent })
        var claimed: [Item] = []
        for id in ids.sorted() where requestedId == nil || requestedId == id {
            lock.lock()
            let free = !owned.contains(id)
            if free { owned.insert(id) }
            lock.unlock()
            guard free else { continue }
            let audioExists = FileManager.default.fileExists(atPath: audioURL(id).path)
            guard audioExists,
                  let data = try? Data(contentsOf: stateURL(id)),
                  let state = try? JSONDecoder().decode(State.self, from: data)
            else {
                discard(Item(id: id, state: State(metadata: [:], owner: nil)))
                continue
            }
            claimed.append(Item(id: id, state: state))
        }
        return claimed
    }

    /// Persist an owned item's progress.
    func save(_ item: Item) throws {
        try JSONEncoder().encode(item.state).write(to: stateURL(item.id), options: .atomic)
    }

    /// Delete an owned item and give up its ownership.
    func discard(_ item: Item) {
        try? FileManager.default.removeItem(at: audioURL(item.id))
        try? FileManager.default.removeItem(at: stateURL(item.id))
        lock.lock()
        owned.remove(item.id)
        lock.unlock()
    }

    /// Leave a retained recording available for the next delivery attempt.
    func release(_ item: Item) {
        lock.lock()
        owned.remove(item.id)
        lock.unlock()
    }

    private var receiptsURL: URL {
        directory.appendingPathComponent("receipts", isDirectory: true)
    }

    func wasCompleted(_ ref: String) -> Bool {
        guard UUID(uuidString: ref) != nil else { return false }
        return FileManager.default.fileExists(atPath: receiptsURL.appendingPathComponent(ref.lowercased()).path)
    }

    /// Only receipts written after a successful durable save authorize custody ACKs.
    /// Historical completion markers also covered failed/expired processing.
    func hasDurableCustody(_ ref: String) -> Bool {
        guard UUID(uuidString: ref) != nil else { return false }
        return FileManager.default.fileExists(atPath: directory
            .appendingPathComponent("custody-v1", isDirectory: true)
            .appendingPathComponent(ref.lowercased()).path)
    }

    func recordDurableCustody(_ ref: String) throws {
        // Accepted questions must never replay while a Watch outbox may retain
        // them indefinitely, even if clocks change or a custody ACK was lost.
        try writeReceipt(ref, directory: directory.appendingPathComponent("custody-v1", isDirectory: true), prune: false)
    }

    func complete(_ ref: String) throws {
        try writeReceipt(ref, directory: receiptsURL)
    }

    private func writeReceipt(_ ref: String, directory receiptsURL: URL, prune: Bool = true) throws {
        try prepareDirectory()
        guard UUID(uuidString: ref) != nil else { throw CocoaError(.fileWriteInvalidFileName) }
        try FileManager.default.createDirectory(at: receiptsURL, withIntermediateDirectories: true)
        try Data().write(to: receiptsURL.appendingPathComponent(ref.lowercased()), options: .atomic)
        guard prune else { return }
        let receipts = (try? FileManager.default.contentsOfDirectory(
            at: receiptsURL,
            includingPropertiesForKeys: [.contentModificationDateKey]
        )) ?? []
        for receipt in receipts {
            if let stamp = try? receipt.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate,
               Date().timeIntervalSince(stamp) > 2 * WatchOutboxPolicy.retention {
                try? FileManager.default.removeItem(at: receipt)
            }
        }
    }

    private func prepareDirectory() throws {
        guard !FileManager.default.fileExists(atPath: directory.path) else { return }
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        var excluded = directory
        try? excluded.setResourceValues(values)
    }
}

/// In-flight notes are never mistaken for durable custody. Failed acceptance
/// releases its claim so a retained Watch copy can retry with the same identity.
actor WatchNoteCustody {
    private let inbox: WatchVoiceInbox
    private var inFlight: Set<String> = []

    init(inbox: WatchVoiceInbox) {
        self.inbox = inbox
    }

    func accept(ref: String?, operation: @Sendable () async -> WatchNoteOutcome) async -> WatchNoteOutcome {
        guard let ref else { return await operation() }
        if inbox.hasDurableCustody(ref) { return .reachedPhone }
        let key = UUID(uuidString: ref)?.uuidString.lowercased() ?? ref
        guard inFlight.insert(key).inserted else { return .relayFailed }
        defer { inFlight.remove(key) }
        let outcome = await operation()
        guard outcome != .reachedPhone else { return .relayFailed }
        if WatchCaptureCustodyWire.positive(outcome) {
            do {
                try inbox.recordDurableCustody(ref)
            } catch { return .captureFailed }
        }
        return outcome
    }
}

/// What the iPhone tells the person about a watch relay that came to nothing.
/// Never silent: the watch said it was sent.
enum WatchRelayNotice: Equatable, Sendable {
    /// A recorded note could not be saved.
    case voiceNoteFailed
    /// A queued question arrived too late to be worth asking.
    case questionExpired
}

/// What the iPhone does with a note the watch recorded for gateway
/// dictation: transcribe it on the device for the text shown at once, then
/// save it as a voice note — the gateway transcribes the recording and
/// replaces that text when it is ready, or the note goes as text when the
/// gateway does not take voice notes. Nothing waits on the gateway here.
/// Every dependency is injected, so the logic lane drives the whole path
/// with fakes.
struct WatchVoicePipeline: Sendable {
    enum DropReason: Equatable {
        /// Not a watch recording, or missing what the note needs.
        case malformed
        /// Already saved from another copy of the same recording.
        case duplicate
        /// Processing started too many times without finishing.
        case exhausted
    }

    enum Outcome: Equatable {
        /// Handed to the note pipeline, with the phone's transcript (empty
        /// when the phone heard nothing).
        case saved(text: String)
        /// The note pipeline could not keep it. The person was told.
        case failed
        case dropped(DropReason)
    }

    /// Processing attempts before an item is given up.
    static let maxAttempts = 3

    /// On-device transcription of a recording file, nil when it produced
    /// nothing.
    let transcribeOnDevice: @Sendable (_ audio: URL, _ locale: String?) async -> String?
    /// Save a voice note, taking the recording. `id` is the recording's ref,
    /// the note's idempotency key, so a note saved just before the process
    /// ended is not saved twice. False when it could not be kept.
    let saveVoiceNote: @Sendable (
        _ text: String,
        _ captureTime: NoteCaptureTime,
        _ id: String,
        _ audio: NoteAudio
    ) async
        -> Bool
    let notify: @Sendable (WatchRelayNotice) async -> Void
    /// Record a ref as handled; false when it already was.
    let claim: @Sendable (_ ref: String) -> Bool
    var ownerIsCurrent: @Sendable (NotePairingOwner?) -> Bool = { $0 != nil }

    /// Act on one owned inbox item, then discard it.
    func handle(_ owned: WatchVoiceInbox.Item, inbox: WatchVoiceInbox) async -> Outcome {
        var item = owned
        var retained = false
        defer { if retained { inbox.release(item) } else { inbox.discard(item) } }
        guard let recording = WatchVoiceRecording(metadata: item.state.metadata) else { return .dropped(.malformed) }
        guard ownerIsCurrent(item.state.owner) else { retained = true
            return .failed
        }
        item.state.attempts += 1
        guard item.state.attempts <= Self.maxAttempts else {
            retained = true
            await notify(.voiceNoteFailed)
            return .dropped(.exhausted)
        }
        try? inbox.save(item)
        guard !inbox.hasDurableCustody(recording.ref) else { return .dropped(.duplicate) }
        guard !inbox.wasCompleted(recording.ref) else {
            retained = true
            return .failed
        }
        let audio = inbox.audioURL(item.id)
        if item.state.transcript == nil {
            let heard = await transcribeOnDevice(audio, recording.locale)?
                .trimmingCharacters(in: .whitespacesAndNewlines)
            item.state.transcript = heard ?? ""
            try? inbox.save(item)
        }
        guard ownerIsCurrent(item.state.owner) else { retained = true
            return .failed
        }
        let text = item.state.transcript ?? ""
        let saved = await saveVoiceNote(
            text,
            recording.captureTime,
            recording.ref,
            NoteAudio(file: audio, locale: recording.locale)
        )
        guard ownerIsCurrent(item.state.owner) else { retained = true
            return .failed
        }
        guard saved else {
            retained = true
            await notify(.voiceNoteFailed)
            return .failed
        }
        guard claim(recording.ref) else { return .dropped(.duplicate) }
        try? inbox.recordDurableCustody(recording.ref)
        return .saved(text: text)
    }
}

/// What the iPhone does with a relay the watch queued after its live sends
/// failed: a note is saved, a question handed to the gateway, and a question
/// too old to ask is reported rather than dropped in silence.
struct WatchQueuedRelayHandler: Sendable {
    /// Routes a payload and records its ref as handled.
    let route: @Sendable (_ payload: [String: Any]) -> WatchRelayInbox.Action
    /// Save a note; `id` is its relay ref, when it has one, as the note's
    /// idempotency key.
    let saveNote: @Sendable (_ text: String, _ captureTime: NoteCaptureTime, _ id: String?) async -> Void
    let ask: @Sendable (_ question: String) async -> Void
    let notify: @Sendable (WatchRelayNotice) async -> Void

    @discardableResult
    func handle(_ payload: [String: Any]) async -> WatchRelayInbox.Action {
        let action = route(payload)
        switch action {
        case .saveNote(let text, let captureTime):
            await saveNote(text, captureTime, WatchNoteWire.ref(from: payload))
        case .ask(let question):
            await ask(question)
        case .drop(.expired):
            await notify(.questionExpired)
        case .drop:
            break
        }
        return action
    }
}

/// Persist a question before running it. The recovery row never drains as a
/// note; historical seen markers suppress re-asking without claiming custody.
actor WatchTextAskCustody {
    private let inbox: WatchVoiceInbox
    private let store: PendingNoteStore
    private var active: Set<String> = []

    init(inbox: WatchVoiceInbox, store: PendingNoteStore = PendingNoteStore()) {
        self.inbox = inbox
        self.store = store
    }

    func accept(
        question: String, ref: String?, owner: NotePairingOwner?, mayRun: Bool,
        operation: @Sendable () async -> SiriAskOutcome
    ) async
        -> SiriAskOutcome {
        guard let ref, UUID(uuidString: ref) != nil else { return .relayFailed }
        if inbox.hasDurableCustody(ref) { return .answerOnPhone }
        let key = ref.lowercased()
        guard active.insert(key).inserted else { return .relayFailed }
        defer { active.remove(key) }
        let note = PendingNote(
            owner: owner,
            noteId: key,
            text: question,
            surface: NoteSurface.watch.rawValue,
            deliveryDiagnostics: PendingNoteDeliveryDiagnostics(
                attemptCount: 0,
                lastAttemptAt: nil,
                lastFailure: PendingNoteDeliveryFailure(kind: .manualRecovery),
                redeliveryFailed: true
            )
        )
        do {
            try await store.enqueue(note)
            try inbox.recordDurableCustody(ref)
        } catch { return .relayFailed }
        guard mayRun, owner != nil else {
            return .failed(reason: "Question kept in Unsent notes on your iPhone for manual recovery.")
        }
        let outcome = await operation()
        if outcome.gatewayAcceptedCapture {
            _ = try? await store.remove(id: note.id)
        }
        return outcome
    }
}
