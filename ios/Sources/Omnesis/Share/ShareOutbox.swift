// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Darwin
import Foundation

/// Only routing metadata and receipts survive acknowledgement. The original
/// upload body is never reconstructed on retry, so its ID and bytes are stable.
struct ShareOutbox: Sendable {
    struct Entry: Codable, Equatable, Identifiable, Sendable {
        let id: String
        let owner: NotePairingOwner
        let created: Date
        let boundary: String
        var count: Int
        // The body is immutable. A missing or older policy cannot silently
        // replay a file that the current share sheet would refuse.
        var filePolicy: Int? = 1
        var appendTo: String?
        var recovered: Bool?
        var canSaveAsNew: Bool {
            pending && refusal == 409 && appendTo != nil && filePolicy == 1
        }

        var noteId: String {
            appendTo ?? id
        }

        var status: String?
        var refusal: Int?

        var pending: Bool {
            status == nil
        }

        static func history(id: String) -> Self? {
            guard let owner = try? ShareAccess.current?.read().shareOwner,
                  UUID(uuidString: id) != nil else { return nil }
            return Self(id: id, owner: owner, created: Date(), boundary: "", count: 0, status: "ready")
        }
    }

    static let maxPending = 16
    static let lifetime: TimeInterval = 7 * 86400
    let root: URL
    private var files: FileManager {
        FileManager.default
    }

    init(root: URL) throws {
        var directory = root
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try directory.setResourceValues(values)
        #if os(iOS)
        try FileManager.default.setAttributes(
            [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication],
            ofItemAtPath: directory.path
        )
        #endif
        self.root = directory
    }

    private func locked<Result>(_ operation: () throws -> Result) throws -> Result {
        let file = open(root.path, O_RDONLY)
        guard file >= 0 else { throw ShareError.unavailable }
        defer { close(file) }
        guard flock(file, LOCK_EX) == 0 else { throw ShareError.unavailable }
        defer { flock(file, LOCK_UN) }
        return try operation()
    }

    private func directory(_ id: String) -> URL {
        root.appendingPathComponent(id, isDirectory: true)
    }

    private func read(_ id: String) throws -> Entry {
        guard UUID(uuidString: id) != nil else { throw ShareError.unsupported }
        let url = directory(id).appendingPathComponent("entry.json")
        let record = try JSONDecoder().decode(Entry.self, from: Data(contentsOf: url))
        guard record.id == id, UUID(uuidString: record.boundary) != nil else { throw ShareError.unsupported }
        return record
    }

    private func entries(now: Date) throws -> [Entry] {
        let urls = try files.contentsOfDirectory(at: root, includingPropertiesForKeys: [.creationDateKey])
        return try urls.compactMap { url -> Entry? in
            let key = url.lastPathComponent
            guard UUID(uuidString: key) != nil, let row = try? read(key) else {
                if key.hasPrefix("staging-") || UUID(uuidString: key) != nil,
                   let created = try? url.resourceValues(forKeys: [.creationDateKey]).creationDate,
                   now.timeIntervalSince(created) > 86400 {
                    try files.removeItem(at: url)
                }
                return nil
            }
            if now.timeIntervalSince(row.created) >= Self.lifetime {
                try files.removeItem(at: url)
                return nil
            }
            let obsolete = row.recovered == true ? "upload" : "new-note"
            try? files.removeItem(at: directory(key).appendingPathComponent(obsolete))
            if !row.pending { try? files.removeItem(at: body(for: row)) }
            return row
        }
    }

    func list(for owner: NotePairingOwner, now: Date = Date()) throws -> [Entry] {
        try locked { try entries(now: now).filter { $0.owner == owner }.sorted { $0.created > $1.created } }
    }

    func body(for entry: Entry) -> URL {
        directory(entry.id).appendingPathComponent(entry.recovered == true ? "new-note" : "upload")
    }

    static func recentTargets(_ records: [Entry], adding count: Int) -> [Entry] {
        let delivered = records.filter { !$0.pending }
        var totals: [String: Int] = [:]
        for record in delivered {
            totals[record.noteId, default: 0] += record.count
        }
        return delivered.compactMap { record -> Entry? in
            guard record.appendTo == nil, let total = totals[record.id], total + count <= ShareCapture.maxItems else { return nil }
            var target = record
            target.count = total
            return target
        }
    }

