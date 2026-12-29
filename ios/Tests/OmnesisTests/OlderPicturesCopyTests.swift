// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

/// What the iPhone and Mac apps say and offer about pictures from before small
/// copies were kept, and about reading one kind of content again.
final class OlderPicturesCopyTests: XCTestCase {
    func testWhatEachRowSays() {
        func row(_ state: ContentPassState, narrow: Bool = true, note: ResyncContentNote? = nil) -> OlderPictures {
            OlderPictures(sourceId: "gmail:a", narrow: narrow, state: state, seen: 40, added: 7, note: note)
        }
        XCTAssertEqual(row(.offered).cautions, [])
        XCTAssertNil(row(.offered).progress)
        XCTAssertEqual(row(.offered).startTitle, "Include older pictures")
        XCTAssertEqual(row(.offered, narrow: false).cautions, ["The whole source is read again. This can take long."])
        XCTAssertEqual(row(.offered, note: .wholeSource).cautions, row(.offered, narrow: false, note: .wholeSource).cautions)
        XCTAssertEqual(
            row(.offered, note: .mayMissExpired).cautions,
            ["Pictures the service no longer keeps cannot be fetched."]
        )
        XCTAssertEqual(row(.running).progress, "40 pictures checked, 7 added")
        XCTAssertEqual(row(.done).progress, "Done. 7 pictures added.")
        XCTAssertEqual(row(.failed).progress, "It stopped before the end. What it brought stays.")
        XCTAssertNil(row(.running).startTitle)
        XCTAssertNil(row(.done).startTitle)
        XCTAssertEqual(row(.failed).startTitle, "Try again")
        XCTAssertTrue(row(.running).isFetching)
        XCTAssertFalse(row(.waiting).isFetching)
        XCTAssertFalse(OlderPictures(sourceId: "gmail:a", narrow: true, state: .running, paused: true).isFetching)
        XCTAssertEqual([ContentPassState.offered, .waiting, .running, .done, .failed].map(\.underway), [false, true, true, false, false])
    }

    func testAStoppedPassSaysWhyWhenTheGatewayDoes() {
        let row = OlderPictures(sourceId: "imap:a", narrow: true, state: .failed, reason: "The server closed the connection.")
        XCTAssertEqual(row.progress, "It stopped before the end: The server closed the connection.")
        XCTAssertEqual(row.cautions, ["The pictures already fetched are kept."])
        XCTAssertEqual(row.startTitle, "Try again")
    }

    func testOnlyReadingAWholeSourceAsksFirst() {
        for state in [ContentPassState.offered, .failed] {
            XCTAssertTrue(OlderPictures(sourceId: "imessage:local", narrow: false, state: state).asksBeforeStarting)
            XCTAssertFalse(OlderPictures(sourceId: "gmail:a", narrow: true, state: state).asksBeforeStarting)
        }
        XCTAssertEqual(PictureCopy.readAllQuestion("iMessage"), "Read all of iMessage again?")
    }

    func testOnlyAPassReadOnItsOwnCanBeStopped() {
        func row(_ state: ContentPassState, narrow: Bool) -> OlderPictures {
            OlderPictures(sourceId: "gmail:a", narrow: narrow, state: state)
        }
        for state in [ContentPassState.waiting, .running] {
            XCTAssertTrue(row(state, narrow: true).canStop)
            XCTAssertEqual(row(state, narrow: true).cautions, [])
            XCTAssertFalse(row(state, narrow: false).canStop)
            XCTAssertEqual(row(state, narrow: false).cautions, ["This source is read in one go and can't be stopped."])
        }
        for state in [ContentPassState.offered, .done, .failed] {
            XCTAssertFalse(row(state, narrow: true).canStop)
        }
    }

    func testAPausedSourceSaysSoAndMissedPicturesCanBeTriedAgain() {
        func row(_ state: ContentPassState, failed: Int = 0, note: ResyncContentNote? = nil) -> OlderPictures {
            OlderPictures(sourceId: "gmail:a", narrow: true, state: state, seen: 40, added: 7, failed: failed, paused: true, note: note)
        }
        XCTAssertEqual(row(.waiting).progress, "The source is paused. This continues when you resume it.")
        XCTAssertEqual(row(.running).progress, row(.waiting).progress)
        XCTAssertEqual(row(.done).progress, "Done. 7 pictures added.")
        XCTAssertEqual(row(.done, note: .mayMissInline).cautions, [])
        XCTAssertEqual(row(.done, failed: 1).startTitle, "Try again")
        XCTAssertEqual(row(.done, failed: 1).cautions, ["1 picture could not be fetched."])
        XCTAssertEqual(row(.failed, failed: 6, note: .mayMissInline).cautions, [
            "6 pictures could not be fetched.",
            "Pictures placed inside the text of a message can be missed.",
        ])
        XCTAssertEqual(row(.running, failed: 6).cautions, [])
    }

