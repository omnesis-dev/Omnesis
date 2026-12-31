// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// Every phone owns its library's stream. iCloud copies can appear in multiple
/// streams; one phone's permissions, snapshots, or removal never erase another
/// phone's library. PhotoKit identifiers are local, not replica identities.
public let photosHostedSourceContract = HostedSourceContract(
    sourceType: "photos",
    multiDeviceMode: .partitioned,
    deviceCaptionLinePrefix: CaptionAnalyzer.linePrefix
)

/// `OmnesisSource` implementation for the on-device Photos & Screenshots
/// source. Push-only, documents-only (`tableName: nil` on every
/// `SyncResult` — no analytics table). It sends what OCR and on-device
/// analysis find in a photo, never the photo. The small copies an owner can
/// turn on travel separately, through `PhotoCopyUploader`.
///
/// Every `sync(cursor:)` call does two things, unconditionally:
///
///   - **New-arrivals sweep**: checks Apple's "Recently Added" smart
///     album (`library.fetchRecentlyAdded`) for assets not yet richly
///     analyzed (per `AnalyzedAssetStore`) and runs the full
///     rich-analysis suite on them. This runs on EVERY call — including
///     while the historical backfill below is still in progress — so a
///     photo taken during a (possibly multi-day) initial backfill still
///     gets full rich analysis promptly, rather than being caught by
///     the backfill's cheap tier and permanently stuck there (the
///     backfill only walks each asset once; once passed, an asset is
///     never revisited). This is the SAME code path a live
///     `PhotoLibraryObserver` callback triggers (via `syncOne`), so the
///     live-observer path and this backstop sweep agree on eligibility
///     by construction — not by careful coordination between two
///     divergent implementations.
///   - **Library page**: pages through the library in priority order
///     (`.screenshots` → `.recent` → `.backfill`) via `library.fetchPage`,
///     uses the cheap tier during initial backfill and rich analysis for
///     previously unseen steady-state assets. Once
///     `.backfill` drains, the cursor moves to `.steady`. Steady syncs
///     continue a bounded whole-library walk so old imports and assets newly
///     exposed through Limited access are eventually discovered; acknowledged
///     assets are skipped without being uploaded again.
///
/// Both report progress (`ProgressPhase`): the library walk as the assets it
/// has gone through — skipped ones included — of the library's size, and the
/// new-photo analysis as the photos analysed this pass of those waiting.
public struct PhotosSource: OmnesisSource {
    public let id: String
    public let displayName: String
    public let analyticsSchemas: [AnalyticsTableSchema] = []
    public let multiDeviceMode: SourceMultiDeviceMode = .partitioned

    private static let accountId = "local"
    private let providerId: String
    private let library: any PhotoLibraryReading
    private let assetIndex: AnalyzedAssetStore
    private let gateway: GatewayClient
    private let copies: PhotoCopyStore?
    private let accessEpoch: Int
    private let pageLimit: Int
    private let recentlyAddedLimit: Int
    private let newPhotosPerPage: Int
    private let pageTimeLimit: TimeInterval
    private let now: @Sendable () -> Date
    private let acknowledgments = PhotoPageAcknowledgments()

    /// What a pass shows while it goes through each list.
    public enum ProgressPhase {
        public static let checkingLibrary = "Checking your library"
        public static let analysingNewPhotos = "Analysing new photos"
    }

    /// `newPhotosPerPage` bounds the rich analyses one page runs. Each can
    /// take seconds (an iCloud download, Vision, an on-device caption, a
    /// reverse geocode); a page holding them all would deliver nothing until
    /// the last one finished, and an interrupted wake would lose the lot.
    /// `pageTimeLimit` bounds a page the same way by time: a library walk
    /// whose photos download from iCloud one by one ends its page once the
    /// limit has passed, so the first photos reach the gateway within seconds
    /// and an interrupted pass loses at most that much work. A page always
    /// analyses at least one photo, so every page moves the walk forward.
    /// `copies` is the record of small copies, which a replayed stream forgets.
    public init(
        library: any PhotoLibraryReading,
        assetIndex: AnalyzedAssetStore,
        gateway: GatewayClient,
        copies: PhotoCopyStore? = nil,
        accessEpoch: Int = 0,
        pageLimit: Int = 50,
        recentlyAddedLimit: Int = 200,
        newPhotosPerPage: Int = 4,
        pageTimeLimit: TimeInterval = 10,
        now: @escaping @Sendable () -> Date = Date.init
    ) {
        id = "photos:\(Self.accountId)"
        providerId = id
        displayName = "Photos"
        self.library = library
        self.assetIndex = assetIndex
        self.gateway = gateway
        self.copies = copies
        self.accessEpoch = accessEpoch
        self.pageLimit = pageLimit
        self.recentlyAddedLimit = recentlyAddedLimit
        self.newPhotosPerPage = max(1, newPhotosPerPage)
        self.pageTimeLimit = pageTimeLimit
        self.now = now
    }

