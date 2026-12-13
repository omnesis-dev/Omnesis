// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import Foundation

/// Quits the app in a way that lets an asynchronous `applicationShouldTerminate` reply.
///
/// `NSApp.terminate` waits for a `.terminateLater` reply in a nested run loop. Main-actor tasks
/// run as jobs on the main dispatch queue, and a run loop never drains that queue from inside one
/// of its own jobs. Calling `terminate` from a main-actor task therefore blocks the very task that
/// would send the reply, and the process stays alive forever. A run-loop block runs outside the
/// main queue, so the nested loop can still run main-actor work.
public enum DesktopApplicationTermination {
    @MainActor public static func request() {
        schedule { NSApp.terminate(nil) }
    }

    /// Runs `body` on the main thread from the run loop rather than from the main dispatch queue.
    static func schedule(_ body: @escaping @MainActor () -> Void) {
        let main = CFRunLoopGetMain()
        CFRunLoopPerformBlock(main, CFRunLoopMode.commonModes.rawValue) { MainActor.assumeIsolated(body) }
        CFRunLoopWakeUp(main)
    }
}
