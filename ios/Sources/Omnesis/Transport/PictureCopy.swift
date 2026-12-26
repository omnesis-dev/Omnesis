// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

// The words for image descriptions and for fetching older pictures, shared by
// the iPhone and Mac apps. Android and the portal print the same sentences.

public enum PictureCopy {
    // MARK: Image descriptions

    public static var descriptionTitle: String {
        String(localized: "Image description")
    }

    public static var descriptionsTitle: String {
        String(localized: "Image descriptions")
    }

    public static func existingPictures(_ count: Int) -> String {
        String(localized: "You already have \(count.formatted()) pictures.")
    }

    public static var describeExisting: String {
        String(localized: "Describe existing pictures too")
    }

    public static var newPicturesOnly: String {
        String(localized: "Only pictures that arrived after you chose the model are described.")
    }

    /// Said before a model outside the gateway's machine is given the pictures.
    public static func remoteDescriber(_ recipient: String) -> String {
        String(localized: """
        \(recipient) will receive the small copy of each picture it describes, including phone photos and pictures \
        from messages, email and files, and a description of each picture is written. Originals are not sent.
        """)
    }

    public static var describeAgain: String {
        String(localized: "Describe all again")
    }

    public static var describeAgainTitle: String {
        String(localized: "Describe all pictures again?")
    }

    public static var describeAgainMessage: String {
        String(localized: """
        The model reads every picture again and writes a new description. With many pictures this can take long, \
        and a paid model costs again.
        """)
    }

    public static func couldNotDescribe(_ count: Int) -> String {
        String(localized: "The model could not describe \(count.formatted()) pictures.")
    }

    /// Said where the small copies are deleted.
    public static var descriptionsStay: String {
        String(localized: "Descriptions already written for these photos stay.")
    }

    // MARK: Older pictures

    public static var olderTitle: String {
        String(localized: "Older pictures")
    }

    public static var olderIntroduction: String {
        String(localized: "New pictures are covered. Pictures from before need to be fetched again from each source.")
    }

    public static var includeOlder: String {
        String(localized: "Include older pictures")
    }

    public static var wholeSource: String {
        String(localized: "The whole source is read again, which can take long.")
    }

    public static var mayMissExpired: String {
        String(localized: "Pictures that have expired at the source can no longer be fetched.")
    }

    public static var nothingDeleted: String {
        String(localized: "Nothing is deleted. What can no longer be fetched keeps what Omnesis already read from it.")
    }

    public static var phonesCatchUp: String {
        String(localized: """
        Phone photos catch up by themselves once “Find photos by what they show” is on, on that phone.
        """)
    }

    public static var stop: String {
        String(localized: "Stop")
    }

    // MARK: Resync

    public static var readAgain: String {
        String(localized: "What to read again")
    }

    public static var everything: String {
        String(localized: "Everything")
    }

    public static func only(_ content: ResyncContent) -> String {
        switch content {
        case .pictures: String(localized: "Only pictures")
        case .pdfs: String(localized: "Only PDFs")
        }
    }

    /// What to know before reading only `offer` again.
    public static func onlyDetail(_ offer: ResyncContentOffer) -> String {
        offer.narrow ? nothingDeleted : wholeSource + " " + nothingDeleted
    }
}

extension OlderPictures {
    /// What to know before starting, in the order to say it.
    public var cautions: [String] {
        [
            readsWholeSource ? PictureCopy.wholeSource : nil,
            note == .mayMissExpired ? PictureCopy.mayMissExpired : nil,
        ].compactMap(\.self)
    }

    /// How far it has got; nil before it is asked for.
    public var progress: String? {
        switch state {
        case .offered:
            nil
        case .waiting:
            String(localized: "Waiting for the source to start")
        case .running:
            String(localized: "Checked: \(seen.formatted()). Added: \(added.formatted()).")
        case .done:
            String(localized: "Done. Checked: \(seen.formatted()). Added: \(added.formatted()).")
        case .failed:
            String(localized: "This did not finish. Checked: \(seen.formatted()). Added: \(added.formatted()).")
        }
    }

    /// What its button asks for: fetching, or a second try. Nil while it runs
    /// and once it is done.
    public var startTitle: String? {
        switch state {
        case .offered: PictureCopy.includeOlder
        case .failed: String(localized: "Try again")
        case .waiting, .running, .done: nil
        }
    }
}
