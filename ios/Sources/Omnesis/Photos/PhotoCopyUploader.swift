// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// What the current network allows for small copies.
public enum PhotoCopyNetwork: Equatable, Sendable {
    /// Not cellular, not a hotspot, not in Low Data Mode.
    case unmetered
    case metered
    case offline
}

/// One photo's small copy, ready to send.
public struct PhotoCopyImage: Equatable, Sendable {
    public let jpeg: Data
    public let width: Int
    public let height: Int
    /// Made from a smaller picture than the photo offers, because only that
    /// was on this iPhone.
    public let reduced: Bool
}

/// The photos to send next, and how far the library has got.
public struct PhotoCopySelection: Equatable, Sendable {
    public var next: [PhotoAssetRef] = []
    public var tally = PhotoCopyTally()
}

/// How the photos that belong on the gateway stand.
public struct PhotoCopyTally: Equatable, Sendable {
    public var sent = 0
    public var ready = 0
    /// Ready but for an unmetered network.
    public var waiting = 0
    /// Failed, and not due again yet.
    public var later = 0

    public init(sent: Int = 0, ready: Int = 0, waiting: Int = 0, later: Int = 0) {
        self.sent = sent
        self.ready = ready
        self.waiting = waiting
        self.later = later
    }

    public var total: Int {
        sent + ready + waiting + later
    }

    mutating func count(_ standing: PhotoCopyStanding) {
        switch standing {
        case .sent: sent += 1
        case .ready: ready += 1
        case .waiting: waiting += 1
        case .later: later += 1
        case .ineligible: break
        }
    }
}

/// Where one photo's copy stands right now.
public enum PhotoCopyStanding: Equatable, Sendable {
    case sent
    case ready
    case waiting
    case later
    /// Not on the gateway as a document, or refused by it.
    case ineligible
}

/// The photo library, as far as small copies need it. `PHPhotoCopyLibrary` is
/// the PhotoKit one; tests supply their own.
public protocol PhotoCopyLibrary: Sendable {
    /// Walk every photo the current access allows, newest first, asking
    /// `standing` about each, and return the first `limit` that are ready.
    func select(
        limit: Int,
        standing: @escaping @Sendable (_ localIdentifier: String, _ created: Date, _ modified: Date) -> PhotoCopyStanding
    ) async
        -> PhotoCopySelection

    /// The photo's small copy, or nil when no usable picture is at hand.
    /// Without `allowDownload` only what is already on this iPhone is used.
    func render(_ asset: PhotoAssetRef, allowDownload: Bool) async -> PhotoCopyImage?

    /// Whether the current access still shows this photo.
    func isVisible(_ asset: PhotoAssetRef) async -> Bool
}

/// The part of the gateway that small copies are sent to.
public protocol PhotoCopyGateway: Sendable {
    func putDocumentPreview(_ upload: DocumentPreviewUpload, unmeteredOnly: Bool) async throws -> DocumentPreviewUploadResult
    @discardableResult
    func deleteDocumentPreviews(sourceId: String) async throws -> Int
}

extension GatewayClient: PhotoCopyGateway {}