    /// Start counting the new photos this pass analyses afresh. A missing
    /// cursor stays missing: it is what tells `sync` to replay the stream.
    public func beginPass(cursor: SyncCursor?) -> SyncCursor? {
        guard cursor != nil else { return nil }
        var typed = PhotosCursor.decode(from: cursor)
        typed.passAnalysed = 0
        return typed.encode()
    }

    public func sync(cursor: SyncCursor?) async throws -> SyncResult {
        try await sync(cursor: cursor, progress: .ignored)
    }

    public func sync(cursor: SyncCursor?, progress: SourceProgressReporter) async throws -> SyncResult {
        let decoded = PhotosCursor.decode(from: cursor)
        // A non-full → Full restoration advances the local access epoch.
        // Treat any older gateway cursor as a fresh full-library walk instead
        // of mutating the cursor out-of-band, which could race an in-flight
        // save from the preceding collector generation.
        // A core captured before an access restoration must never reset a
        // newer gateway cursor back to its older epoch. End that obsolete
        // pass without producing data; the current collector owns the replay.
        guard decoded.accessEpoch <= accessEpoch else {
            return SyncResult(
                records: [],
                tableName: nil,
                cursor: decoded.encode(),
                hasMore: false,
                deletedIds: [],
                documents: [],
                reading: .unread
            )
        }
        var photosCursor = decoded.accessEpoch == accessEpoch
            ? decoded
            : PhotosCursor(accessEpoch: accessEpoch)

        // Idempotency-baseline gate. Both sweeps below trust
        // `assetIndex.isRichlyAnalyzed`; while the index file exists but
        // is unreadable (a `.completeUnlessOpen`-protected index loaded
        // during a locked-device background run) that guard fails open:
        // the backfill would push a cheap-tier document that upserts
        // over the richer gateway document for the same stable external
        // id — and since the disk-side rich mark survives the eventual
        // merge, nothing would ever re-analyze (a silent, permanent
        // downgrade). The new-arrivals sweep would meanwhile re-run the
        // full rich-analysis suite on assets whose marks it can't see —
        // pure battery/network waste. So end the cycle cleanly with the
        // cursor unchanged; a later sync retries. Deliberately gated
        // on the index's own readability rather than
        // `UIApplication.isProtectedDataAvailable` (the
        // `AppleHealthSource` precedent): unlike the HealthKit store,
        // the photo library stays readable while locked, and a store
        // instance whose records were loaded before the device locked
        // keeps a trustworthy in-memory baseline — a protected-data
        // gate would needlessly skip those runs, and the store's own
        // probe (which also retries, so the gate reopens on unlock) is
        // exactly what the guard depends on.
        guard await assetIndex.baselineIsReadable() else {
            // Never persist a fresh cursor before the reset's retained asset
            // acknowledgments can be cleared. A later unlocked retry must
            // still enter with nil and rebuild the entire device stream.
            if cursor == nil { throw CocoaError(.fileReadNoPermission) }
            return SyncResult(
                records: [],
                tableName: nil,
                cursor: photosCursor.encode(),
                hasMore: false,
                deletedIds: [],
                documents: [],
                reading: .unread
            )
        }

        if cursor == nil {
            try await assetIndex.resetDeliveryAcknowledgments()
            // The gateway may hold none of the copies of a stream it wants
            // from the start. Not being able to say so costs only a copy.
            try? await copies?.forgetAll()
        }
        let acknowledgmentId = await acknowledgments.begin()
        let pageStarted = now()
        let arrivals = await syncNewArrivals(cursor: photosCursor, acknowledgmentId: acknowledgmentId, progress: progress)
        var documents = arrivals.documents
        photosCursor.passAnalysed += documents.count
        guard !Task.isCancelled else {
            // `hasMore: false` even mid-backfill — cancellation persists
            // for the rest of this task, so looping back into `sync(cursor:)`
            // again within the same cycle would just re-detect the same
            // cancellation on every call up to `maxPages`, for no work done.
            return SyncResult(
                records: [],
                tableName: nil,
                cursor: photosCursor.encode(),
                hasMore: false,
                deletedIds: [],
                documents: documents,
                acknowledgmentId: acknowledgmentId,
                reading: .unread
            )
        }

        // Steady discovery walks one bounded page of the whole visible
        // library per sync. The recent album is a fast path, not a complete
        // inventory: imports and observer-missed arrivals may be absent.
        let backfill = await syncBackfillPage(
            cursor: photosCursor,
            richThisPage: Set(documents.map(\.externalId)),
            acknowledgmentId: acknowledgmentId,
            pageStarted: pageStarted,
            progress: progress
        )
        documents.append(contentsOf: backfill.documents)
        // New photos left for a later page keep the pass going, so they are
        // analysed and delivered a few at a time rather than all at once.
        let newPhotosRemain = arrivals.remaining > 0 && !Task.isCancelled
        return SyncResult(
            records: [],
            tableName: nil,
            cursor: backfill.cursor.encode(),
            hasMore: backfill.cursor.phase != .steady || newPhotosRemain,
            deletedIds: [],
            documents: documents,
            acknowledgmentId: acknowledgmentId,
            reading: Task.isCancelled ? .unread : Self.reading(with: library.accessState)
        )
    }

