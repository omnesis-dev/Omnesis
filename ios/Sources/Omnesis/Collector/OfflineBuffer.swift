// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// Persistent FIFO queue of pending `Batch`es. Each batch is one JSON
/// file on disk, named by the sequence it was queued at and its id
/// (`<sequence>_<id>.json`, see `QueuedBatchFile`), so the order batches
/// went in survives relaunches and clock changes with no index beyond the
/// directory itself.
///
/// Survives app kills, iOS suspensions, and device reboots. The actual
/// HealthKit data stays in HealthKit's local database — this buffer
/// holds already-normalised, ready-to-POST payloads that couldn't be
/// delivered immediately.
///
/// Durability model:
///   - A batch is written here before its source's cursor moves past
///     it, so the buffer is the only copy of that page the collector
///     will ever offer again. It never drops a queued batch to make
///     room: `enqueue` refuses instead (`BufferFull`), the collector
///     keeps its cursor where it was, and the page is read again once
///     delivery has made room. Buffer pressure slows reading down; it
///     never costs data.
///   - Each source may hold at most `Config.maxSourceShareBytes`, so a
///     source that cannot deliver (a long backfill on a dead link, a
///     source the gateway refuses) leaves the rest of the buffer to the
///     others. The total stays under `Config.maxSizeBytes`.
///   - A batch's source is recorded in its file name (see
///     `Batch.makeId(now:sourceId:)`), so per-source usage is rebuilt
///     from a directory listing without reading any batch.
///
/// Quarantine:
///   - A batch the gateway will never accept (a payload its schema
///     refuses) or that can no longer be read back off disk would
///     otherwise sit at the head of the FIFO forever: every drain
///     retries it, every drain skips past it, and nothing removes it.
///     Its age grows without bound, so the delivery-health warning it
///     raises latches on permanently while every other batch flows.
///   - So a batch that fails permanently enough times, over enough
///     time (`Config.quarantineAfterAttempts` / `quarantineGrace`),
///     is moved into `quarantine/` — out of the FIFO, off the health
///     signal, still on disk. `quarantinedCount()` reports them.
///   - A set-aside batch is a page its source's cursor has already moved
///     past, so it is never deleted to make room for another. The
///     quarantine is bounded by count and bytes
///     (`Config.maxQuarantinedBatches` / `maxQuarantinedBytes`); once it
///     is full, a batch that runs out of retries stays queued instead,
///     where it counts toward its source's share, and
///     `HealthSnapshot.heldUndeliverableBatches` says so. Set-aside
///     batches leave only by the user's `discardQuarantined()` or once
///     they have been set aside for `Config.quarantineRetention`.
///   - Only *permanent* failures count. A gateway that is unreachable
///     must never cost data, however long it stays down.
///
/// Performance model:
///   - The on-disk directory is the source of truth, but every entry
///     into the actor (`enqueue` / `count` / `totalSizeBytes` / …)
///     used to re-walk it. With many queued batches that walk pushed
///     `enqueue` to O(n²) over a drain cycle.
///   - We now cache the sorted-FIFO file list and the running byte
///     total as actor state, lazily rehydrated from disk on first use
///     (and after `OfflineBuffer` is reinstantiated — typical on app
///     cold start). Disk is still the source of truth; if a queued file
///     disappears out-of-band, the next uploader access prunes its cache.
public actor OfflineBuffer {
    private enum LifetimeError: Error {
        case invalidated
    }

    /// A synchronous fence between pairing teardown and actor work already
    /// suspended in a source or network call. Once invalidation returns, no
    /// old owner can touch the shared on-disk directory again.
    private final class Lifetime: @unchecked Sendable {
        private let lock = NSLock()
        private var active = true

        func withActive<T>(_ body: () throws -> T) throws -> T {
            lock.lock()
            defer { lock.unlock() }
            guard active else { throw LifetimeError.invalidated }
            return try body()
        }

        func invalidate() {
            lock.lock()
            defer { lock.unlock() }
            active = false
        }
    }

    /// Thrown by `enqueue` when the batch would push its source past its
    /// share or the buffer past its limit. Nothing is written; the caller
    /// keeps the page to offer again once delivery has made room.
    public struct BufferFull: Error, Equatable {
        public let sourceId: String
    }

    public struct Config: Sendable {
        public let maxSizeBytes: Int
        /// The most one source's queued batches may occupy. A source's first
        /// batch is admitted whatever its size (as long as the total allows),
        /// so an outsized page can never wedge its source.
        public let maxSourceShareBytes: Int
        /// Alert threshold — warn the UI when the buffer grows past this.
        public let warningSizeBytes: Int
        /// How many permanent delivery failures a single batch may collect
        /// before it is quarantined out of the FIFO.
        public let quarantineAfterAttempts: Int
        /// How long a batch must have been failing before quarantine applies,
        /// measured from its FIRST permanent failure.
        ///
        /// A permanent rejection is usually the gateway refusing a payload it
        /// will never accept — but not always: it can equally be a gateway
        /// that has not caught up to the shape this app version sends, which
        /// an update fixes. This window buys that fix its chance.
        ///
        /// Measured from the first failure rather than from the batch's own
        /// age because the two diverge exactly when it matters. Batches at the
        /// head of a backed-up queue are by construction the oldest, so after
        /// any outage they already satisfy an age test the moment the first
        /// failure arrives — and a drain runs per source, so one foreground
        /// can spend the whole attempt budget in seconds. Timing the run of
        /// failures is what actually holds the window open.
        public let quarantineGrace: TimeInterval
        /// The most batches the quarantine holds. Past it (or past
        /// `maxQuarantinedBytes`), a batch that runs out of retries stays
        /// queued; nothing set aside is deleted to make room.
        public let maxQuarantinedBatches: Int
        /// The most bytes the quarantine holds. An empty quarantine admits
        /// one batch whatever its size, so an outsized batch can still be
        /// set aside and discarded.
        public let maxQuarantinedBytes: Int
        /// How long a set-aside batch is kept, from the moment it was set
        /// aside, before it is deleted unasked.
        public let quarantineRetention: TimeInterval

        public static let `default` = Config(
            maxSizeBytes: 100 * 1024 * 1024,
            warningSizeBytes: 50 * 1024 * 1024
        )

        /// `maxSourceShareBytes` defaults to an equal share for every source
        /// this app can host, so all of them full at once still fit.
        public init(
            maxSizeBytes: Int,
            warningSizeBytes: Int,
            maxSourceShareBytes: Int? = nil,
            quarantineAfterAttempts: Int = 5,
            quarantineGrace: TimeInterval = 6 * 60 * 60,
            maxQuarantinedBatches: Int = 25,
            maxQuarantinedBytes: Int = 20 * 1024 * 1024,
            quarantineRetention: TimeInterval = 30 * 24 * 60 * 60
        ) {
            self.maxSizeBytes = maxSizeBytes
            self.maxSourceShareBytes = maxSourceShareBytes
                ?? maxSizeBytes / max(1, NativeHostedSourceRegistry.ios.count)
            self.warningSizeBytes = warningSizeBytes
            self.quarantineAfterAttempts = quarantineAfterAttempts
            self.quarantineGrace = quarantineGrace
            self.maxQuarantinedBatches = maxQuarantinedBatches
            self.maxQuarantinedBytes = maxQuarantinedBytes
            self.quarantineRetention = quarantineRetention
        }
    }

    /// One batch's run of permanent failures. The count alone is not enough
    /// to decide when to give up — see `Config.quarantineGrace`.
    private struct FailureRun: Codable {
        var attempts: Int
        var firstAt: Date
    }

    private let directory: URL
    private let fileManager: FileManager
    private let config: Config
    private let quarantined: BufferQuarantine
    private let encoder: JSONEncoder
    private let decoder: JSONDecoder
    private nonisolated let lifetime = Lifetime()

    /// Per-batch run of permanent delivery failures, keyed by batch id.
    /// Persisted (see `attemptsFileURL`) because the process that observes
    /// the failures is rarely the one that reaches the threshold: iOS
    /// relaunches the app between background drains, and in-memory state
    /// would reset on every launch, leaving an undeliverable batch retried
    /// forever — the exact failure this state exists to end.
    private var permanentFailures: [String: FailureRun] = [:]

    /// FIFO list of file URLs currently on disk (first queued first).
    /// Populated lazily by `ensureCacheLoaded()`; updated in-place on
    /// every mutation. Disk is still the source of truth for the
    /// initial scan + on cache miss in `remove(id:)` / `load(id:)`.
    ///
    /// The order is the order batches were queued, kept in their file
    /// names, never the time their ids carry: two batches made in one
    /// millisecond, or across a clock step back, would sort wrongly by it.
    private var fileURLs: [URL] = []

    /// The file of each queued batch, by id.
    private var urlsById: [String: URL] = [:]

    /// The highest sequence a queued batch carries; the next one queued
    /// gets one more.
    private var lastSequence: UInt64 = 0

    /// Running total of all queued file sizes in bytes. Kept in lockstep
    /// with `fileURLs` so `totalSizeBytes()` is O(1).
    private var totalBytes: Int = 0

    /// Queued bytes per source key (`Batch.sourceKey(fromId:)`), in lockstep
    /// with `fileURLs`. Batches from builds that predate the key share the
    /// empty key; they count toward the total but no source's share.
    private var bytesBySourceKey: [String: Int] = [:]

    /// Sentinel: until the first cache load, we don't know whether the
    /// directory is actually empty or whether we just haven't scanned
    /// yet. Toggled inside `ensureCacheLoaded()`.
    private var cacheLoaded: Bool = false

    public init(
        directory: URL,
        fileManager: FileManager = .default,
        config: Config = .default
    ) {
        self.directory = directory
        self.fileManager = fileManager
        self.config = config
        quarantined = BufferQuarantine(
            directory: directory.appendingPathComponent("quarantine", isDirectory: true),
            fileManager: fileManager,
            maxBatches: config.maxQuarantinedBatches,
            maxBytes: config.maxQuarantinedBytes,
            retention: config.quarantineRetention
        )
        let enc = JSONEncoder()
        enc.dateEncodingStrategy = .iso8601
        self.encoder = enc
        let dec = JSONDecoder()
        dec.dateDecodingStrategy = .iso8601
        self.decoder = dec
        try? fileManager.createDirectory(
            at: directory, withIntermediateDirectories: true
        )
        // Self-heal pass: upgrade any batch files (and the directory
        // itself) that carry a weaker protection class than the store's
        // policy. See `ProtectedStore.offlineBuffer` for the class choice.
        ProtectedStore.offlineBuffer.applyProtection(
            toContentsOf: directory, fileManager: fileManager
        )
        ProtectedStore.offlineBuffer.applyBackupExclusion(
            to: directory, fileManager: fileManager
        )
    }

    // MARK: - Public API

    /// Permanently detach this actor from its directory. Pairing teardown
    /// calls this before any out-of-band wipe or replacement buffer is made.
    public nonisolated func invalidate() {
        lifetime.invalidate()
    }

    /// Persist a batch to disk, or throw `BufferFull` without writing
    /// anything when it does not fit its source's share or the buffer's
    /// limit. Never removes a queued batch to make room.
    public func enqueue(_ batch: Batch) throws {
        try lifetime.withActive {
            try ProtectedStore.offlineBuffer.requireBackupExclusion(
                to: directory, fileManager: fileManager
            )
            ensureCacheLoaded()
            let data = try encoder.encode(batch)
            let key = Batch.sourceKey(fromId: batch.id)
            // A batch queued again under its id replaces its file in place
            // and keeps its position.
            if let queued = urlsById[batch.id] {
                let size = (try? sizeOf(queued)) ?? 0
                guard totalBytes - size + data.count <= config.maxSizeBytes else {
                    throw BufferFull(sourceId: batch.sourceId)
                }
                try data.write(to: queued, options: ProtectedStore.offlineBuffer.writingOptions)
                totalBytes += data.count - size
                bytesBySourceKey[key, default: 0] += data.count - size
                return
            }
            guard admits(bytes: data.count, key: key) else {
                throw BufferFull(sourceId: batch.sourceId)
            }

            let sequence = lastSequence + 1
            let url = directory.appendingPathComponent(QueuedBatchFile.name(sequence: sequence, id: batch.id))
            try data.write(to: url, options: ProtectedStore.offlineBuffer.writingOptions)
            lastSequence = sequence
            fileURLs.append(url)
            urlsById[batch.id] = url
            totalBytes += data.count
            bytesBySourceKey[key, default: 0] += data.count
        }
    }

    /// Whether `sourceId` can queue more right now: it is under its share and
    /// the buffer under its limit. The collector asks before reading a page,
    /// so a page it cannot keep is not read at all.
    public func hasRoom(forSourceId sourceId: String) throws -> Bool {
        try lifetime.withActive {
            ensureCacheLoaded()
            let key = Batch.sourceKey(for: sourceId)
            return totalBytes < config.maxSizeBytes
                && bytesBySourceKey[key, default: 0] < config.maxSourceShareBytes
        }
    }

    /// Bytes currently queued for `sourceId`.
    public func queuedBytes(forSourceId sourceId: String) throws -> Int {
        try lifetime.withActive {
            ensureCacheLoaded()
            return bytesBySourceKey[Batch.sourceKey(for: sourceId), default: 0]
        }
    }

    /// Read (but don't remove) the oldest batch. Used by the uploader
    /// which acknowledges via `remove(id:)` after a successful POST.
    public func peekOldest() throws -> Batch? {
        try lifetime.withActive {
            ensureCacheLoaded()
            guard let url = fileURLs.first else { return nil }
            let data = try Data(contentsOf: url)
            return try decoder.decode(Batch.self, from: data)
        }
    }

    /// List all queued batch ids in FIFO order. The uploader uses this to
    /// iterate past an individual failed batch without reloading the same
    /// file over and over (which would happen with `peekOldest` alone).
    public func listIds() throws -> [String] {
        try lifetime.withActive {
            ensureCacheLoaded()
            return fileURLs.map(QueuedBatchFile.batchId(of:))
        }
    }

    /// Load a batch by id, if it still exists.
    public func load(id: String) throws -> Batch? {
        try lifetime.withActive {
            ensureCacheLoaded()
            let url = fileURL(for: id)
            do {
                let data = try Data(contentsOf: url)
                return try decoder.decode(Batch.self, from: data)
            } catch let error as CocoaError where error.code == .fileReadNoSuchFile {
                // Read directly instead of checking `fileExists` first:
                // another owner can remove the file between those operations.
                pruneMissingFile(url, id: id)
                return nil
            }
        }
    }

    /// Delete a batch by id. Called by the uploader after the gateway
    /// confirms ingestion.
    public func remove(id: String) throws {
        try lifetime.withActive {
            ensureCacheLoaded()
            let url = fileURL(for: id)
            let size = (try? sizeOf(url)) ?? 0
            // Clear failure history only once the file is actually gone. A
            // missing file counts as gone and also heals the cached health.
            do {
                try fileManager.removeItem(at: url)
            } catch let error as CocoaError
                where error.code == .fileNoSuchFile || error.code == .fileReadNoSuchFile {
                pruneMissingFile(url, id: id)
                return
            }
            dropFromQueue(url, id: id)
            totalBytes = max(0, totalBytes - size)
            releaseShare(bytes: size, id: id)
            forgetFailures(id: id)
        }
    }

    public func count() throws -> Int {
        try lifetime.withActive {
            ensureCacheLoaded()
            return fileURLs.count
        }
    }

    public func totalSizeBytes() throws -> Int {
        try lifetime.withActive {
            ensureCacheLoaded()
            return totalBytes
        }
    }

    /// True when the buffer has crossed the warning threshold.
    public func isPressure() throws -> Bool {
        try lifetime.withActive {
            ensureCacheLoaded()
            return totalBytes >= config.warningSizeBytes
        }
    }

    /// Age (seconds since creation) of the oldest undrained batch, or nil
    /// if the buffer is empty. Used by `BackgroundTaskCoordinator` to
    /// decide whether to submit an "as soon as possible" drain when the
    /// app backgrounds with stale data still pending.
    ///
    /// Relies on the batch id's timestamp prefix (`YYYYMMDDHHMMSSmmm-`) —
    /// avoids a filesystem stat per file, which would read the whole
    /// buffer directory every wake-up.
    public func oldestBatchAge() throws -> TimeInterval? {
        try lifetime.withActive {
            ensureCacheLoaded()
            guard let url = fileURLs.first else { return nil }
            return age(ofBatchId: QueuedBatchFile.batchId(of: url))
        }
    }

    // MARK: - Quarantine

    /// Record one permanent (non-retryable) delivery failure against `id`.
    ///
    /// Returns true when that failure was the batch's last: it has now been
    /// moved into `quarantine/` and no longer appears in the FIFO, so the
    /// caller should stop counting it as pending. Returns false while the
    /// batch is still within its retry budget, and when it has run out but
    /// the quarantine is full — either way it stays queued and the next
    /// drain tries it again.
    ///
    /// Call this ONLY for failures that repeating cannot fix. A network
    /// error, a 5xx, or a 403 awaiting a scope grant are all states the
    /// world can resolve on its own; feeding them here would delete data
    /// over a long outage.
    @discardableResult
    public func recordPermanentFailure(id: String) throws -> Bool {
        try lifetime.withActive {
            ensureCacheLoaded()
            // A batch that is no longer queued has nothing to quarantine, and
            // keeping a count against its id would leave a ghost entry behind.
            guard fileManager.fileExists(atPath: fileURL(for: id).path) else {
                forgetFailures(id: id)
                return false
            }
            let now = Date()
            var run = permanentFailures[id] ?? FailureRun(attempts: 0, firstAt: now)
            run.attempts += 1
            permanentFailures[id] = run
            // Persisted before the move is attempted: a quarantine that throws
            // must still leave the count on disk, or the batch starts over.
            persistFailures()
            guard run.attempts >= config.quarantineAfterAttempts else { return false }
            guard now.timeIntervalSince(run.firstAt) >= config.quarantineGrace else { return false }
            return try quarantine(id: id)
        }
    }

    /// Number of batches set aside as undeliverable.
    public func quarantinedCount() throws -> Int {
        try lifetime.withActive {
            quarantined.retained().count
        }
    }

    struct HealthSnapshot: Equatable, Sendable {
        let bufferedBatches: Int
        let oldestBufferedAge: TimeInterval?
        let quarantinedBatches: Int
        /// Queued batches that ran out of retries but stay queued because
        /// the quarantine is full.
        var heldUndeliverableBatches = 0
    }

    /// Read every delivery-health value in one actor turn so UI state cannot
    /// combine observations from different buffer mutations.
    func healthSnapshot() throws -> HealthSnapshot {
        try lifetime.withActive {
            ensureCacheLoaded()
            let now = Date()
            return HealthSnapshot(
                bufferedBatches: fileURLs.count,
                oldestBufferedAge: fileURLs.first.flatMap { age(ofBatchId: QueuedBatchFile.batchId(of: $0)) },
                quarantinedBatches: quarantined.retained().count,
                heldUndeliverableBatches: permanentFailures.values.count(where: { isExhausted($0, now: now) })
            )
        }
    }

    /// Delete every quarantined batch. The user's acknowledgement that the
    /// undelivered data is not coming back — nothing else removes these.
    /// Returns how many were deleted.
    @discardableResult
    public func discardQuarantined() throws -> Int {
        try lifetime.withActive {
            // Counts what actually went. Reporting the attempt count would
            // clear the notice only for the next refresh to raise it again.
            quarantined.discardAll()
        }
    }

    // MARK: - Internals

    /// Move a batch out of the FIFO into `quarantine/` when the quarantine
    /// has room for it. Returns false, leaving the batch queued with its
    /// failure run, when it does not: nothing set aside is deleted to make
    /// room.
    private func quarantine(id: String) throws -> Bool {
        let source = fileURL(for: id)
        let size = (try? sizeOf(source)) ?? 0
        guard quarantined.hasRoom(forBytes: size) else { return false }
        try quarantined.setAside(source)
        dropFromQueue(source, id: id)
        totalBytes = max(0, totalBytes - size)
        releaseShare(bytes: size, id: id)
        forgetFailures(id: id)
        return true
    }

    /// Whether a batch's failure run has spent its retry budget.
    private func isExhausted(_ run: FailureRun, now: Date) -> Bool {
        run.attempts >= config.quarantineAfterAttempts
            && now.timeIntervalSince(run.firstAt) >= config.quarantineGrace
    }

    /// The admission rule: within the total, and within the source's share
    /// unless the source has nothing queued at all.
    private func admits(bytes: Int, key: String) -> Bool {
        guard totalBytes + bytes <= config.maxSizeBytes else { return false }
        let queued = bytesBySourceKey[key, default: 0]
        return queued == 0 || queued + bytes <= config.maxSourceShareBytes
    }

    private func releaseShare(bytes: Int, id: String) {
        let key = Batch.sourceKey(fromId: id)
        let left = bytesBySourceKey[key, default: 0] - bytes
        bytesBySourceKey[key] = left > 0 ? left : nil
    }

    private func recountShares() {
        bytesBySourceKey = fileURLs.reduce(into: [:]) { shares, url in
            let key = Batch.sourceKey(fromId: QueuedBatchFile.batchId(of: url))
            shares[key, default: 0] += (try? sizeOf(url)) ?? 0
        }
    }

    /// When a batch was made, from its id's timestamp prefix
    /// ("yyyyMMdd'T'HHmmssSSS-<8-hex>" → the first 18 chars). Matches
    /// `Batch.makeId` — keep them in lockstep.
    private func created(batchId id: String) -> Date? {
        guard id.count >= 18 else { return nil }
        return Self.idFormatter.date(from: String(id.prefix(18)))
    }

    private func age(ofBatchId id: String) -> TimeInterval? {
        created(batchId: id).map { Date().timeIntervalSince($0) }
    }

    private static let idFormatter: DateFormatter = {
        let formatter = DateFormatter()
        formatter.dateFormat = "yyyyMMdd'T'HHmmssSSS"
        formatter.timeZone = TimeZone(identifier: "UTC")
        formatter.locale = Locale(identifier: "en_US_POSIX")
        return formatter
    }()

    private func forgetFailures(id: String) {
        guard permanentFailures.removeValue(forKey: id) != nil else { return }
        persistFailures()
    }

    /// Sidecar holding `permanentFailures`. Deliberately not a `.json`
    /// file: the FIFO scan claims every `.json` in this directory, so a
    /// sidecar with that extension would be read back as a batch.
    private func attemptsFileURL() -> URL {
        directory.appendingPathComponent("delivery-attempts.state")
    }

    private func persistFailures() {
        let url = attemptsFileURL()
        guard !permanentFailures.isEmpty else {
            try? fileManager.removeItem(at: url)
            return
        }
        guard let data = try? JSONEncoder().encode(permanentFailures) else { return }
        guard (try? ProtectedStore.offlineBuffer.requireBackupExclusion(
            to: directory, fileManager: fileManager
        )) != nil else { return }
        try? data.write(to: url, options: ProtectedStore.offlineBuffer.writingOptions)
    }

    private func loadFailures() {
        // An unreadable or unrecognised sidecar costs a retry budget, not
        // data — every batch simply starts its run over.
        guard let data = try? Data(contentsOf: attemptsFileURL()),
              let decoded = try? JSONDecoder().decode([String: FailureRun].self, from: data) else {
            permanentFailures = [:]
            return
        }
        // Drop counts for batches that are no longer queued — a delivered or
        // quarantined batch must not hand its failure history to a future id.
        let queued = Set(fileURLs.map(QueuedBatchFile.batchId(of:)))
        permanentFailures = decoded.filter { queued.contains($0.key) }
    }

    /// The queued file of batch `id`; for one not queued, where a file
    /// from a build without sequences would be.
    private func fileURL(for id: String) -> URL {
        urlsById[id] ?? directory.appendingPathComponent("\(id).json")
    }

    private func dropFromQueue(_ url: URL, id: String) {
        fileURLs.removeAll { $0 == url }
        if urlsById[id] == url { urlsById[id] = nil }
    }

    /// Reconcile an entry another owner removed from disk. Normal app
    /// operation has one pairing-scoped buffer actor, but this also heals a
    /// cache created by an interrupted ownership handoff.
    private func pruneMissingFile(_ url: URL, id: String) {
        if fileURLs.contains(url) {
            dropFromQueue(url, id: id)
            totalBytes = fileURLs.reduce(0) { total, fileURL in
                total + ((try? sizeOf(fileURL)) ?? 0)
            }
            recountShares()
        }
        forgetFailures(id: id)
    }

    /// Lazy rehydrate from disk. Called by every public method on the
    /// first hit after init (or after explicit invalidation). Subsequent
    /// calls are O(1).
    private func ensureCacheLoaded() {
        if cacheLoaded { return }
        let contents = (try? fileManager.contentsOfDirectory(
            at: directory, includingPropertiesForKeys: [.fileSizeKey]
        )) ?? []
        // Built from `directory` rather than taken from the listing, which
        // can spell the same folder through a resolved symlink
        // (`/private/var/…`): every later lookup compares against
        // `fileURL(for:)`.
        let names = contents
            .filter { $0.pathExtension == "json" }
            .map(\.lastPathComponent)
            .sorted(by: QueuedBatchFile.precedes)
        fileURLs = names.map { directory.appendingPathComponent($0) }
        urlsById = Dictionary(
            fileURLs.map { (QueuedBatchFile.batchId(of: $0), $0) },
            uniquingKeysWith: { _, later in later }
        )
        lastSequence = names.compactMap { QueuedBatchFile.parse($0).sequence }.max() ?? 0
        totalBytes = 0
        bytesBySourceKey = [:]
        for url in fileURLs {
            let size = (try? sizeOf(url)) ?? 0
            totalBytes += size
            bytesBySourceKey[Batch.sourceKey(fromId: QueuedBatchFile.batchId(of: url)), default: 0] += size
        }
        cacheLoaded = true
        // After `fileURLs`, which it is pruned against.
        loadFailures()
    }

    private func sizeOf(_ url: URL) throws -> Int {
        let values = try url.resourceValues(forKeys: [.fileSizeKey])
        return values.fileSize ?? 0
    }
}

