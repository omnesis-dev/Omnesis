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

    /// The switch that says how many pictures the model would start with.
    public static func describeExisting(_ count: Int) -> String {
        count == 1
            ? String(localized: "Describe the 1 existing picture too")
            : String(localized: "Describe the \(count.formatted()) existing pictures too")
    }

    /// Said beside that switch when a service outside the gateway gets them.
    public static var paidPerPicture: String {
        String(localized: "A paid service charges for every picture.")
    }

    public static var describeExistingHint: String {
        String(localized: "Without this, only new pictures are described.")
    }

    public static var newPicturesOnly: String {
        String(localized: "Only pictures that arrived after you chose a model are described.")
    }

    public static var againKeeps: String {
        String(localized: "Each picture keeps its earlier description until the new one is written.")
    }

    public static func sendCopiesQuestion(_ recipient: String) -> String {
        String(localized: "Send small copies of your pictures to \(recipient)?")
    }

    /// Asked instead when the model runs on the gateway's own machine.
    public static func useDescriberQuestion(_ model: String) -> String {
        String(localized: "Use \(model) for image descriptions?")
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
            ? String(localized: "The model had nothing to say about 1 picture.")
            : String(localized: "The model had nothing to say about \(count.formatted()) pictures.")
    }

    public static func couldNotDescribe(_ count: Int) -> String {
        count == 1
            ? String(localized: "The model could not describe 1 picture.")
            : String(localized: "The model could not describe \(count.formatted()) pictures.")
    }

    /// What has a second try of its own when the model failed on some.
    public static var tryTheseAgain: String {
        String(localized: "Try these again")
    }

    public static func described(_ count: Int) -> String {
        count == 1
            ? String(localized: "1 picture described")
            : String(localized: "\(count.formatted()) pictures described")
    }

    /// Said beside the control that takes the model away.
    public static var clearingKeeps: String {
        String(localized: "If you turn this off, new pictures get no description. Descriptions already written stay.")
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
        String(localized: """
        New pictures are included automatically. Pictures from before need to be fetched again from each source. \
        Nothing is deleted.
        """)
    }

    public static var includeOlder: String {
        String(localized: "Include older pictures")
    }

    public static var wholeSource: String {
        String(localized: "The whole source is read again. This can take long.")
    }

    /// Asked before a source is read as a whole, which nothing can stop.
    public static func readAllQuestion(_ source: String) -> String {
        String(localized: "Read all of \(source) again?")
    }

    public static var readAllMessage: String {
        String(localized: "This can take long and cannot be stopped, only paused in Sources. Nothing is deleted.")
    }

    public static var readAllConfirm: String {
        String(localized: "Read again")
    }

    public static var wholeSourceUnderWay: String {
        String(localized: "This source is read in one go and can't be stopped.")
    }

    public static var mayMissExpired: String {
        String(localized: "Pictures the service no longer keeps cannot be fetched.")
    }

    public static var mayMissInline: String {
        String(localized: "Pictures placed inside the text of a message can be missed.")
    }

    public static func couldNotFetch(_ count: Int) -> String {
        count == 1
            ? String(localized: "1 picture could not be fetched.")
            : String(localized: "\(count.formatted()) pictures could not be fetched.")
    }

    public static var sourcePaused: String {
        String(localized: "The source is paused. This continues when you resume it.")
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

    public static var waitingToStart: String {
        String(localized: "Waiting to start")
    }

    public static var tryAgain: String {
        String(localized: "Try again")
    }

    public static func stoppedEarly(_ reason: String?) -> String {
        guard let reason else { return String(localized: "It stopped before the end. What it brought stays.") }
        return String(localized: "It stopped before the end: \(reason)")
    }

    /// Said beside the reason a pass stopped early.
    public static func fetchedKept(_ content: ResyncContent) -> String {
        switch content {
        case .pictures: String(localized: "The pictures already fetched are kept.")
        case .pdfs: String(localized: "The PDFs already fetched are kept.")
        }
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
        if !offer.narrow { return reads + " " + readAllMessage }
        let caution: String? = switch offer.note {
        case .wholeSource: wholeSource
        case .mayMissExpired: String(localized: "Files the service no longer keeps cannot be fetched.")
        case .mayMissInline: mayMissInline
        case nil: nil
        }
        return [reads, nothingDeleted, caution].compactMap(\.self).joined(separator: " ")
    }
}

extension OlderPictures {
    /// Whether pictures are arriving right now, which an activity indicator shows.
    public var isFetching: Bool {
        state == .running && !paused
    }

    /// Whether starting it is worth a question first.
    public var asksBeforeStarting: Bool {
        !narrow
    }

    /// What to know beside the progress, in the order to say it.
    public var cautions: [String] {
        if state.underway { return narrow ? [] : [PictureCopy.wholeSourceUnderWay] }
        guard startTitle != nil else { return [] }
        return [
            state == .failed && reason != nil ? PictureCopy.fetchedKept(.pictures) : nil,
            failed > 0 ? PictureCopy.couldNotFetch(failed) : nil,
            readsWholeSource ? PictureCopy.wholeSource : nil,
            note == .mayMissExpired ? PictureCopy.mayMissExpired : nil,
            note == .mayMissInline ? PictureCopy.mayMissInline : nil,
        ].compactMap(\.self)
    }

    /// How far it has got; nil before it is asked for.
    public var progress: String? {
        switch state {
        case .waiting where paused, .running where paused:
            return PictureCopy.sourcePaused
        case .offered:
            return nil
        case .waiting:
            return PictureCopy.waitingToStart
        case .running:
            guard seen != 1 else { return String(localized: "1 picture checked, \(added.formatted()) added") }
            return String(localized: "\(seen.formatted()) pictures checked, \(added.formatted()) added")
        case .done:
            guard added != 1 else { return String(localized: "Done. 1 picture added.") }
            return String(localized: "Done. \(added.formatted()) pictures added.")
        case .failed:
            return PictureCopy.stoppedEarly(reason)
        }
    }

    /// What its button asks for: fetching, or a second try. Nil while it runs
    /// and once every picture was fetched.
    public var startTitle: String? {
        switch state {
        case .offered: PictureCopy.includeOlder
        case .done where failed > 0, .failed: PictureCopy.tryAgain
        case .waiting, .running, .done: nil
        }
    }
}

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
                failed > 0 ? couldNotFetch : nil,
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
        case .pictures: PictureCopy.couldNotFetch(failed)
        case .pdfs where failed == 1: String(localized: "1 PDF could not be fetched.")
        case .pdfs: String(localized: "\(failed.formatted()) PDFs could not be fetched.")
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
