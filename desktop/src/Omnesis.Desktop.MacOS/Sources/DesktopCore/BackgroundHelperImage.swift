// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Darwin
import Foundation

/// Finder can replace the app while the login item is still running. The old process
/// can no longer authenticate against the code at its launch path. Only the helper
/// itself uses this observation, and only to request its own normal shutdown.
struct DesktopBackgroundHelperImage: Sendable {
    private struct Identity: Equatable, Sendable {
        let device: dev_t
        let inode: ino_t

        init?(_ url: URL) {
            var value = stat()
            guard lstat(url.path, &value) == 0, value.st_mode & S_IFMT == S_IFREG,
                  value.st_mode & 0o111 != 0 else { return nil }
            device = value.st_dev
            inode = value.st_ino
        }
    }

    private let executable: URL
    private let original: Identity

    init?(_ executable: URL) {
        guard let identity = Identity(executable),
              let canonical = try? DesktopCanonicalPath.resolve(executable.path) else { return nil }
        self.executable = URL(fileURLWithPath: canonical)
        original = identity
    }

    var replaced: Bool {
        // A move or deletion alone leaves the path empty. The application presenter
        // handles those cases, including Trash and ordinary moves, independently.
        guard let current = Identity(executable), current != original,
              (try? DesktopCanonicalPath.resolve(executable.path)) == executable.path else { return false }
        return true
    }
}
