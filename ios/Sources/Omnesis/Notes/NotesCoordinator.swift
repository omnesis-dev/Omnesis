// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// Identity captured before a draft starts accepting text or audio. A context
/// with no owner stays unowned even if the phone pairs before the draft is saved.
public struct NoteCaptureContext: Equatable, Sendable {
    public let owner: NotePairingOwner?

    public init(owner: NotePairingOwner?) {
        self.owner = owner
    }
}

/// Serializes queue mutations across network suspension points. The
/// coordinator is MainActor-isolated, but actor reentrancy still allows a
/// discard or refresh to interleave while `drainPending()` awaits HTTP; this
/// gate makes every queue mutation and published snapshot linear from the
/// user's perspective.
private actor NoteQueueOperationGate {
    private var held = false
    private var waiters: [CheckedContinuation<Void, Never>] = []

    func acquire() async {
        if !held {
            held = true
            return
        }
        await withCheckedContinuation { waiters.append($0) }
    }

    func release() {
        if waiters.isEmpty {
            held = false
        } else {
            waiters.removeFirst().resume()
        }
    }
}

/// Owns the quick-capture notes state for the UI: the transient
/// `NotesClient` (rebuilt on pairing changes, like the other transport
/// clients), the durable `PendingNoteStore`, and the drain policy.
/// Deliberately UIKit-free so the drain/save
/// logic is testable in the SwiftPM logic lane.
///
/// Drain cadence: on pairing rebuild, on every app foreground
/// (`AppStore.onActive`), and after each save — no timer. Notes are
/// rare, tiny, and user-visible; the foreground moments are exactly
/// when the user cares whether they've landed.
@available(iOS 17.0, macOS 14.0, *)
@MainActor
@Observable
public final class NotesCoordinator {
    /// Queued-not-yet-delivered notes, oldest first.
    public private(set) var pending: [PendingNote] = []
    /// Invalidates a mounted history after a capture or offline delivery lands.
    public private(set) var historyRevision = 0

    @ObservationIgnored
    private var client: NotesClient?
    @ObservationIgnored
    private var owner: NotePairingOwner?
    @ObservationIgnored
    private var deliverySession = NoteDeliverySession()
    @ObservationIgnored
    private let store: PendingNoteStore
    /// Resolves the device's location for a fresh in-app capture. Nil in
    /// the logic lane / tests (no location attached); the app injects the
    /// real `NoteLocationProvider`. Only fresh captures resolve — a drain
    /// replays the location snapshotted on the queued note.
    @ObservationIgnored
    private let locationProvider: NoteLocationProviding?
    @ObservationIgnored
    private let queueGate = NoteQueueOperationGate()
    @ObservationIgnored
    private var draining = false
    @ObservationIgnored
    private let log = AppLog.make(category: "notes")
    #if DEBUG
    /// Set by `installPreviewState` so previews / snapshot renders keep
    /// their stamped fixtures — a view lifecycle hook firing `refresh*`
    /// or `drainPending` must not overwrite them from disk / network.
    @ObservationIgnored
    private var previewPinned = false
    @ObservationIgnored
    private var previewAudio: [String: URL] = [:]
    #endif

    public init(
        store: PendingNoteStore = PendingNoteStore(),
        locationProvider: NoteLocationProviding? = nil
    ) {
        self.store = store
        self.locationProvider = locationProvider
    }

    // MARK: - Lifecycle (driven by AppStore)

    /// Install a client for the current pairing. Pure state swap — the
    /// caller (`AppStore`) kicks the follow-up drain, keeping this
    /// deterministic for tests.
    public func rebuild(baseURL: URL, token: String, deviceId: String, session: URLSessionLike? = nil) {
        deliverySession.invalidate()
        deliverySession = NoteDeliverySession()
        owner = NotePairingOwner(baseURL: baseURL, deviceId: deviceId)
        if let session {
            client = NotesClient(baseURL: baseURL, token: token, session: session)
        } else {
            client = NotesClient(baseURL: baseURL, token: token)
        }
    }

    /// Drop the client (unpair / re-pair gap). The pending queue stays
    /// on disk — see `PendingNoteStore` for why it survives re-pairs.
    public func teardown() {
        deliverySession.invalidate()
        owner = nil
        client = nil
    }