    /// What a page read with `access` covers.
    static func reading(with access: PhotosAccessState) -> SourceReading {
        switch access {
        case .full: .whole
        case .limited: .partial(gap: "Photos this iPhone does not share with Omnesis")
        case .notDetermined, .denied, .restricted: .unread
        }
    }

    public func didBuffer(_ result: SyncResult) async throws {
        guard let id = result.acknowledgmentId else { return }
        try await acknowledgments.commit(
            id: id,
            externalIds: Set(result.documents.map(\.externalId)),
            index: assetIndex,
            epoch: PhotosCursor.decode(from: result.cursor).accessEpoch
        )
    }

    /// Until the first walk of the library ends, a completed pass says how
    /// far it has got: the gateway holds only the photos read so far, and the
    /// rest arrive on later passes, which iOS runs while Omnesis is open or
    /// when it grants background time.
    public func coverage(afterPass cursor: SyncCursor?) async -> CollectorCore.CoverageClaim? {
        let typed = PhotosCursor.decode(from: cursor)
        guard typed.phase != .steady, typed.backfillCompletedAt == nil else { return nil }
        let total = await library.assetCount()
        return CollectorCore.CoverageClaim(
            coverage: .partial,
            detail: Self.readingDetail(walked: min(typed.walked, total), total: total)
        )
    }

    /// The sentence a pass part-way through the first walk publishes.
    static func readingDetail(walked: Int, total: Int) -> String {
        let count = total.formatted(.number)
        let read = walked.formatted(.number)
        let noun = total == 1 ? "photo" : "photos"
        return "Read \(read) of \(count) \(noun) so far. The rest are read while Omnesis is open "
            + "on this iPhone, or when iOS gives it time in the background."
    }

    /// Whole-library snapshot reconcile — the deletion backstop for
    /// observer-missed removals. Deliberately NOT folded into the
    /// phased cursor above (a snapshot can't be expressed as one
    /// resumable page of a paged cursor); the caller (the
    /// `BGProcessingTask` handler) throttles how often this runs (see
    /// `PhotosSettings.lastReconcileAt`).
    public enum ReconcileOutcome: Equatable, Sendable {
        case performed
        case skippedIncompleteAccess(PhotosAccessState)
        /// Which id each document was pushed under cannot be read right now.
        case skippedUnreadableIndex
    }

    public func reconcileDeletions() async throws -> ReconcileOutcome {
        switch await library.fetchCompleteSnapshot() {
        case .incomplete(let access):
            return .skippedIncompleteAccess(access)
        case .complete(let current):
            guard await assetIndex.baselineIsReadable() else { return .skippedUnreadableIndex }
            // A photo is present under the id its document has. PhotoKit's id
            // for it may have changed since, and naming only that one would
            // have the gateway delete a photo that is still here.
            let delivered = await assetIndex.deliveredExternalIds()
            let presentIds = current.map { delivered[$0.key] ?? $0.value }.sorted()
            _ = try await gateway.reconcileDocuments(
                providerId: providerId,
                sourceId: id,
                presentExternalIds: presentIds
            )
            return .performed
        }
    }

    // MARK: - Internals

