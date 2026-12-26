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
        count == 1
            ? String(localized: "Your gateway already keeps 1 picture.")
            : String(localized: "Your gateway already keeps \(count.formatted()) pictures.")
    }

    public static var describeExisting: String {
        String(localized: "Describe existing pictures too")
    }

    public static var describeExistingHint: String {
        String(localized: "Without this, only new pictures are described.")
    }

    public static var newPicturesOnly: String {
        String(localized: "Only pictures that arrived after you chose a model are described.")
    }

    /// Said before a model outside the gateway's machine is given the pictures.
    public static func remoteDescriber(_ recipient: String) -> String {
        String(localized: """
        \(recipient) will receive the small copies of your pictures, including phone photos and pictures from \
        messages, email and files. Originals are not sent.
        """)
    }

    /// Said before any model writes descriptions.
    public static var whereKept: String {
        String(localized: "A description of each picture is written and kept on this gateway.")
    }

    public static var writtenByAI: String {
        String(localized: "Descriptions are written by AI and can be wrong. They are always marked as such.")
    }

    public static var describeAgain: String {
        String(localized: "Describe all again")
    }

    public static var describeAgainTitle: String {
        String(localized: "Describe all pictures again?")
    }

    public static var describeAgainMessage: String {
        String(localized: """
        The model reads every kept picture and writes a new description of each. This can take a while, and a paid \
        service charges for every picture.
        """)
    }

    public static var describeAgainConfirm: String {
        String(localized: "Describe again")
    }

    /// Who receives the pictures from a service that is named after a product.
    public static func company(running backend: String) -> String? {
        switch backend {
        case "anthropic", "claude-code": "Anthropic"
        case "codex": "OpenAI"
        default: nil
        }
    }

    public static func nothingToSay(_ count: Int) -> String {
        count == 1
            ? String(localized: "The model had nothing to say about 1 image.")
            : String(localized: "The model had nothing to say about \(count.formatted()) images.")
    }

    public static func couldNotDescribe(_ count: Int) -> String {
        count == 1
            ? String(localized: "The model could not describe 1 image.")
            : String(localized: "The model could not describe \(count.formatted()) images.")
    }

    /// Said where the small copies are deleted.
    public static var descriptionsStay: String {
        String(localized: "Image descriptions already written stay.")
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
        String(localized: "The whole source is read again. This can take long.")
    }

    public static var mayMissExpired: String {
        String(localized: "Pictures the service no longer keeps cannot be fetched.")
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
        String(localized: "olderPictures.stop", defaultValue: "Stop")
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

    /// What reading only `offer` of `source` again does.
    public static func onlyDetail(_ offer: ResyncContentOffer, source: String) -> String {
        let reads = switch offer.content {
        case .pictures: String(localized: "Reads pictures in \(source) again and adds the ones that are missing.")
        case .pdfs: String(localized: "Reads PDFs in \(source) again and adds the text that is missing.")
        }
        return [reads, nothingDeleted, offer.narrow ? nil : wholeSource].compactMap(\.self).joined(separator: " ")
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
            return nil
        case .waiting:
            return String(localized: "Waiting to start")
        case .running:
            return String(localized: "\(seen.formatted()) pictures checked, \(added.formatted()) added")
        case .done:
            guard added != 1 else { return String(localized: "Done. 1 picture added.") }
            return String(localized: "Done. \(added.formatted()) pictures added.")
        case .failed:
            return String(localized: "It stopped before the end. What it brought stays.")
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
