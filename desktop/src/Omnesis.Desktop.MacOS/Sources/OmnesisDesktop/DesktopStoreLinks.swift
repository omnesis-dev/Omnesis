// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// Where people get the Omnesis phone apps: the public store listings, never a test track.
/// The browser extension's store link comes from the web source's descriptor instead.
enum DesktopStoreLinks {
    static let iPhone = URL(string: "https://apps.apple.com/app/id6766870157")!
    static let android = URL(string: "https://play.google.com/store/apps/details?id=dev.omnesis.android")!
}
