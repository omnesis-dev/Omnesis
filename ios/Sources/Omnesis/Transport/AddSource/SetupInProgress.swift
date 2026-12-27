// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// Whether the person is in the middle of adding a source or signing in to
/// one again, for what would open itself over it: a sign-in that is covered or
/// closed halfway is lost.
@MainActor
enum SetupInProgress {
    static let flows = NSHashTable<AnyObject>.weakObjects()

    static var isAny: Bool {
        !flows.allObjects.isEmpty
    }

    static func begin(_ flow: AnyObject) {
        flows.add(flow)
    }

    static func end(_ flow: AnyObject) {
        flows.remove(flow)
    }
}