    func testPicturesThatAreGoneAreCountedApartAndNotTriedAgain() {
        func row(_ state: ContentPassState, failed: Int, gone: Int) -> OlderPictures {
            OlderPictures(sourceId: "gmail:a", narrow: true, state: state, failed: failed, gone: gone, note: .mayMissExpired)
        }
        let some = row(.done, failed: 5, gone: 3)
        XCTAssertEqual(some.cautions, [
            "2 pictures could not be fetched.",
            "3 pictures are no longer available.",
            "Pictures the service no longer keeps cannot be fetched.",
        ])
        XCTAssertEqual(some.startTitle, "Try again")
        let all = row(.done, failed: 1, gone: 1)
        XCTAssertEqual(all.cautions, ["1 picture is no longer available."])
        XCTAssertNil(all.startTitle, "a finished pass with nothing left to fetch is finished")
        XCTAssertEqual(row(.failed, failed: 3, gone: 3).startTitle, "Try again")
        XCTAssertEqual(row(.failed, failed: 3, gone: 3).cautions.first, "3 pictures are no longer available.")
        XCTAssertEqual(row(.running, failed: 3, gone: 3).cautions, [])
    }

    func testFilesOnlyInTheCloudAreNamed() {
        let sentence = "Files that are only in the cloud, not on the computer, can't be fetched."
        XCTAssertEqual(OlderPictures(sourceId: "a:b", narrow: true, state: .offered, note: .mayMissCloudOnly).cautions, [sentence])
        XCTAssertEqual(OlderPictures(sourceId: "a:b", narrow: true, state: .done, note: .mayMissCloudOnly).cautions, [])
        for content in ResyncContent.allCases {
            let offer = ResyncContentOffer(content: content, narrow: true, note: .mayMissCloudOnly)
            XCTAssertTrue(PictureCopy.onlyDetail(offer, source: "OneDrive").hasSuffix(" " + sentence))
        }
    }

    func testWhoReceivesFetchedPictures() {
        func search(_ recipient: String?, _ state: ImageSearchStatus.State = .ready) -> ImageSearchStatus {
            ImageSearchStatus(state: state, remote: recipient != nil, recipient: recipient)
        }
        func captions(_ recipient: String?, _ state: ImageCaptionsStatus.State = .ready) -> ImageCaptionsStatus {
            ImageCaptionsStatus(state: state, recipient: recipient)
        }
        func line(_ search: ImageSearchStatus?, _ captions: ImageCaptionsStatus?) -> String? {
            PictureCopy.fetchedAreSent(imageSearch: search, descriptions: captions)
        }
        let one = "Fetched pictures are sent to a.example.com, like new ones."
        XCTAssertNil(line(nil, nil))
        XCTAssertNil(line(search(nil), captions(nil)))
        XCTAssertNil(line(search("a.example.com", .off), captions("b.example.com", .off)))
        XCTAssertEqual(line(search("a.example.com"), nil), one)
        XCTAssertEqual(line(search(nil), captions("a.example.com", .unavailable)), one)
        XCTAssertEqual(line(search("a.example.com"), captions("a.example.com")), one)
        XCTAssertEqual(
            line(search("a.example.com"), captions("b.example.com")),
            "Fetched pictures are sent to a.example.com and b.example.com, like new ones."
        )
    }

    func testWhereExistingPicturesComeFrom() throws {
        XCTAssertNil(PictureCopy.existingSources([]))
        XCTAssertEqual(PictureCopy.existingSources(["Gmail", "WhatsApp", "Gmail"]), "They come from Gmail and WhatsApp.")
        func sources(_ json: String) throws -> [String] {
            try JSONDecoder().decode(ImageCaptionsStatus.self, from: Data(json.utf8)).sources
        }
        XCTAssertEqual(try sources(#"{"state":"off","sources":["gmail:a","whatsapp:b"]}"#), ["gmail:a", "whatsapp:b"])
        XCTAssertEqual(try sources(#"{"state":"off"}"#), [], "an older gateway lists none")
    }

    func testReadingOneKindAgainSaysWhatItDoes() {
        XCTAssertTrue(
            PictureCopy.onlyDetail(ResyncContentOffer(content: .pictures, narrow: true, note: .mayMissInline), source: "Gmail")
                .hasSuffix(" Pictures placed inside the text of a message can be missed.")
        )
        XCTAssertTrue(
            PictureCopy.onlyDetail(ResyncContentOffer(content: .pdfs, narrow: true, note: .mayMissExpired), source: "WhatsApp")
                .hasSuffix(" Files the service no longer keeps cannot be fetched.")
        )
        XCTAssertEqual(
            PictureCopy.onlyDetail(ResyncContentOffer(content: .pictures, narrow: true), source: "Gmail"),
            "Reads pictures in Gmail again and adds the ones that are missing. \(PictureCopy.nothingDeleted)"
        )
        XCTAssertEqual(
            PictureCopy.onlyDetail(ResyncContentOffer(content: .pdfs, narrow: false), source: "Gmail"),
            "Reads PDFs in Gmail again and adds the text that is missing. "
                + "This can take long and cannot be stopped, only paused in Sources. Nothing is deleted."
        )
    }
}