/// Sends the small copy of every photo whose document the gateway already
/// has, newest first, one bounded pass at a time.
///
/// It runs beside the document sync and shares nothing with it but the index
/// of pushed photos: a photo is never analysed again for its copy, and a copy
/// that cannot be sent never fails or delays a sync. What was sent is kept in
/// `PhotoCopyStore`, so each pass and each launch continues where the last
/// one stopped.
///
/// The backlog — photos taken before copies were turned on — is sent, and its
/// iCloud originals fetched, only on an unmetered network. A photo taken since
/// may go over a metered one, from the picture this iPhone has at hand.
public actor PhotoCopyUploader {
    public struct Scope: Equatable, Sendable {
        public let deviceId: String
        public let accessEpoch: Int

        public init(deviceId: String, accessEpoch: Int) {
            self.deviceId = deviceId
            self.accessEpoch = accessEpoch
        }

        var key: String {
            "\(deviceId)#\(accessEpoch)"
        }
    }

    public enum PassResult: Equatable, Sendable {
        /// More photos are ready now.
        case more
        /// Nothing can be sent until something changes.
        case idle
        /// The gateway asked to wait.
        case held(PhotoCopyHold)
        /// Interrupted, or the gateway could not be reached.
        case stopped
    }

    /// Smallest longest side worth sending when only a reduced picture is at hand.
    static let minimumReducedSide = 256
    static let retryDelays: [TimeInterval] = [60, 600, 3600, 86400]
    static let busyDelay: TimeInterval = 60
    static let notKeptDelay: TimeInterval = 3600
    private static let flushInterval = 10
    static let sourceId = "photos:local"

    private let scope: Scope
    private let library: any PhotoCopyLibrary
    private let gateway: any PhotoCopyGateway
    private let assetIndex: AnalyzedAssetStore
    private let store: PhotoCopyStore
    private let network: @Sendable () -> PhotoCopyNetwork
    private let now: @Sendable () -> Date
    private var stopRequested = false
    /// Photos with no usable picture on this iPhone, left alone until an
    /// unmetered network can fetch one.
    private var needsDownload: Set<String> = []

    public init(
        scope: Scope,
        library: any PhotoCopyLibrary,
        gateway: any PhotoCopyGateway,
        assetIndex: AnalyzedAssetStore,
        store: PhotoCopyStore,
        network: @escaping @Sendable () -> PhotoCopyNetwork,
        now: @escaping @Sendable () -> Date = Date.init
    ) {
        self.scope = scope
        self.library = library
        self.gateway = gateway
        self.assetIndex = assetIndex
        self.store = store
        self.network = network
        self.now = now
    }

    /// End for good: the photo being sent finishes, and no other starts.
    public func stop() {
        stopRequested = true
    }

    public func runPass(
        limit: Int = 50,
        report: @Sendable (PhotoCopyTally) async -> Void = { _ in }
    ) async
        -> PassResult {
        // Until the index can be read, which photos the gateway has is unknown.
        guard !isStopped, await assetIndex.baselineIsReadable(),
              let opened = try? await store.open(scope: scope.key) else { return .stopped }
        let pushed = await assetIndex.pushedIdentifiers(inEpoch: scope.accessEpoch)
        let connection = network()
        if connection == .unmetered { needsDownload = [] }
        let selection = await library.select(limit: limit, standing: Self.standing(
            pushed: pushed, opened: opened, needsDownload: needsDownload, network: connection, now: now()
        ))
        var tally = selection.tally
        await report(tally)
        if let hold = opened.hold, hold.until > now() { return .held(hold) }

        let delivered = await assetIndex.deliveredExternalIds()
        var result: PassResult = tally.ready > selection.next.count ? .more : .idle
        var unsaved = 0
        for photo in selection.next {
            guard !isStopped, network() == connection else {
                result = .stopped
                break
            }
            // The gateway finds the document by the id it was pushed under.
            let asset = photo.identified(as: delivered[photo.localIdentifier])
            let step = await send(asset, opened: opened, network: connection)
            tally.ready -= 1
            tally.count(step.standing)
            unsaved += 1
            if unsaved >= Self.flushInterval {
                try? await store.flush()
                unsaved = 0
            }
            await report(tally)
            if let ending = step.ending {
                result = ending
                break
            }
        }
        try? await store.flush()
        return result
    }

    private var isStopped: Bool {
        stopRequested || Task.isCancelled
    }

    // MARK: - Which photos

    /// Where each photo stands, as a function over values read once per pass.
    static func standing(
        pushed: Set<String>,
        opened: PhotoCopyStore.Snapshot,
        needsDownload: Set<String> = [],
        network: PhotoCopyNetwork,
        now: Date
    )
        -> @Sendable (String, Date, Date) -> PhotoCopyStanding {
        { localIdentifier, created, modified in
            guard pushed.contains(localIdentifier) else { return .ineligible }
            if let record = opened.records[localIdentifier] {
                if record.state == .deleted { return .ineligible }
                if record.version == PhotoCopyRecord.version(of: modified) {
                    let due = record.retryAt.map { $0 <= now } ?? true
                    switch record.state {
                    case .sent: return .sent
                    case .refused, .deleted: return .ineligible
                    case .sentReduced where network != .unmetered || !due: return .sent
                    case .deferred where !due: return .later
                    case .sentReduced, .deferred: break
                    }
                }
            }
            switch network {
            case .unmetered: return .ready
            case .offline: return .waiting
            case .metered:
                return created < opened.backlogBefore || needsDownload.contains(localIdentifier) ? .waiting : .ready
            }
        }
    }

    // MARK: - One photo

    private struct Step {
        /// Where the photo stands now.
        var standing: PhotoCopyStanding
        /// Set when the pass cannot go on.
        var ending: PassResult?
    }

    private func send(_ asset: PhotoAssetRef, opened: PhotoCopyStore.Snapshot, network: PhotoCopyNetwork) async -> Step {
        let unmetered = network == .unmetered
        let previous = opened.records[asset.localIdentifier]
        guard let image = await library.render(asset, allowDownload: unmetered),
              !image.reduced || max(image.width, image.height) >= Self.minimumReducedSide
        else {
            guard unmetered else {
                needsDownload.insert(asset.localIdentifier)
                return Step(standing: .waiting)
            }
            return await postpone(asset, previous: previous, opened: opened)
        }
        // Access can narrow, or the setting go off, while the picture loads.
        let visible = await library.isVisible(asset)
        guard !isStopped else { return Step(standing: .ready, ending: .stopped) }
        guard visible else { return Step(standing: .ineligible) }

        let upload = DocumentPreviewUpload(
            providerId: Self.sourceId,
            sourceId: Self.sourceId,
            externalId: asset.externalId,
            contentType: "image/jpeg",
            width: image.width,
            height: image.height,
            capturedAt: ISO8601DateFormatter().string(from: now()),
            image: image.jpeg
        )
        guard let answer = try? await gateway.putDocumentPreview(
            upload,
            unmeteredOnly: asset.creationDate < opened.backlogBefore
        ) else { return Step(standing: .ready, ending: .stopped) }
        return await settle(answer, asset: asset, image: image, previous: previous, opened: opened)
    }

    private func settle(
        _ answer: DocumentPreviewUploadResult,
        asset: PhotoAssetRef,
        image: PhotoCopyImage,
        previous: PhotoCopyRecord?,
        opened: PhotoCopyStore.Snapshot
    ) async
        -> Step {
        func record(_ state: PhotoCopyRecord.State, retryAt: Date? = nil) async {
            await store.record(
                PhotoCopyRecord(
                    state: state,
                    version: PhotoCopyRecord.version(of: asset.modificationDate),
                    retryAt: retryAt
                ),
                for: asset.localIdentifier,
                generation: opened.generation
            )
        }
        func hold(_ reason: PhotoCopyHold.Reason, for delay: TimeInterval) async -> Step {
            let hold = PhotoCopyHold(reason: reason, until: now().addingTimeInterval(delay))
            await store.hold(hold, generation: opened.generation)
            return Step(standing: .ready, ending: .held(hold))
        }
        switch answer {
        case .accepted:
            await record(
                image.reduced ? .sentReduced : .sent,
                retryAt: image.reduced ? now().addingTimeInterval(Self.retryDelays[2]) : nil
            )
            return Step(standing: .sent)
        case .documentMissing:
            // Without a recorded id the document may be there under an earlier
            // one. The next sync pushes it again, and its copy can follow.
            let replayed = await assetIndex.replayIfUnidentified(asset.localIdentifier)
            if replayed { try? await assetIndex.flush() }
            return await postpone(asset, previous: replayed ? nil : previous, opened: opened)
        case .documentDeleted:
            await record(.deleted)
            return Step(standing: .ineligible)
        case .refused:
            await record(.refused)
            return Step(standing: .ineligible)
        case .notKept:
            return await hold(.notKept, for: Self.notKeptDelay)
        case .busy(let retryAfter):
            return await hold(.busy, for: max(1, retryAfter ?? Self.busyDelay))
        case .outOfSpace(let retryAfter):
            return await hold(.outOfSpace, for: max(1, retryAfter ?? Self.busyDelay))
        case .failed:
            // The next pass starts with another photo, so one the gateway
            // stumbles over cannot hold up the rest.
            var step = await postpone(asset, previous: previous, opened: opened)
            step.ending = .stopped
            return step
        }
    }

    /// Try again later, each time after a longer wait. A photo whose reduced
    /// copy the gateway has stays recorded as sent.
    private func postpone(_ asset: PhotoAssetRef, previous: PhotoCopyRecord?, opened: PhotoCopyStore.Snapshot) async -> Step {
        let version = PhotoCopyRecord.version(of: asset.modificationDate)
        let same = previous.flatMap { $0.version == version ? $0 : nil }
        let keepsReduced = same?.state == .sentReduced
        let attempts = same?.attempts ?? 0
        let delay = Self.retryDelays[min(attempts, Self.retryDelays.count - 1)]
        await store.record(
            PhotoCopyRecord(
                state: keepsReduced ? .sentReduced : .deferred,
                version: version,
                retryAt: now().addingTimeInterval(delay),
                attempts: attempts + 1
            ),
            for: asset.localIdentifier,
            generation: opened.generation
        )
        return Step(standing: keepsReduced ? .sent : .later)
    }
}