    /// Runs on every call, regardless of backfill progress. Checks
    /// cooperative cancellation between assets so a `BGProcessingTask`
    /// that's about to expire stops launching further rich-analysis work
    /// promptly (a pending image request is cancelled with the task; a
    /// Vision or geocoding call already running still finishes, but no new
    /// one starts once cancelled).
    ///
    /// Finds every recent arrival still waiting for rich analysis — a lookup
    /// in the local index each — then analyses at most `newPhotosPerPage` of
    /// them and reports how many remain for later pages.
    private func syncNewArrivals(
        cursor: PhotosCursor,
        acknowledgmentId: UUID,
        progress: SourceProgressReporter
    ) async
        -> (documents: [DocumentInput], remaining: Int) {
        let epoch = cursor.accessEpoch
        let recents = await library.fetchRecentlyAdded(limit: recentlyAddedLimit)
        var waiting: [PhotoAssetRef] = []
        let delivered = await assetIndex.deliveredExternalIds()
        for asset in recents {
            guard await !assetIndex.isRichlyAnalyzed(asset.localIdentifier, inEpoch: epoch) else { continue }
            // A photo already pushed without rich analysis keeps its document.
            let wasPushed = await assetIndex.wasPushed(asset.localIdentifier, inEpoch: epoch)
            waiting.append(wasPushed ? asset.identified(as: delivered[asset.localIdentifier]) : asset)
        }
        guard !waiting.isEmpty else { return ([], 0) }
        let total = cursor.passAnalysed + waiting.count
        var documents: [DocumentInput] = []
        for asset in waiting.prefix(newPhotosPerPage) {
            guard !Task.isCancelled else { break }
            await progress.report(
                phase: ProgressPhase.analysingNewPhotos,
                processed: cursor.passAnalysed + documents.count,
                total: total
            )
            let fragment = await library.analyze(asset, tier: .new)
            documents.append(PhotosDocumentBuilder.build(
                asset: asset, providerId: providerId, sourceId: id, fragment: fragment
            ))
            await acknowledgments.record(
                pageId: acknowledgmentId,
                externalId: asset.externalId,
                localIdentifier: asset.localIdentifier,
                richlyAnalyzed: true
            )
        }
        await progress.report(
            phase: ProgressPhase.analysingNewPhotos,
            processed: cursor.passAnalysed + documents.count,
            total: total
        )
        return (documents, waiting.count - documents.count)
    }

    private func syncBackfillPage(
        cursor: PhotosCursor,
        richThisPage: Set<String>,
        acknowledgmentId: UUID,
        pageStarted: Date,
        progress: SourceProgressReporter
    ) async
        -> (documents: [DocumentInput], cursor: PhotosCursor) {
        let after: (dateString: String, externalId: String)? = resumePoint(from: cursor)
        let page = await library.fetchPage(phase: cursor.phase, after: after, limit: pageLimit)
        let libraryCount = await library.assetCount()
        func reportWalked(_ count: Int) async {
            await progress.report(
                phase: ProgressPhase.checkingLibrary,
                processed: cursor.walked + count,
                total: libraryCount
            )
        }
        await reportWalked(0)

        var documents: [DocumentInput] = []
        documents.reserveCapacity(page.count)
        var processed: [PhotoAssetRef] = []
        for asset in page {
            guard !Task.isCancelled else { break }
            // Out of time once this page has analysed something, new photos
            // included; what is left resumes on the next page.
            if !documents.isEmpty || !richThisPage.isEmpty,
               now().timeIntervalSince(pageStarted) >= pageTimeLimit {
                break
            }
            await reportWalked(processed.count)
            if richThisPage.contains(asset.externalId) {
                processed.append(asset)
                continue
            }
            // An asset already richly analyzed — by `syncNewArrivals()`
            // earlier in THIS same call, or by a prior sync's new-arrivals
            // sweep before the backfill's own chronological walk caught up
            // to it (e.g. a photo taken while the `.recent` phase, which
            // covers "the last 30 days", is mid-flight) — must not get a
            // cheap backfill-tier document pushed for it. Both land in the
            // same upsert-by-external-id document store, so a later cheap
            // push would silently overwrite the richer one. Still counts
            // as walked so the cursor advances past it either way.
            guard await !assetIndex.wasPushed(asset.localIdentifier, inEpoch: cursor.accessEpoch) else {
                processed.append(asset)
                continue
            }
            // A full-access restoration deliberately replays assets from an
            // older access epoch. Preserve the quality of documents that were
            // already richly analyzed before access narrowed: replaying one at
            // the cheap backfill tier would overwrite its richer gateway
            // document, while carrying the old rich bit into the new epoch
            // would prevent a later repair.
            let wasRichlyAnalyzed = await assetIndex.isRichlyAnalyzed(asset.localIdentifier)
            let tier: AnalysisTier = wasRichlyAnalyzed || cursor.phase == .steady ? .new : .backfill
            let fragment = await library.analyze(asset, tier: tier)
            documents.append(PhotosDocumentBuilder.build(
                asset: asset, providerId: providerId, sourceId: id, fragment: fragment
            ))
            await acknowledgments.record(
                pageId: acknowledgmentId,
                externalId: asset.externalId,
                localIdentifier: asset.localIdentifier,
                richlyAnalyzed: wasRichlyAnalyzed || cursor.phase == .steady
            )
            processed.append(asset)
        }
        await reportWalked(processed.count)
        // A page cut short by cancellation or by its time limit resumes after the last asset
        // actually processed, and is never treated as "phase exhausted"
        // (that would incorrectly advance to the next phase / .steady
        // before the interrupted phase actually finished draining).
        guard processed.count == page.count else {
            return (documents, resumeAfter(cursor: cursor, processed: processed))
        }
        return (documents, advancedCursor(cursor: cursor, page: page))
    }

