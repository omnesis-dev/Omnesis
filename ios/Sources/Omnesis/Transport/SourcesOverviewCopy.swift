// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// How indexing and the work on pictures are doing, as the Sources page says it.
enum SourcesOverviewStatus: Equatable {
    case off
    case indexing(Int)
    /// Every text is indexed, and the pictures are not done.
    case pictures(PictureActivity)
    case upToDate

    init(index: IndexStats?, status: StatusSnapshot?) {
        guard let index, index.enabled, index.state != "disabled" else {
            self = .off
            return
        }
        // A document is "done" once the indexer has reached a terminal state
        // for it: indexed, or terminally errored (an un-embeddable/unreachable
        // doc). Folding the errored docs into completion lets this reach
        // 100% and "Up to date" once the indexer has caught up, instead of
        // stalling a hair under it forever on the handful it can never embed.
        let done = (index.totalIndexed ?? 0) + (index.totalIndexErrors ?? 0)
        let total = status?.documents.total ?? 0
        if done < total || done <= 0 {
            self = .indexing(min(max(Int(Double(done) / Double(max(total, 1)) * 100), 0), 100))
        } else if let pictures = PictureActivity(imageSearch: status?.imageSearch, imageCaptions: status?.imageCaptions) {
            self = .pictures(pictures)
        } else {
            self = .upToDate
        }
    }

    var text: String {
        switch self {
        case .off: SourcesOverviewCopy.indexerOff
        case .indexing(let percent): SourcesOverviewCopy.indexing(percent)
        case .pictures(let activity): activity.headline
        case .upToDate: SourcesOverviewCopy.upToDate
        }
    }
}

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
