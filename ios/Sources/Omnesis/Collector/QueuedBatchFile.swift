// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// The name of a queued batch's file in `OfflineBuffer`:
/// `<sequence>_<id>.json`, the sequence zero-padded to 20 digits so names
/// sort in queue order. Files queued by builds without sequences are named
/// `<id>.json` and carry no sequence.
enum QueuedBatchFile {
    private static let sequenceDigits = 20

    static func name(sequence: UInt64, id: String) -> String {
        "\(String(format: "%020llu", sequence))_\(id).json"
    }

    /// The sequence and batch id a file name carries. A file from a build
    /// without sequences has no sequence, and its whole stem is the id.
    static func parse(_ name: String) -> (sequence: UInt64?, id: String) {
        let stem = (name as NSString).deletingPathExtension
        guard let separator = stem.firstIndex(of: "_"),
              stem.distance(from: stem.startIndex, to: separator) == sequenceDigits,
              let sequence = UInt64(stem[..<separator]) else { return (nil, stem) }
        return (sequence, String(stem[stem.index(after: separator)...]))
    }

    static func batchId(of url: URL) -> String {
        parse(url.lastPathComponent).id
    }

    /// Queue order: files without a sequence first, in name order (their
    /// ids start with the time they were made, the order those builds
    /// used), then files by sequence.
    static func precedes(_ lhs: String, _ rhs: String) -> Bool {
        let left = parse(lhs).sequence
        let right = parse(rhs).sequence
        switch (left, right) {
        case (nil, nil): return lhs < rhs
        case (nil, _): return true
        case (_, nil): return false
        case (let left?, let right?): return left != right ? left < right : lhs < rhs
        }
    }
}
