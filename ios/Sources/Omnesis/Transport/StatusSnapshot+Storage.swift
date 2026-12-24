// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

extension StatusSnapshot {
    public struct StoragePressure: Decodable, Sendable {
        /// `normal`, `warning`, `blocked` or `unknown`.
        public let state: String
    }

    public struct ReleaseCheck: Decodable, Sendable {
        public let latestVersion: String?
        public let updateAvailable: Bool?
    }

    /// What the "on disk" stat shows: the gateway's whole footprint, or the
    /// main database alone from a gateway that does not report one.
    public var onDiskBytes: Int64? {
        diskUsage?.totalBytes ?? dbSizeBytes
    }
}