    /// Full unpair: also discard queued notes along with the rest of
    /// the device's Omnesis state.
    public func teardownAndWipeQueue() {
        teardown()
        pending = []
        Task {
            await queueGate.acquire()
            await store.removeAll()
            // A refresh that began before unpair may have briefly published
            // its snapshot before this wipe acquired the gate. Reassert the
            // empty state after the serialized disk mutation completes.
            pending = []
            await queueGate.release()
        }
    }

    // MARK: - Capture / edit / delete

    public func beginCapture() -> NoteCaptureContext {
        NoteCaptureContext(owner: owner)
    }

    public func isCurrent(_ capture: NoteCaptureContext) -> Bool {
        capture.owner != nil && capture.owner == owner
    }

    /// Save a note (POST, falling back to the durable queue).
    /// `audio` makes it a voice note — see `NoteCaptureService.capture`.
    public func save(
        text: String,
        surface: NoteSurface,
        captureTime: NoteCaptureTime = .now(),
        audio: NoteAudio? = nil,
        taskId: String? = nil,
        captureContext: NoteCaptureContext? = nil
    ) async
        -> NoteCaptureService.Outcome {
        // Best-effort location for this fresh capture. Resolved before the
        // POST so it rides the note (and the queued fallback) — nil when
        // there's no provider, no permission, or no fix in the budget.
        // This is the foreground surface, so it may prompt for permission
        // the first time.
        let captureOwner: NotePairingOwner? = if let captureContext { captureContext.owner } else { owner }
        let captureClient = captureOwner != nil && captureOwner == owner ? client : nil
        let captureDevice = captureOwner?.deviceId
        let captureSession = deliverySession
        let location = await locationProvider?.current(promptIfNeeded: true)
        let outcome = await NoteCaptureService.capture(
            text: text,
            surface: surface,
            client: captureClient,
            deviceId: captureDevice,
            store: store,
            captureTime: captureTime,
            location: location,
            audio: audio,
            taskId: taskId,
            owner: captureOwner,
            deliverySession: captureSession
        )
        switch outcome {
        case .saved:
            guard captureSession === deliverySession, captureSession.isCurrent else { return outcome }
            historyRevision += 1
            // A successful POST proves the gateway is reachable and
            // accepting notes — the moment to deliver anything queued
            // from earlier.
            await drainPending()
        case .queued:
            // Publish through the same serialization boundary as a drawer
            // refresh, so a capture finishing during a retry cannot expose
            // an out-of-order disk snapshot.
            await refreshPending()
        case .rejected(let reason):
            // Deterministic per-note refusal — nothing queued; the
            // caller keeps the text in the editor.
            log.warning("Note capture rejected: \(reason, privacy: .public)")
        case .failed(let reason):
            log.error("Note capture failed outright: \(reason, privacy: .private)")
        }
        return outcome
    }

    /// A local recording for explicit export from the recovery sheet.
    public func pendingAudio(id: String) async -> URL? {
        #if DEBUG
        if previewPinned { return previewAudio[id] }
        #endif
        return await store.audioFile(for: id)
    }

    /// Discard a queued note before it delivers.
    public func deletePending(id: String) async {
        await queueGate.acquire()
        try? await store.remove(id: id)
        pending = await store.list()
        await queueGate.release()
    }

    // MARK: - Fetch / drain

    /// Re-read the pending queue from disk when the drawer warning or
    /// diagnostics surface appears, including notes that the Siri intent
    /// may have enqueued through a separate store instance.
    public func refreshPending() async {
        #if DEBUG
        guard !previewPinned else { return }
        #endif
        await queueGate.acquire()
        pending = await store.list()
        await queueGate.release()
    }

    /// Queued notes old enough to deserve attention. A normal first
    /// failure gets a five-minute grace period; a failed redelivery or
    /// unavailable original pairing is visible immediately.
    public func warnedPending(now: Date = Date()) -> [PendingNote] {
        pending.filter { $0.warrantsDeliveryWarning(now: now) }
    }

    /// Earliest future instant at which a quiet queued note becomes old
    /// enough to warn. Nil when the queue is empty or a warning is already
    /// warranted (including a failed redelivery).
    public func nextWarningDeadline(now: Date = Date()) -> Date? {
        guard warnedPending(now: now).isEmpty else { return nil }
        return pending
            .map { $0.capturedAt.addingTimeInterval(PendingNote.warningAgeSeconds) }
            .filter { $0 > now }
            .min()
    }

