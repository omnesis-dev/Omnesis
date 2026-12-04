// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

private actor CustodyPause {
    private var started = false
    private var waiters: [CheckedContinuation<Void, Never>] = []
    private var release: CheckedContinuation<Void, Never>?

    func pause() async {
        started = true
        waiters.forEach { $0.resume() }
        waiters.removeAll()
        await withCheckedContinuation { release = $0 }
    }

    func waitUntilStarted() async {
        if started { return }
        await withCheckedContinuation { waiters.append($0) }
    }

    func resume() {
        release?.resume()
        release = nil
    }
}

final class WatchCustodyTests: XCTestCase {
    private var directory: URL!
    private var inbox: WatchVoiceInbox!
    private let ref = "527AC41E-41C4-40E6-A735-30CB43A91D4D"
    private var capablePhone: WatchDictationGate {
        WatchDictationGate(active: false, maxAudioBytes: 0, updatedAt: Date())
    }

    override func setUpWithError() throws {
        directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        inbox = WatchVoiceInbox(directory: directory)
    }

    override func tearDownWithError() throws {
        try? FileManager.default.removeItem(at: directory)
    }

    func testTransportOrDelayedLegacyReplyNeverReleasesProtectedCopy() {
        var legacy = WatchNoteWire.reply(for: .saved)
        legacy["ref"] = ref
        XCTAssertFalse(WatchCaptureCustodyWire.confirms(ref: ref, message: [:], phoneGate: capablePhone))
        XCTAssertFalse(WatchCaptureCustodyWire.confirms(ref: ref, message: legacy, phoneGate: capablePhone))
        var future = WatchCaptureCustodyWire.acknowledgement(ref: ref)
        future["captureOwnershipVersion"] = "999"
        XCTAssertFalse(WatchCaptureCustodyWire.confirms(ref: ref, message: future, phoneGate: capablePhone))
    }

    func testPositiveVersionedCustodyNeedsMatchingIdentityAndCurrentCapability() {
        let acknowledgement = WatchCaptureCustodyWire.acknowledgement(ref: ref)
        XCTAssertTrue(WatchCaptureCustodyWire.confirms(ref: ref, message: acknowledgement, phoneGate: capablePhone))
        XCTAssertFalse(WatchCaptureCustodyWire.confirms(ref: UUID().uuidString, message: acknowledgement, phoneGate: capablePhone))
        let older = WatchDictationGate(active: false, maxAudioBytes: 0, updatedAt: Date(), captureOwnershipVersion: 0)
        XCTAssertFalse(WatchCaptureCustodyWire.confirms(ref: ref, message: acknowledgement, phoneGate: older))
        XCTAssertNil(WatchCaptureCustodyWire.acceptedRef(from: acknowledgement, phoneGate: nil))
    }

    func testFailedSaveOrNondurableDuplicateCannotAuthorizeRelease() {
        let failed = WatchCaptureCustodyWire.noteReply(for: .captureFailed, ref: ref, durablyAccepted: true)
        let inFlight = WatchCaptureCustodyWire.noteReply(for: .reachedPhone, ref: ref, durablyAccepted: false)
        XCTAssertFalse(WatchCaptureCustodyWire.confirms(ref: ref, message: failed, phoneGate: capablePhone))
        XCTAssertFalse(WatchCaptureCustodyWire.confirms(ref: ref, message: inFlight, phoneGate: capablePhone))
        var contradictory = WatchCaptureCustodyWire.acknowledgement(ref: ref)
        contradictory[WatchNoteWire.outcomeKey] = "captureFailed"
        XCTAssertFalse(WatchCaptureCustodyWire.confirms(ref: ref, message: contradictory, phoneGate: capablePhone))
    }

    func testInFlightDuplicateFailsClosedThenFailedCaptureCanRetryAndSurviveRestart() async {
        let custody = WatchNoteCustody(inbox: inbox)
        let pause = CustodyPause()
        let ref = ref
        let first = Task {
            await custody.accept(ref: ref) {
                await pause.pause()
                return .captureFailed
            }
        }
        await pause.waitUntilStarted()
        let duplicate = await custody.accept(ref: ref.lowercased()) { XCTFail("in-flight duplicate must not save twice")
            return .saved
        }
        XCTAssertEqual(duplicate, .relayFailed)
        XCTAssertFalse(inbox.hasDurableCustody(ref))
        await pause.resume()
        let failed = await first.value
        XCTAssertEqual(failed, .captureFailed)
        let retried = await custody.accept(ref: ref) { .queuedOnPhone }
        XCTAssertEqual(retried, .queuedOnPhone)
        XCTAssertTrue(inbox.hasDurableCustody(ref))
        let restarted = WatchNoteCustody(inbox: WatchVoiceInbox(directory: directory))
        let confirmed = await restarted.accept(ref: ref) { XCTFail("durable receipt must survive restart")
            return .captureFailed
        }
        XCTAssertEqual(confirmed, .reachedPhone)
        let acknowledgement = WatchCaptureCustodyWire.noteReply(for: confirmed, ref: ref, durablyAccepted: true)
        XCTAssertTrue(WatchCaptureCustodyWire.confirms(ref: ref, message: acknowledgement, phoneGate: capablePhone))
    }

