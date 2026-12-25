// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// Free space on the volume that holds a directory, for code copies the owner is waiting on.
public enum DesktopVolumeCapacity {
    /// Bytes available on the volume holding the directory, or nil when the volume does not say.
    public typealias Probe = @Sendable (URL) throws -> Int64?

    /// What macOS reports for important usage: free space plus what it can purge on demand.
    public static let important: Probe = { directory in
        try directory.resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey])
            .volumeAvailableCapacityForImportantUsage
    }
}