    private func resumePoint(from cursor: PhotosCursor) -> (dateString: String, externalId: String)? {
        guard let lastAssetId = cursor.lastAssetId, let lastAssetDate = cursor.lastAssetDate else {
            return nil
        }
        return (lastAssetDate, lastAssetId)
    }

    private func resumeAfter(cursor: PhotosCursor, processed: [PhotoAssetRef]) -> PhotosCursor {
        var next = cursor
        next.walked += processed.count
        if let last = processed.last {
            next.lastAssetId = last.externalId
            next.lastAssetDate = PhotosCursor.dateFormatter.string(from: last.creationDate)
        }
        return next
    }

    /// Advance the cursor within the current phase (resume point = the
    /// last asset in this page), or to the next phase once a page comes
    /// back short of `pageLimit` (the phase's `PHFetchResult` is
    /// exhausted). Stamps `backfillCompletedAt` the moment the cursor
    /// first enters `.steady`.
    private func advancedCursor(cursor: PhotosCursor, page: [PhotoAssetRef]) -> PhotosCursor {
        guard page.count < pageLimit else {
            // Phase not yet exhausted — resume after the last asset in
            // this page.
            return resumeAfter(cursor: cursor, processed: page)
        }
        let nextPhase = cursor.nextPhase
        let backfillCompletedAt = nextPhase == .steady && cursor.phase != .steady
            ? PhotosCursor.dateFormatter.string(from: Date())
            : cursor.backfillCompletedAt
        // The backfill's phases are one walk of the library; reaching
        // `.steady`, and each wrap of the steady walk, starts another.
        return PhotosCursor(
            phase: nextPhase,
            backfillCompletedAt: backfillCompletedAt,
            accessEpoch: cursor.accessEpoch,
            walked: nextPhase == .steady ? 0 : cursor.walked + page.count,
            passAnalysed: cursor.passAnalysed
        )
    }
}

/// One source page's local bookkeeping, bounded by the page plus its recent
/// arrivals. An overlapping direct caller can supersede a pending page, but
/// cannot acknowledge it as a different page. The collector serializes normal
/// source execution; rejection here preserves replay for other callers.
private actor PhotoPageAcknowledgments {
    private struct Mark {
        let externalId: String
        let localIdentifier: String
        let richlyAnalyzed: Bool
    }

    private var pageId: UUID?
    private var marks: [String: Mark] = [:]

    func begin() -> UUID {
        let id = UUID()
        pageId = id
        marks.removeAll(keepingCapacity: true)
        return id
    }

    func record(pageId: UUID, externalId: String, localIdentifier: String, richlyAnalyzed: Bool) {
        guard self.pageId == pageId else { return }
        marks[externalId] = Mark(externalId: externalId, localIdentifier: localIdentifier, richlyAnalyzed: richlyAnalyzed)
    }

    func commit(id: UUID, externalIds: Set<String>, index: AnalyzedAssetStore, epoch: Int) async throws {
        guard pageId == id, externalIds.allSatisfy({ marks[$0] != nil }) else {
            throw CocoaError(.coderInvalidValue)
        }
        let captured = externalIds.compactMap { marks[$0] }
        for mark in captured {
            await index.record(
                localIdentifier: mark.localIdentifier,
                richlyAnalyzed: mark.richlyAnalyzed,
                epoch: epoch,
                externalId: mark.externalId
            )
        }
        try await index.flush()
        if pageId == id {
            marks.removeAll(keepingCapacity: true)
            pageId = nil
        }
    }
}
