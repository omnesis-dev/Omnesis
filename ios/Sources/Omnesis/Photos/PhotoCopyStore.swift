// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// What became of one photo's small copy on the gateway.
public struct PhotoCopyRecord: Codable, Equatable, Sendable {
    public enum State: String, Codable, Sendable {
        /// The gateway has the copy.
        case sent
        /// The gateway has a copy made from the reduced picture this iPhone
        /// had at hand; a better one follows on an unmetered network.
        case sentReduced
        /// The gateway will not take this version of the photo.
        case refused
        /// The owner deleted the document for good. Never sent again.
        case deleted
        /// Could not be sent; tried again after `retryAt`.
        case deferred
    }

    public var state: State
    /// The photo's modification date in milliseconds, so an edited photo is
    /// recognised as another picture.
    public var version: Int64
    public var retryAt: Date?
    public var attempts: Int

    public init(state: State, version: Int64, retryAt: Date? = nil, attempts: Int = 0) {
        self.state = state
        self.version = version
        self.retryAt = retryAt
        self.attempts = attempts
    }

    public static func version(of modificationDate: Date) -> Int64 {
        Int64((modificationDate.timeIntervalSince1970 * 1000).rounded())
    }
}

/// Why copies are paused for every photo at once, and until when.
public struct PhotoCopyHold: Codable, Equatable, Sendable {
    public enum Reason: String, Codable, Sendable {
        /// The gateway asked for a pause.
        case busy
        /// The gateway is low on storage.
        case outOfSpace
        /// The gateway keeps no copies for this source.
        case notKept
    }

    public let reason: Reason
    public let until: Date
}

/// Remembers which photos the gateway holds a small copy of, across launches.
///
/// The record belongs to one `scope`: a pairing and a Photos access epoch.
/// Opening it under another scope starts from nothing, because another gateway
/// has none of the copies and a new epoch replays the library's documents.
/// `generation` marks each such start, so a pass that began before it can no
/// longer write what it learned.
///
/// The file sits beside the analyzed-asset index, under the same protection
/// class, and cannot be read while the iPhone is locked: `open` then throws,
/// and the pass is skipped rather than run against an empty record.
public actor PhotoCopyStore {
    public struct Snapshot: Equatable, Sendable {
        public let generation: Int
        /// Photos taken before this are the backlog: they wait for an
        /// unmetered network.
        public let backlogBefore: Date
        public let hold: PhotoCopyHold?
        public let records: [String: PhotoCopyRecord]
    }

    private struct Contents: Codable {
        var scope: String
        var backlogBefore: Date
        var hold: PhotoCopyHold?
        var records: [String: PhotoCopyRecord]
    }

    private let fileURL: URL
    private let fileManager: FileManager
    private let now: @Sendable () -> Date
    private var contents: Contents?
    private var generation = 0
    private var dirty = false

    public init(
        directory: URL = AnalyzedAssetStore.defaultDirectory(),
        fileManager: FileManager = .default,
        now: @escaping @Sendable () -> Date = Date.init
    ) {
        fileURL = directory.appendingPathComponent("photos-copies.json")
        self.fileManager = fileManager
        self.now = now
    }

    /// The record for `scope`, started afresh when the stored one belongs to
    /// another. Throws while the file exists and cannot be read.
    public func open(scope: String) throws -> Snapshot {
        if contents == nil { contents = try load() }
        if contents?.scope != scope {
            restart(scope: scope)
            try flush()
        }
        guard let contents else { throw CocoaError(.fileReadUnknown) }
        return Snapshot(
            generation: generation,
            backlogBefore: contents.backlogBefore,
            hold: contents.hold,
            records: contents.records
        )
    }

    /// Forget every copy: they were deleted from the gateway, or the
    /// gateway's stream is being sent again from the start.
    public func forgetAll() throws {
        let scope = try contents?.scope ?? load()?.scope
        guard let scope else { return }
        restart(scope: scope)
        try flush()
    }

    public func record(_ record: PhotoCopyRecord, for localIdentifier: String, generation: Int) {
        guard self.generation == generation, contents != nil else { return }
        contents?.records[localIdentifier] = record
        dirty = true
    }

    public func hold(_ hold: PhotoCopyHold?, generation: Int) {
        guard self.generation == generation, contents != nil else { return }
        contents?.hold = hold
        dirty = true
    }

    /// Lift a pause, so turning the setting on asks the gateway at once.
    public func releaseHold() throws {
        if contents == nil { contents = try load() }
        guard contents?.hold != nil else { return }
        contents?.hold = nil
        dirty = true
        try flush()
    }

    /// Write what changed. Called every few photos and at the end of a pass:
    /// what an interrupted pass did not write is sent once more.
    public func flush() throws {
        guard dirty, let contents else { return }
        let directory = fileURL.deletingLastPathComponent()
        let store = ProtectedStore.photosAssetIndex
        try fileManager.createDirectory(at: directory, withIntermediateDirectories: true)
        store.applyProtection(toContentsOf: directory, fileManager: fileManager)
        try store.requireBackupExclusion(to: directory, fileManager: fileManager)
        try JSONEncoder().encode(contents).write(to: fileURL, options: store.writingOptions)
        dirty = false
    }

    private func restart(scope: String) {
        contents = Contents(scope: scope, backlogBefore: now(), hold: nil, records: [:])
        generation += 1
        dirty = true
    }

    /// Nil when there is no usable record; a file that reads but does not
    /// decode is damage, and starting again only sends copies twice.
    private func load() throws -> Contents? {
        guard fileManager.fileExists(atPath: fileURL.path) else { return nil }
        let data = try Data(contentsOf: fileURL)
        return try? JSONDecoder().decode(Contents.self, from: data)
    }
}
