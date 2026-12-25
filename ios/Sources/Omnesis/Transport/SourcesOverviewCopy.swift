// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// The words the Sources page opens with. Each reads its translation from
/// `Localizable.xcstrings`, keyed by the English text.
enum SourcesOverviewCopy {
    static var upToDate: String {
        String(localized: "Up to date")
    }

    static func indexing(_ percent: Int) -> String {
        String(format: NSLocalizedString("Indexing %lld%%", comment: ""), percent)
    }

    static var indexerOff: String {
        String(localized: "Indexer off")
    }

    /// The label under a number of sources.
    static func sources(_ count: Int) -> String {
        count == 1 ? String(localized: "source") : String(localized: "sources")
    }

    /// The label under a number of documents.
    static func documents(_ count: Int) -> String {
        count == 1 ? String(localized: "document") : String(localized: "documents")
    }

    static var onDisk: String {
        String(localized: "on disk")
    }
}