    func testLegacyCompletionNeverBecomesVersionedCustody() async throws {
        try inbox.complete(ref)
        XCTAssertTrue(inbox.wasCompleted(ref))
        XCTAssertFalse(inbox.hasDurableCustody(ref))
        let custody = WatchNoteCustody(inbox: inbox)
        let failed = await custody.accept(ref: ref) { .captureFailed }
        XCTAssertEqual(failed, .captureFailed)
        XCTAssertFalse(inbox.hasDurableCustody(ref))
        let saved = await custody.accept(ref: ref) { .queuedOnPhone }
        XCTAssertEqual(saved, .queuedOnPhone)
        XCTAssertTrue(inbox.hasDurableCustody(ref))
    }

    func testReceiptWriteFailureNeverClaimsDurableAcceptance() async throws {
        try Data([1]).write(to: directory)
        let custody = WatchNoteCustody(inbox: inbox)
        let outcome = await custody.accept(ref: ref) { .queuedOnPhone }
        XCTAssertEqual(outcome, .captureFailed)
        XCTAssertFalse(inbox.hasDurableCustody(ref))
    }

    func testInMemoryReachedPhoneIsNotAStoredReceipt() async {
        let custody = WatchNoteCustody(inbox: inbox)
        let outcome = await custody.accept(ref: ref) { .reachedPhone }
        XCTAssertEqual(outcome, .relayFailed)
        XCTAssertFalse(inbox.hasDurableCustody(ref))
    }

    func testExpiredLegacyTextGetsFirstTransferToCapablePhoneForRecovery() throws {
        let now = Date()
        let old = now.addingTimeInterval(-2 * WatchOutboxPolicy.retention)
        let metadata = WatchNoteWire.request(text: "An older unsent note", captureTime: .now(date: old), ref: ref)
        let stored = WatchOutboxPolicy.Entry(metadata: metadata, queuedAt: old)
        let reloaded = try JSONDecoder().decode(WatchOutboxPolicy.Entry.self, from: JSONEncoder().encode(stored))
        XCTAssertNil(NotePairingOwner(metadata: reloaded.metadata))
        let plan = WatchOutboxPolicy.plan([reloaded], carried: [], trigger: .linkMayHaveChanged, now: now, phoneGate: capablePhone)
        XCTAssertEqual(plan, [ref: .send])
    }
}

extension WatchCustodyTests {
    func testLegacyOrChangedPairingAskIsDurablyHeldWithoutRunningAndNeverAdopted() async throws {
        let pending = PendingNoteStore(directory: directory.appendingPathComponent("asks"))
        let custody = WatchTextAskCustody(inbox: inbox, store: pending)
        try inbox.complete(ref)
        let outcome = await custody.accept(question: "Where is the bicycle?", ref: ref, owner: nil, mayRun: false) {
            XCTFail("legacy question must not execute")
            return .emptyAnswer
        }
        guard case .failed = outcome else { return XCTFail("manual recovery must be visible") }
        XCTAssertTrue(inbox.hasDurableCustody(ref))
        let notes = await pending.list()
        XCTAssertEqual(notes.count, 1)
        XCTAssertNil(notes.first?.owner)
        XCTAssertEqual(notes.first?.deliveryDiagnostics?.lastFailure.kind, .manualRecovery)
        let duplicate = await custody.accept(question: "Where is the bicycle?", ref: ref, owner: nil, mayRun: false) {
            XCTFail("historical seen Ask must not repeat")
            return .emptyAnswer
        }
        XCTAssertEqual(duplicate, .answerOnPhone)
        let after = await pending.list()
        XCTAssertEqual(after.count, 1)
    }