    /// Deliver queued notes oldest-first with their original
    /// `capturedAt`, a voice note with its recording (`VoiceNoteDelivery`).
    /// A deterministic per-note rejection (400/413/422 — the gateway will
    /// refuse that exact note every time — or a voice note with no text of
    /// its own that the gateway will not take as audio) is skipped
    /// so one bad row can't wedge the whole queue; the row stays visible
    /// in delivery diagnostics until the user discards it. Any other
    /// failure stops the pass — the queue shares one endpoint, so
    /// whatever failed (gateway down, sealed files on a locked device,
    /// or an older gateway without `/notes`) will fail for every
    /// later note too; the next drain retries.
    public func drainPending() async {
        #if DEBUG
        guard !previewPinned else { return }
        #endif
        guard let client, let owner, !draining else { return }
        let session = deliverySession
        draining = true
        defer { draining = false }
        await queueGate.acquire()
        var delivered = 0
        for note in await store.list() {
            guard session.isCurrent else { break }
            guard note.deliveryDiagnostics?.lastFailure.kind != .recordingTooLarge,
                  note.deliveryDiagnostics?.lastFailure.kind != .manualRecovery else { continue }
            guard note.owner == owner else {
                try? await store.recordFailedRedelivery(
                    id: note.id,
                    failure: .init(kind: note.owner == nil ? .ownerUnknown : .pairingChanged)
                )
                continue
            }
            let audio = await store.audioFile(for: note.id)
            guard session.isCurrent else { break }
            do {
                if note.voice != nil, let noteId = note.noteId {
                    guard try await voiceCanResume(note, client: client), session.isCurrent else { continue }
                    try await VoiceNoteDelivery.deliver(
                        VoiceNoteUpload(
                            id: noteId,
                            text: note.text,
                            capturedAt: note.capturedAt,
                            capturedTimeZoneId: note.capturedTimeZoneId,
                            capturedUtcOffsetSeconds: note.capturedUtcOffsetSeconds,
                            surface: note.surface,
                            deviceId: owner.deviceId,
                            location: note.location,
                            language: note.voice?.locale,
                            taskId: note.taskId
                        ),
                        audio: audio,
                        client: client,
                        location: note.location
                    )
                } else {
                    _ = try await client.createNote(
                        id: note.noteId,
                        text: note.text,
                        capturedAt: note.capturedAt,
                        capturedTimeZoneId: note.capturedTimeZoneId,
                        capturedUtcOffsetSeconds: note.capturedUtcOffsetSeconds,
                        surface: note.surface,
                        deviceId: owner.deviceId,
                        location: note.location,
                        taskId: note.taskId
                    )
                }
                guard try await store.remove(id: note.id, deliverySession: session) else { break }
                delivered += 1
            } catch {
                guard session.isCurrent else { break }
                if await recordDeliveryFailure(error, id: note.id) { continue }
                break
            }
        }
        pending = await store.list()
        await queueGate.release()
        if delivered > 0, session === deliverySession, session.isCurrent {
            historyRevision += 1
            log.info("Drained \(delivered, privacy: .public) queued notes to the gateway")
        }
    }

    private func voiceCanResume(_ note: PendingNote, client: NotesClient) async throws -> Bool {
        guard note.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              note.deliveryDiagnostics?.lastFailure.kind == .featureOff else { return true }
        return try await client.voiceNotesAvailable()
    }

    /// Voice capability/size refusals preserve their original bytes and sanitized reason.
    private func recordDeliveryFailure(_ error: Error, id: String) async -> Bool {
        if error is VoiceNoteDelivery.TextlessVoiceNoteRefused {
            try? await store.recordFailedRedelivery(id: id, failure: NoteCaptureService.deliveryFailure(for: error))
            return true
        }
        if let rejection = NoteCaptureService.deterministicRejection(error) {
            log.warning("Skipping queued note the gateway rejects: \(rejection, privacy: .public)")
            try? await store.recordFailedRedelivery(id: id, failure: .init(kind: .rejected))
            return true
        }
        try? await store.recordFailedRedelivery(id: id, failure: NoteCaptureService.deliveryFailure(for: error))
        return false
    }
}

#if DEBUG
@available(iOS 17.0, macOS 14.0, *)
extension NotesCoordinator {
    /// Stamp fixture state for SwiftUI previews + snapshot tests. Also
    /// pins the coordinator so view lifecycle hooks (`.task` refresh /
    /// drain) can't overwrite the fixtures from disk or network.
    public func installPreviewState(
        pending: [PendingNote] = [],
        audio: [String: URL] = [:]
    ) {
        previewPinned = true
        previewAudio = audio
        self.pending = pending
    }
}
#endif
