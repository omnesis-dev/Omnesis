// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// The last `sync.status` payload this phone published for each of its own
/// sources.
///
/// The device socket drops an event sent while it is not connected, and the
/// gateway keeps a device's last reported state until that device reports
/// again. A pass that ends during a reconnect would therefore stay `syncing`
/// on the gateway. Sending these again on every connect corrects that: each
/// is the phone's current knowledge of its source, so repeating it is
/// harmless when it already arrived.
struct LocalSyncStatusLedger {
    private var latest: [String: [String: JSONValue]] = [:]

    mutating func record(_ payload: [String: JSONValue], sourceId: String) {
        latest[sourceId] = payload
    }

    /// The payloads to send again, in a stable order.
    var replay: [[String: JSONValue]] {
        latest.keys.sorted().compactMap { latest[$0] }
    }
}