    func testOwnedAskPersistsBeforeExecutionAndClearsRecoveryAfterAnswer() async throws {
        let pending = PendingNoteStore(directory: directory.appendingPathComponent("asks"))
        let owner = try XCTUnwrap(try NotePairingOwner(
            baseURL: XCTUnwrap(URL(string: "https://gateway.example.com")),
            deviceId: "device-a"
        ))
        let message = SiriAskWire.request(question: "Where is the bicycle?", ref: ref, owner: owner)
        XCTAssertEqual(NotePairingOwner(metadata: message), owner)
        let custody = WatchTextAskCustody(inbox: inbox, store: pending)
        let result = await custody.accept(question: "Where is the bicycle?", ref: ref, owner: owner, mayRun: true) {
            let notes = await pending.list()
            XCTAssertEqual(notes.first?.owner, owner)
            return .answered(text: "At the workshop")
        }
        XCTAssertEqual(result, .answered(text: "At the workshop"))
        let notes = await pending.list()
        XCTAssertTrue(notes.isEmpty)
        XCTAssertTrue(inbox.hasDurableCustody(ref))
    }
}

extension WatchCustodyTests {
    func testProtectedTransportIsInvisibleToReleased081DispatchEvenWithCachedCapability() throws {
        let owner = try XCTUnwrap(try NotePairingOwner(
            baseURL: XCTUnwrap(URL(string: "https://gateway.example.com")),
            deviceId: "device-a"
        ))
        let note = WatchNoteWire.request(text: "Keep the bicycle indoors", captureTime: .now(), ref: ref, owner: owner)
        let ask = SiriAskWire.request(question: "Where is the bicycle?", ref: ref, owner: owner)
        let voice = WatchVoiceRecording(ref: ref, captureTime: .now(), locale: "en_GB", route: .ask, owner: owner).metadata
        XCTAssertEqual(Released081Dispatch.note(note), "Keep the bicycle indoors")
        XCTAssertEqual(Released081Dispatch.question(ask), "Where is the bicycle?")
        XCTAssertTrue(Released081Dispatch.recording(voice))
        XCTAssertNil(NotePairingOwner(metadata: WatchCaptureEnvelope.unwrap(note)))
        XCTAssertNil(NotePairingOwner(metadata: WatchCaptureEnvelope.unwrap(ask)))
        XCTAssertNil(NotePairingOwner(metadata: WatchCaptureEnvelope.unwrap(voice)))
        for payload in [note, ask, voice] {
            let wire = WatchCaptureEnvelope.protect(payload)
            // v0.8.1 dispatches only these top-level namespaces. The full
            // current legacy decoders retain the same mandatory guards.
            XCTAssertNil(Released081Dispatch.note(wire))
            XCTAssertNil(Released081Dispatch.question(wire))
            XCTAssertFalse(Released081Dispatch.recording(wire))
            XCTAssertNil(WatchNoteWire.text(from: wire))
            XCTAssertNil(SiriAskWire.question(from: wire))
            XCTAssertNil(WatchVoiceRecording(metadata: wire))
            XCTAssertEqual(WatchCaptureEnvelope.unwrap(wire) as? [String: String], payload)
        }
    }

    func testMalformedProtectedEnvelopeCannotFallBackToLegacyFields() {
        XCTAssertTrue(WatchCaptureEnvelope.unwrap(["protectedCaptureV1": "broken", "kind": "ask", "question": "Legacy diversion"]).isEmpty)
        XCTAssertTrue(WatchCaptureEnvelope.unwrap(["protectedCaptureV1": "{\"protectedCaptureV1\":\"nested\"}"]).isEmpty)
    }
}

/// Mandatory dispatch guards copied from v0.8.1 WatchNoteWire.text,
/// SiriAskWire.question and WatchVoiceRecording.init(metadata:). Keep these
/// literals independent of evolving current namespace constants.
private enum Released081Dispatch {
    static func note(_ message: [String: Any]) -> String? {
        guard message["kind"] as? String == "note", let raw = message["text"] as? String else { return nil }
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? nil : trimmed
    }

    static func question(_ message: [String: Any]) -> String? {
        guard message["kind"] as? String == "ask", let raw = message["question"] as? String else { return nil }
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? nil : trimmed
    }

    static func recording(_ message: [String: Any]) -> Bool {
        guard let kind = message["voiceKind"] as? String, ["note", "capture"].contains(kind),
              let ref = message["ref"] as? String, !ref.isEmpty else { return false }
        return true
    }
}

