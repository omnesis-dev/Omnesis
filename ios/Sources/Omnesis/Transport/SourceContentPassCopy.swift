// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// What a source's page says about reading its pictures or PDFs alone, in the
/// iPhone and Mac apps.
extension SourceContentPass {
    /// What is being read, or was.
    public var title: String {
        guard whole, state.underway else { return PictureCopy.only(content) }
        return switch content {
        case .pictures: String(localized: "Reading everything again for pictures")
        case .pdfs: String(localized: "Reading everything again for PDFs")
        }
    }

    /// How far it has got, then what to know beside that. `paused` is whether
    /// the source is.
    public func lines(paused: Bool) -> [String] {
        if state == .failed {
            return [
                PictureCopy.stoppedEarly(reason),
                reason == nil ? nil : PictureCopy.fetchedKept(content),
                retryable > 0 ? couldNotFetch : nil,
                gone > 0 ? noLongerAvailable : nil,
            ].compactMap(\.self)
        }
        let progress = if paused {
            PictureCopy.sourcePaused
        } else if state == .waiting {
            PictureCopy.waitingToStart
        } else {
            String(localized: "\(seen.formatted()) checked, \(added.formatted()) added")
        }
        return whole ? [progress, PictureCopy.wholeSourceUnderWay] : [progress]
    }

    private var couldNotFetch: String {
        switch content {
        case .pictures: PictureCopy.couldNotFetch(retryable)
        case .pdfs where retryable == 1: String(localized: "1 PDF could not be fetched.")
        case .pdfs: String(localized: "\(retryable.formatted()) PDFs could not be fetched.")
        }
    }

    private var noLongerAvailable: String {
        switch content {
        case .pictures: PictureCopy.noLongerAvailable(gone)
        case .pdfs where gone == 1: String(localized: "1 PDF is no longer available.")
        case .pdfs: String(localized: "\(gone.formatted()) PDFs are no longer available.")
        }
    }

    /// What its button says; nil while a source is read as a whole.
    public var buttonTitle: String? {
        canStop ? PictureCopy.stop : state == .failed ? PictureCopy.tryAgain : nil
    }

    /// The button as it is read aloud, away from its row.
    public func buttonLabel(source: String) -> String {
        let name = PictureCopy.only(content)
        return canStop
            ? String(localized: "Stop “\(name)” for \(source)")
            : String(localized: "Try “\(name)” again for \(source)")
    }
}