extension OfflineBuffer {
    /// What one source has read and not delivered.
    public struct SourceBacklog: Equatable, Sendable {
        public let count: Int
        public let oldestAt: Date?
        /// Batches given up on are kept aside, out of the queue.
        public let hasSetAside: Bool

        public var isEmpty: Bool {
            count < 1
        }
    }

    public func backlog(forSourceId sourceId: String) throws -> SourceBacklog {
        try lifetime.withActive {
            ensureCacheLoaded()
            let queued = fileURLs.filter { mayBelong($0, to: sourceId) }
            return SourceBacklog(
                count: queued.count,
                oldestAt: queued.compactMap { created(batchId: QueuedBatchFile.batchId(of: $0)) }.min(),
                hasSetAside: quarantined.retained().contains { mayBelong($0.url, to: sourceId) }
            )
        }
    }

    /// Whether a batch file is `sourceId`'s. An id without a source key says
    /// nothing, so the batch is asked; one that cannot be read may be anyone's.
    private func mayBelong(_ url: URL, to sourceId: String) -> Bool {
        let key = Batch.sourceKey(fromId: QueuedBatchFile.batchId(of: url))
        if !key.isEmpty { return key == Batch.sourceKey(for: sourceId) }
        guard let data = try? Data(contentsOf: url),
              let batch = try? decoder.decode(Batch.self, from: data) else { return true }
        return batch.sourceId == sourceId
    }
}