    func enqueue(_ capture: ShareCapture, owner: NotePairingOwner, now: Date = Date()) throws -> Entry {
        let entry = Entry(
            id: capture.id,
            owner: owner,
            created: now,
            boundary: UUID().uuidString,
            count: capture.items.count,
            appendTo: capture.appendTo
        )
        let temporary = directory("staging-" + UUID().uuidString)
        try files.createDirectory(at: temporary, withIntermediateDirectories: false)
        defer { try? files.removeItem(at: temporary) }
        try capture.write(to: temporary.appendingPathComponent("upload"), boundary: entry.boundary)
        try JSONEncoder().encode(entry).write(to: temporary.appendingPathComponent("entry.json"))
        return try locked {
            let all = try entries(now: now)
            guard !all.contains(where: { $0.id == capture.id }) else { throw ShareError.duplicate }
            let waiting = all.filter { $0.pending && $0.owner == owner }
            guard waiting.count < Self.maxPending else { throw ShareError.full }
            try files.moveItem(at: temporary, to: directory(entry.id))
            return entry
        }
    }

    /// A failed or late delivery cannot restore a deleted row or roll back a
    /// successful acknowledgement, even if the app and extension race.
    func update(_ entry: Entry, receipt: ShareReceipt? = nil, refusal: Int? = nil) throws {
        try locked {
            var row = try read(entry.id)
            guard row.owner == entry.owner, row.boundary == entry.boundary, row.noteId == entry.noteId, row.pending else { return }
            if let receipt {
                guard receipt.id == row.noteId else { throw ShareError.invalidResponse }
                row.status = receipt.status
            }
            row.refusal = refusal
            try JSONEncoder().encode(row).write(to: directory(entry.id).appendingPathComponent("entry.json"), options: .atomic)
            if !row.pending { try files.removeItem(at: body(for: row)) }
        }
    }

    /// Explicit recovery from a refused append. Keep the operation ID, so a
    /// simultaneous successful append prevents creation of a duplicate note.
    /// Swap the metadata pointer only after the new file is durable.
    func saveAsNew(_ entry: Entry) throws -> Entry {
        guard entry.canSaveAsNew, UUID(uuidString: entry.id) != nil else { throw ShareError.unsupported }
        let upload = body(for: entry)
        let folder = directory(entry.id)
        let temporary = folder.appendingPathComponent(UUID().uuidString)
        defer { try? files.removeItem(at: temporary) }
        try rewriteAppend(upload, to: temporary, entry: entry)
        return try locked {
            var current = try read(entry.id)
            guard current == entry else { throw ShareError.ownerChanged }
            current.recovered = true
            current.appendTo = nil
            current.refusal = nil
            let target = body(for: current)
            try? files.removeItem(at: target)
            try files.moveItem(at: temporary, to: target)
            try JSONEncoder().encode(current).write(to: folder.appendingPathComponent("entry.json"), options: .atomic)
            try? files.removeItem(at: upload)
            return current
        }
    }

    private func rewriteAppend(_ upload: URL, to target: URL, entry: Entry) throws {
        let data = try Data(contentsOf: upload, options: .alwaysMapped)
        let marker = Data("\r\n--\(entry.boundary)".utf8)
        guard let start = data.range(of: Data("\r\n\r\n".utf8))?.upperBound,
              let end = data.range(of: marker, in: start ..< data.endIndex)?.lowerBound,
              var json = try JSONSerialization.jsonObject(with: data[start ..< end]) as? [String: Any],
              json["id"] as? String == entry.id, json.removeValue(forKey: "appendTo") as? String == entry.appendTo
        else { throw ShareError.unsupported }
        try data[..<start].write(to: target, options: .withoutOverwriting)
        let output = try FileHandle(forWritingTo: target)
        defer { try? output.close() }
        try output.seekToEnd()
        try output.write(contentsOf: JSONSerialization.data(withJSONObject: json))
        try output.write(contentsOf: data[end...])
        try output.synchronize()
    }

    func remove(_ entry: Entry) throws {
        try locked {
            let row = try read(entry.id)
            guard row == entry else { throw ShareError.ownerChanged }
            try files.removeItem(at: directory(entry.id))
        }
    }
}
