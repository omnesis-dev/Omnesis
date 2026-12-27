// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// Free space on the volume that holds a directory, for code copies the owner is waiting on.
public enum DesktopVolumeCapacity {
    /// Bytes available on the volume holding the directory, or nil when the volume does not say.
    public typealias Probe = @Sendable (URL) throws -> Int64?

    /// What macOS reports for important usage: free space plus what it can purge on demand.
    public static let important: Probe = { directory in
        let values = try directory.resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey, .volumeAvailableCapacityKey])
        return capacity(important: values.volumeAvailableCapacityForImportantUsage, free: values.volumeAvailableCapacity)
    }

    /// macOS can report zero for important usage even on a volume with free blocks.
    static func capacity(important: Int64?, free: Int?) -> Int64? {
        if let important, important != 0 { return important }
        return free.map { Int64($0) }
    }
}
