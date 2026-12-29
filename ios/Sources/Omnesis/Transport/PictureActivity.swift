// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// The work on pictures under way on the gateway, from what `GET /status` says
/// of image search and image descriptions. Reading comes before describing.
public struct PictureActivity: Equatable, Sendable {
    public enum Work: Sendable {
        case reading
        case describing
    }

    public let work: Work
    /// How much of it is done, from 0 to 100.
    public let percent: Int

    public init(work: Work, percent: Int) {
        self.work = work
        self.percent = percent
    }

    /// Nil while both are finished, off, or unable to run.
    public init?(imageSearch: ImageSearchStatus?, imageCaptions: ImageCaptionsStatus?) {
        if let imageSearch, imageSearch.state == .indexing {
            self.init(
                work: .reading,
                percent: Self.percent(imageSearch.embedded + imageSearch.failed, of: imageSearch.images)
            )
        } else if let imageCaptions, imageCaptions.state == .describing {
            self.init(work: .describing, percent: Self.percent(imageCaptions.done, of: imageCaptions.total))
        } else {
            return nil
        }
    }

    /// "Reading pictures 55%"
    public var headline: String {
        let format = switch work {
        case .reading: NSLocalizedString("Reading pictures %lld%%", comment: "")
        case .describing: NSLocalizedString("Describing pictures %lld%%", comment: "")
        }
        return String(format: format, percent)
    }

    /// Rounded down, so that 100 means that nothing is left.
    private static func percent(_ done: Int, of total: Int) -> Int {
        total > 0 ? min(max(done * 100 / total, 0), 100) : 0
    }
}
