// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// The batches `OfflineBuffer` set aside as undeliverable, kept in
/// `quarantine/` inside the buffer's directory.
///
/// Each one is a page its source's cursor has already moved past, so none is
/// deleted to make room for another: `hasRoom(forBytes:)` refuses once the
/// count or byte limit is reached, and the buffer keeps the batch queued
/// instead. A batch leaves only when the user discards the set-aside data,
/// or once it has been set aside for `retention`.
struct BufferQuarantine {
    struct Entry {
        let url: URL
        let size: Int
        /// When the batch was set aside, or nil when that can't be read.
        let setAsideAt: Date?
    }

    let directory: URL
    let fileManager: FileManager
    let maxBatches: Int
    let maxBytes: Int
    let retention: TimeInterval

    /// The set-aside batches still within `retention`, after deleting those
    /// past it. A file whose set-aside time can't be read is kept.
    func retained(now: Date = Date()) -> [Entry] {
        entries().filter { entry in
            guard let setAsideAt = entry.setAsideAt,
                  now.timeIntervalSince(setAsideAt) >= retention else { return true }
            return (try? fileManager.removeItem(at: entry.url)) == nil
        }
    }

    /// Whether a batch of `size` bytes can be set aside. An empty quarantine
    /// takes one batch whatever its size, so an outsized batch can still be
    /// set aside and discarded.
    func hasRoom(forBytes size: Int) -> Bool {
        let held = retained()
        let bytes = held.reduce(0) { $0 + $1.size }
        return held.isEmpty || (held.count < maxBatches && bytes + size <= maxBytes)
    }

    /// Move a queued batch file in, keeping its name. Its retention runs
    /// from now, not from when the batch was made.
    func setAside(_ file: URL) throws {
        try fileManager.createDirectory(at: directory, withIntermediateDirectories: true)
        let destination = directory.appendingPathComponent(file.lastPathComponent)
        try? fileManager.removeItem(at: destination)
        try fileManager.moveItem(at: file, to: destination)
        try? fileManager.setAttributes([.modificationDate: Date()], ofItemAtPath: destination.path)
    }

    /// Delete every set-aside batch; returns how many went.
    func discardAll() -> Int {
        entries().count(where: { (try? fileManager.removeItem(at: $0.url)) != nil })
    }

    private func entries() -> [Entry] {
        let keys: [URLResourceKey] = [.fileSizeKey, .contentModificationDateKey]
        let contents = (try? fileManager.contentsOfDirectory(
            at: directory, includingPropertiesForKeys: keys
        )) ?? []
        return contents
            .filter { $0.pathExtension == "json" }
            .map { url in
                let values = try? url.resourceValues(forKeys: Set(keys))
                return Entry(url: url, size: values?.fileSize ?? 0, setAsideAt: values?.contentModificationDate)
            }
    }
}