extension WatchCustodyTests {
    func testOldOSOnlyQueuedAskGetsDurableUnknownOwnerOutboxBeforeCancellation() throws {
        let legacy: [String: String] = [
            "kind": "ask", "question": "Where is the bicycle?", "ref": ref,
            "queuedAt": "1700000000", "relayAttempts": "3",
        ]
        let outbox = directory.appendingPathComponent("watch-outbox")
        var cancelled = false
        try WatchLegacyTransferAdoption.adopt(metadata: legacy, sourceAudio: nil, directory: outbox) {
            cancelled = true
        }
        XCTAssertTrue(cancelled)
        let path = outbox.appendingPathComponent(ref + ".json")
        let restarted = try JSONDecoder().decode(WatchOutboxPolicy.Entry.self, from: Data(contentsOf: path))
        XCTAssertEqual(SiriAskWire.question(from: restarted.metadata), "Where is the bicycle?")
        XCTAssertEqual(restarted.ref, ref)
        XCTAssertEqual(restarted.queuedAt, Date(timeIntervalSince1970: 1_700_000_000))
        XCTAssertNil(NotePairingOwner(metadata: restarted.metadata))
        let wire = WatchCaptureEnvelope.protect(restarted.metadata)
        XCTAssertNil(Released081Dispatch.question(wire))
    }

    func testFailedLegacyAdoptionDoesNotCancelTheOnlyTransfer() throws {
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let blocked = directory.appendingPathComponent("blocked")
        try Data([1]).write(to: blocked)
        var cancelled = false
        let legacy = ["kind": "ask", "question": "Where is the bicycle?", "ref": ref]
        XCTAssertThrowsError(try WatchLegacyTransferAdoption.adopt(metadata: legacy, sourceAudio: nil, directory: blocked) {
            cancelled = true
        })
        XCTAssertFalse(cancelled)
        XCTAssertEqual(legacy["question"], "Where is the bicycle?")
    }

    func testLegacyFileTransferIsCopiedBeforeCancelWithoutAnExistingOutbox() throws {
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let original = directory.appendingPathComponent("legacy-transfer.m4a")
        let bytes = Data([2, 4, 6, 8])
        try bytes.write(to: original)
        let legacy = WatchVoiceRecording(ref: ref, captureTime: .now(), locale: "en_GB").metadata
        let outbox = directory.appendingPathComponent("new-outbox")
        var cancelled = false
        try WatchLegacyTransferAdoption.adopt(metadata: legacy, sourceAudio: original, directory: outbox) {
            cancelled = true
        }
        XCTAssertTrue(cancelled)
        XCTAssertEqual(try Data(contentsOf: original), bytes)
        XCTAssertEqual(try Data(contentsOf: outbox.appendingPathComponent(ref + ".m4a")), bytes)
        let entry = try JSONDecoder().decode(
            WatchOutboxPolicy.Entry.self,
            from: Data(contentsOf: outbox.appendingPathComponent(ref + ".json"))
        )
        XCTAssertNil(NotePairingOwner(metadata: entry.metadata))
    }
}

extension WatchCustodyTests {
    func testUnsavedQuestionRemainsVisibleWithoutBeingIncludedInAutomaticSpeech() {
        let question = "Where is the bicycle?"
        XCTAssertTrue(WatchAskRecovery.visibleText(question).contains(question))
        XCTAssertFalse(WatchAskRecovery.spokenInstruction.contains(question))
    }
}

extension WatchCustodyTests {
    func testLiveRetryCannotRefreshAnExpiredPersistedQuestionAfterReceiptsAgeOut() {
        let now = Date()
        let original = now.addingTimeInterval(-30 * 24 * 60 * 60)
        let payload = SiriAskWire.request(question: "Where is the bicycle?", ref: ref)
        let entry = WatchOutboxPolicy.Entry(metadata: payload, queuedAt: original)
        let liveRetry = WatchRelayQueue.queued(entry.metadata, envelope: .init(queuedAt: entry.queuedAt, attempts: 0, lastErrorCode: nil))
        XCTAssertFalse(WatchRelayQueue.captureIsFresh(liveRetry, now: now))
        XCTAssertFalse(WatchRelayQueue.captureIsFresh(payload, now: now))
        let fresh = WatchRelayQueue.queued(payload, envelope: .init(queuedAt: now, attempts: 0, lastErrorCode: nil))
        XCTAssertTrue(WatchRelayQueue.captureIsFresh(fresh, now: now))
    }
}

extension WatchCustodyTests {
    func testCustodyReceiptDoesNotExpireWhileProtectedWatchOutboxMayStillRetry() throws {
        try inbox.recordDurableCustody(ref)
        let marker = directory.appendingPathComponent("custody-v1").appendingPathComponent(ref.lowercased())
        try FileManager.default.setAttributes(
            [.modificationDate: Date(timeIntervalSinceNow: -365 * 24 * 60 * 60)],
            ofItemAtPath: marker.path
        )
        try inbox.recordDurableCustody(UUID().uuidString)
        XCTAssertTrue(WatchVoiceInbox(directory: directory).hasDurableCustody(ref))
    }
}
