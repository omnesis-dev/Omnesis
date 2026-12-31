// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import Foundation
import Omnesis
@testable import OmnesisDesktop
import SwiftUI
import XCTest

/// A document's picture beside its name, what a model wrote about it, and the settings that describe pictures and
/// fetch older ones. The library is a fixture on this Mac; every name in it is invented.
@MainActor
final class DesktopPictureTests: XCTestCase {
    static let role = "image-captioner"
    static let drive = "example-drive:maya@example.com"
    private static let chat = "example-chat:maya"

    // MARK: Descriptions

    func testNotesSayWhatTheProgressDoesNot() {
        let remote = ImageCaptionsStatus(
            state: .describing, described: 412, images: 3410, model: "vision-chat", recipient: "ai.example.com",
            describeExisting: false, failed: 2
        )
        XCTAssertEqual(DesktopImageDescriptions.progress(remote), "412 of \(3410.formatted()) pictures described")
        XCTAssertEqual(
            DesktopImageDescriptions.footnote(remote),
            "Your library sends the small copies to ai.example.com, which runs vision-chat. " + PictureCopy.writtenByAI
        )
        XCTAssertNil(DesktopImageDescriptions.notes(remote))
        let ready = ImageCaptionsStatus(state: .ready, described: 3, images: 5, nothing: 2)
        XCTAssertEqual(DesktopImageDescriptions.notes(ready), "The model had nothing to say about 2 pictures.")
        XCTAssertEqual(DesktopImageDescriptions.footnote(ready), PictureCopy.writtenByAI)
        let again = ImageCaptionsStatus(state: .describing, images: 10, waiting: 10, again: 10)
        XCTAssertEqual(DesktopImageDescriptions.progress(again), "Describing again: 0 of 10 done")
        XCTAssertEqual(
            DesktopImageDescriptions.notes(again),
            "Each picture keeps its earlier description until the new one is written."
        )
        XCTAssertEqual(
            DesktopImageDescriptions.unavailable(ImageCaptionsStatus(
                state: .unavailable, described: 412, images: 3410, reason: "The model server is not answering."
            )),
            "Your library will try again by itself.\n412 pictures described.\nThe model server is not answering."
        )
        XCTAssertEqual(
            DesktopImageDescriptions.unavailable(ImageCaptionsStatus(
                state: .unavailable, described: 412, images: 3410, reason: "Unknown backend.", reasonCode: "service_removed"
            )),
            "412 pictures described.\nThe service this used was removed. Choose another model."
        )
        XCTAssertNil(DesktopImageDescriptions.progress(ImageCaptionsStatus(state: .off, images: 3)))
        XCTAssertNil(DesktopImageDescriptions.progress(nil))
    }

    func testThePageOfImageDescriptionsInEveryState() async throws {
        let expected = [
            "off": "Image descriptions",
            "describing": "412 of \(3410.formatted()) pictures described",
            "again": "Describing again: 0 of 10 done",
            "ready": "\(3391.formatted()) pictures described",
            "unavailable": "The model server at 127.0.0.1:9001 is not answering.",
        ]
        for (name, captions) in Self.states {
            let library = try library(captions: captions, older: Self.older)
            let model = try await loaded(library, assigned: name != "off")
            let page = DesktopModelCapabilityPage(role: Self.role, model: model)
            try await DrawnPage.draw(page, library.store, "picture-descriptions-" + name, height: 1000) { view in
                @MainActor func shows(_ id: String) -> Bool {
                    (try? DesktopAccessibilityDriver.element(id, in: view)) != nil
                }
                return try DesktopAccessibilityDriver.contains(XCTUnwrap(expected[name]), in: view)
                    && DesktopAccessibilityDriver.contains("40 pictures checked, 7 added", in: view) == (name != "off")
                    && shows("image-descriptions-again") == (name == "ready")
                    && shows("image-descriptions-retry-failed") == (name == "ready")
            }
        }
    }

    func testOlderPicturesWaitForAModelOnlyOnThePageOfDescriptions() {
        let off = ImageCaptionsStatus(state: .off, images: 3410)
        XCTAssertFalse(DesktopImageDescriptions.offersOlderPictures(Self.role, descriptions: off))
        XCTAssertTrue(DesktopImageDescriptions.offersOlderPictures(Self.role, descriptions: ImageCaptionsStatus(state: .ready)))
        XCTAssertTrue(DesktopImageDescriptions.offersOlderPictures(DesktopImageSearch.role, descriptions: off))
        XCTAssertFalse(DesktopImageDescriptions.offersOlderPictures("agent", descriptions: nil))
    }

    func testOnlyTheFailedPicturesAreTriedAgain() async throws {
        let library = try library(captions: Self.ready, older: "[]")
        let model = try await loaded(library, assigned: true)
        XCTAssertEqual(model.imageDescriptions?.canRetryFailed, true)
        try await model.retryFailedDescriptions()
        let sent = try XCTUnwrap(library.fixture.requests.last { $0.url?.path == "/admin/image-captions/redescribe" })
        XCTAssertEqual(sent.httpMethod, "POST")
        XCTAssertEqual(sent.url?.query, "only=failed")
        XCTAssertNil(sent.httpBody)
    }

    func testAFailedPressIsExplainedInItsOwnRow() async throws {
        let library = try library(captions: Self.describing, older: Self.older, refusesResync: true)
        let model = try await loaded(library, assigned: true)
        let page = DesktopModelCapabilityPage(role: Self.role, model: model)
        var pressed: ObjectIdentifier?
        try await DrawnPage.draw(page, library.store, "picture-older-problem", height: 1000) { view in
            if pressed != ObjectIdentifier(view),
               (try? DesktopAccessibilityDriver.press("older-pictures-action-" + Self.drive, in: view)) != nil {
                pressed = ObjectIdentifier(view)
            }
            return try DesktopAccessibilityDriver.contains("couldn’t do this for Example Drive", in: view)
        }
    }

    func testDescribingExistingPicturesAndAllOfThemAgain() async throws {
        let library = try library(captions: Self.describing, older: "[]")
        let model = try await loaded(library, assigned: true)
        XCTAssertEqual(model.olderPictures, [])
        try await model.describeExistingImages()
        try await model.describeImagesAgain()
        let sent = library.fixture.requests.filter { $0.httpMethod != "GET" && $0.url?.path != "/documents/bulk" }
        XCTAssertEqual(sent.map { $0.url?.path }, ["/admin/config", "/admin/image-captions/redescribe"])
        XCTAssertEqual(try Self.body(sent.first), ["inference": ["imageCaptions": ["describeExisting": true]]] as NSDictionary)
    }

    func testClaudeIsOfferedAndAssignedWithTheChoiceInOneChange() async throws {
        let library = try library(captions: Self.describing, older: nil)
        let model = try await loaded(library, assigned: true)
        let overview = try JSONDecoder().decode(ModelsOverview.self, from: Data("""
        {"assignmentDisplays":{},"capabilities":[],
         "inference":{"backends":{"anthropic":{"type":"anthropic","status":"ok","hasApiKey":true}},"assignments":{}},
         "catalog":[{"kind":"gguf","id":"northstar-1b","name":"Northstar 1B","roles":["agent"]},
           {"kind":"anthropic-api","id":"anthropic/claude-example","name":"Claude Example","roles":["agent"]}],
         "installed":[{"id":"northstar-1b"}]}
        """.utf8))
        XCTAssertEqual(
            DesktopModelSelection.choices(for: "agent", overview: overview).map(\.id),
            ["local/northstar-1b", "anthropic/claude-example"]
        )
        let choices = DesktopModelSelection.allChoices(for: Self.role, overview: overview)
        XCTAssertEqual(choices.map(\.apply), [.assign("anthropic/claude-example")])
        let recent = try JSONDecoder().decode([RecentModelEntry].self, from: Data("""
        [{"assignment":"anthropic/claude-example","providerId":"anthropic","providerLabel":"Claude API","modelName":"Claude Example",
          "apply":{"type":"assign","value":"anthropic/claude-example"}}]
        """.utf8))
        XCTAssertEqual(DesktopModelSelection.recent(recent, groups: DesktopModelSelection.groups(choices)), choices)

        try await model.apply(XCTUnwrap(choices.first), for: Self.role, describeExisting: false)
        let sent = library.fixture.requests.filter { $0.httpMethod == "PATCH" }
        XCTAssertEqual(try Self.body(sent.last), ["inference": [
            "assignments": ["image-captioner": "anthropic/claude-example"], "imageCaptions": ["describeExisting": false],
            "allowRemoteInference": true,
        ]] as NSDictionary)
        XCTAssertFalse(sent.contains { $0.url?.path.hasSuffix("activate") == true })
    }

    func testTheQuestionBeforeAModelIsGivenThePictures() async throws {
        let library = try library(captions: #"{"state":"off","images":3410}"#, older: nil)
        for (name, recipient) in [("remote", "ai.example.com"), ("local", nil)] as [(String, String?)] {
            let sheet = DesktopDescribePicturesSheet(
                model: "vision-chat",
                recipient: recipient,
                existing: 3410,
                sources: ["Example Drive", "Example Chat", "Example Drive"],
                describeExisting: true
            ) { _ in }
            try await DrawnPage.draw(sheet, library.store, "picture-describe-question-" + name, width: 460, height: 460) { view in
                try DesktopAccessibilityDriver.contains(
                    recipient == nil ? "Use vision-chat for image descriptions?" : "Send small copies of your pictures to ai.example.com?",
                    in: view
                )
                    && DesktopAccessibilityDriver.contains("Describe the \(3410.formatted()) existing pictures too", in: view)
                    && DesktopAccessibilityDriver.contains("They come from Example Drive and Example Chat.", in: view)
                    && DesktopAccessibilityDriver.contains("ai.example.com will receive the small copies", in: view) == (recipient != nil)
                    && DesktopAccessibilityDriver.contains(PictureCopy.paidPerPicture, in: view) == (recipient != nil)
            }
        }
    }

    func testAnOlderLibraryHasNeither() async throws {
        let library = try library(captions: nil, older: nil)
        let model = try await loaded(library, assigned: false)
        XCTAssertNil(model.imageDescriptions)
        XCTAssertNil(model.olderPictures)
    }

    func testADescriptionStandsApartFromTheDocumentsText() async throws {
        let library = try library(captions: nil, older: nil)
        let caption = DocumentCaption(
            text: "Two sailing boats at anchor in a small harbour under a red evening sky.", model: "vision-chat", createdAt: nil
        )
        let page = VStack(alignment: .leading, spacing: 24) {
            DesktopImageDescription(caption: caption)
            DesktopImageDescription(caption: caption, compact: true)
        }.padding(24)
        try await DrawnPage.draw(page, library.store, "picture-description", width: 520, height: 260) { view in
            try DesktopAccessibilityDriver.contains("Written by AI (vision-chat). It can be wrong.", in: view)
        }
    }

    // MARK: Older pictures

    func testFetchingOlderPicturesReadsInPlaceAndCanBeStopped() async throws {
        let library = try library(captions: Self.describing, older: Self.older)
        let model = try await loaded(library, assigned: true)
        try await model.includeOlderPictures(sourceId: Self.drive)
        try await model.stopOlderPictures(sourceId: Self.chat)
        let sent = library.fixture.requests.filter { $0.httpMethod == "POST" }
        XCTAssertEqual(sent.map { $0.url?.path }, [
            "/admin/sources/\(Self.drive)/resync", "/admin/sources/\(Self.chat)/content-passes/pictures/cancel",
        ])
        XCTAssertEqual(try Self.body(sent.first), ["mode": "in-place", "content": "pictures"] as NSDictionary)
    }

    func testOlderPicturesNameWhoReceivesThemAndWhatIsGone() async throws {
        let captions = #"{"state":"ready","model":"studio/vision","recipient":"ai.example.com","described":3410,"images":3410}"#
        let library = try library(captions: captions, older: """
        [{"sourceId":"\(Self.drive)","narrow":true,"state":"offered","note":"may-miss-cloud-only"},
         {"sourceId":"\(Self.chat)","narrow":true,"state":"done","added":7,"failed":3,"gone":3},
         {"sourceId":"example-notes:maya","narrow":true,"state":"done","added":12,"failed":6,"gone":2}]
        """)
        let model = try await loaded(library, assigned: true)
        for role in [Self.role, DesktopImageSearch.role] {
            let page = DesktopModelCapabilityPage(role: role, model: model)
            try await DrawnPage.draw(page, library.store, "picture-older-gone-" + role, height: 1000) { view in
                @MainActor func offers(_ source: String) -> Bool {
                    (try? DesktopAccessibilityDriver.element("older-pictures-action-" + source, in: view)) != nil
                }
                return try DesktopAccessibilityDriver.contains("Fetched pictures are sent to ai.example.com, like new ones.", in: view)
                    && DesktopAccessibilityDriver.contains(PictureCopy.mayMissCloudOnly, in: view)
                    && DesktopAccessibilityDriver.contains("3 pictures are no longer available.", in: view)
                    && DesktopAccessibilityDriver.contains("4 pictures could not be fetched.", in: view)
                    && offers("example-notes:maya") && !offers(Self.chat)
            }
        }
    }

    func testReadingAWholeSourceAsksFirst() async throws {
        let library = try library(captions: Self.describing, older: Self.older)
        let model = try await loaded(library, assigned: true)
        try await DrawnPage.confirm(
            DesktopModelCapabilityPage(role: Self.role, model: model), library.store, "picture-older-whole-confirm",
            press: "older-pictures-action-example-photos:phone", says: PictureCopy.readAllMessage
        )
        XCTAssertFalse(
            library.fixture.requests.contains { $0.url?.path.hasSuffix("/resync") == true },
            "Nothing starts before the person agrees"
        )
    }

    func testResyncOffersOnlyWhatTheSourceCanReadOnItsOwn() throws {
        let sources = try JSONDecoder().decode([DesktopSource].self, from: Data(Self.sources.utf8))
        let drive = try XCTUnwrap(sources.first { $0.id == Self.drive })
        XCTAssertEqual(
            DesktopSourceResync.choices(drive),
            [.everything(.inPlace), .only(.pictures), .only(.pdfs), .everything(.fromScratch)]
        )
        let pictures = DesktopSourceResync.only(.pictures).detail(drive, name: "Example Drive")
        XCTAssertTrue(pictures.contains(
            "Reads pictures in Example Drive again and adds the ones that are missing. " + PictureCopy.nothingDeleted
        ))
        XCTAssertTrue(pictures.contains(PictureCopy.mayMissInline))
        XCTAssertTrue(
            DesktopSourceResync.only(.pdfs).detail(drive, name: "Example Drive").contains(PictureCopy.readAllMessage),
            "Reading its PDFs means reading everything"
        )
        let notes = try XCTUnwrap(sources.first { $0.id == "example-notes:maya" })
        XCTAssertEqual(DesktopSourceResync.choices(notes), [.everything(.inPlace)], "A library that lists none offers none")
    }

    // MARK: Rows

    func testARowIsAsTallWithAPictureAsWithout() throws {
        let library = try library(captions: nil, older: nil)
        let known = try JSONDecoder().decode(DocumentPreview.self, from: Data(Self.preview("harbour").utf8))
        func height(_ preview: DocumentPreview?) -> CGFloat {
            NSHostingView(rootView: DesktopListRow(
                title: "Harbour at dusk",
                detail: "Example Drive",
                art: DesktopIdentityArt(symbol: "doc"),
                documentId: "harbour"
            )
            .environment(library.store)
            .environment(\.documentPictures, DocumentPictures(previews: preview.map { ["harbour": $0] } ?? [:]))).fittingSize.height
        }
        XCTAssertEqual(height(known), height(nil))
    }

    func testConnectionsHeldSourcesAndAuditCitationsShowPictures() async throws {
        let library = try library(captions: nil, older: nil)
        let held = [
            AnswerCitation(documentId: "harbour", sourceType: "example-drive", title: "Harbour at dusk", timestamp: "2026-11-14T18:42:00Z"),
            AnswerCitation(documentId: "list", sourceType: "example-notes", title: "Coast trip packing list"),
            AnswerCitation(documentId: "lake", sourceType: "example-drive"),
        ]
        let content = try connected()
        let page = VStack(alignment: .leading, spacing: 24) {
            DesktopDocumentConnections(content: content, attachmentInfos: [], context: library.context) { _ in }
            DesktopHeldAnswerSources(citations: held)
        }.padding(24)
        try await DrawnPage.draw(page, library.store, "picture-rows", width: 560, height: 640) { view in
            try DesktopAccessibilityDriver.contains("Harbour at dusk", in: view) && Self.picturesAsked(library).contains("harbour")
        }
        let asked = library.fixture.requests.filter { $0.url?.path == "/documents/bulk" }.compactMap { try? Self.body($0) }
        XCTAssertFalse(asked.isEmpty)
        XCTAssertFalse(
            asked.contains { ($0["ids"] as? [String])?.contains("lake") == true },
            "A source without a shared title is not looked up"
        )
    }

    func testWithoutImageUnderstandingRowsKeepTheirIconsUntilItIsTurnedOn() async throws {
        let library = try library(captions: nil, older: nil, understands: false)
        let held = [
            AnswerCitation(documentId: "harbour", sourceType: "example-drive", title: "Harbour at dusk", timestamp: "2026-11-14T18:42:00Z"),
        ]
        let content = try connected()
        let page = VStack(alignment: .leading, spacing: 24) {
            DesktopDocumentConnections(content: content, attachmentInfos: [], context: library.context) { _ in }
            DesktopHeldAnswerSources(citations: held)
        }.padding(24)
        try await DrawnPage.draw(page, library.store, "picture-rows-off", width: 560, height: 640) { view in
            try DesktopAccessibilityDriver.contains("Harbour at dusk", in: view)
        }
        XCTAssertFalse(library.fixture.requests.contains { $0.url?.path == "/documents/bulk" })
        XCTAssertTrue(Self.picturesAsked(library).isEmpty)
        var switched = false
        try await DrawnPage.draw(page, library.store, "picture-rows-switched-on", width: 560, height: 640) { _ in
            if !switched {
                switched = true
                library.store.approvals.features.imageUnderstanding = true
            }
            return Self.picturesAsked(library).contains("harbour")
        }
    }

    // MARK: Fixture

    struct Library {
        let fixture: PortalFixture
        let store: DesktopStore
        let context: DesktopAPIContext
    }

    static let describing = """
    {"state":"describing","model":"home/vision-chat","described":412,"images":3410,"describeExisting":false,"waiting":2996,"failed":2}
    """
    static let ready = """
    {"state":"ready","model":"home/vision-chat","described":3391,"nothing":17,"images":3410,"describeExisting":true,"failed":2,"retriesFailed":true}
    """
    private static let states = [
        ("off", #"{"state":"off","images":3410}"#),
        ("describing", describing),
        (
            "again",
            #"{"state":"describing","model":"home/vision-chat","described":0,"images":10,"describeExisting":true,"waiting":10,"again":10}"#
        ),
        ("ready", ready),
        (
            "unavailable",
            #"{"state":"unavailable","described":412,"images":3410,"reason":"The model server at 127.0.0.1:9001 is not answering."}"#
        ),
    ]
    static let older = """
    [{"sourceId":"\(drive)","narrow":true,"state":"offered","note":"may-miss-expired"},
     {"sourceId":"example-photos:phone","narrow":false,"state":"offered","note":"whole-source"},
     {"sourceId":"\(chat)","narrow":true,"state":"running","seen":40,"added":7},
     {"sourceId":"example-notes:maya","narrow":true,"state":"done","seen":90,"added":12,"failed":6},
     {"sourceId":"example-mail:maya","narrow":true,"state":"waiting","seen":0,"added":0,"paused":true},
     {"sourceId":"example-files:maya","narrow":false,"state":"running","seen":220,"added":9}]
    """
    private static let sources = """
    [{"id":"\(
        drive
    )","type":"example-drive","accountId":"maya@example.com","enabled":true,"deviceId":"d1","config":{},"createdAt":1,"updatedAt":1,
      "resyncModes":["in-place","from-scratch"],"resyncContents":[{"content":"pictures","narrow":true,"note":"may-miss-inline"},{"content":"pdfs","narrow":false}]},
     {"id":"\(chat)","type":"example-chat","accountId":"maya","enabled":true,"deviceId":"d1","config":{},"createdAt":1,"updatedAt":1},
     {"id":"example-photos:phone","type":"example-photos","accountId":"local","enabled":true,"deviceId":"d2","config":{},"createdAt":1,"updatedAt":1,"pushBased":true,
      "resyncModes":["in-place"],"resyncContents":[{"content":"pictures","narrow":false}]},
     {"id":"example-notes:maya","type":"example-notes","accountId":"maya","enabled":true,"deviceId":"d1","config":{},"createdAt":1,"updatedAt":1,"resyncModes":["in-place"]}]
    """

    private static func preview(_ id: String) -> String {
        #"{"url":"/documents/\#(id)/preview","contentType":"image/png","width":480,"height":320,"capturedAt":"2026-11-20T10:00:00Z"}"#
    }

    private static func overview(assigned: Bool, describes: Bool) -> String {
        let used = #""image-captioner":{"kind":"http","available":true,"backendKey":"home","model":"vision-chat"}"#
        let display = """
        "image-captioner":{"providerId":"home","providerLabel":"home","modelName":"vision-chat","available":true,"configured":true}
        """
        let captioner = #"{"role":"image-captioner","title":"Image descriptions","description":"Describes pictures.","icon":"captions"},"#
        return """
        {"assignmentDisplays":{\(assigned ? display : "")},
         "capabilities":[\(describes ? captioner : "")
           {"role":"image-embedder","title":"Image search","description":"Finds pictures by what they show.","icon":"image"}],
         "inference":{"backends":{"home":{"type":"http","status":"ok","url":"http://127.0.0.1:9001/v1","models":["vision-chat"],
           "modelRoles":{"vision-chat":["image-captioner"]}}},"assignments":{\(assigned ? used : "")}},"catalog":[],"installed":[]}
        """
    }

    /// Its session is never invalidated: a page may still be asking when its test ends.
    func library(captions: String?, older: String?, refusesResync: Bool = false, understands: Bool = true) throws -> Library {
        let pictures = ["harbour": DrawnPicture.harbour.png, "lake": DrawnPicture.lake.png]
        let models = Self.overview(assigned: captions != nil && captions != Self.states[0].1, describes: captions != nil)
        let previews = "{\"docs\":{\"harbour\":{\"preview\":\(Self.preview("harbour"))},\"lake\":{\"preview\":\(Self.preview("lake"))},\"list\":{}}}"
        let search = #"{"state":"off","images":3410,"sources":[]"# + (older.map { ",\"olderPictures\":\($0)" } ?? "") + "}"
        let fixture = try PortalFixture { request in
            let path = request.url?.path ?? ""
            if let picture = pictures.first(where: { path == "/documents/\($0.key)/preview" }) { return .picture(picture.value) }
            switch path {
            case "/admin/models": return .json(models)
            case "/admin/model-credentials": return .json(#"{"items":[],"pageInfo":{"hasMore":false,"limit":50}}"#)
            case "/admin/image-search": return .json(search)
            case "/admin/image-captions", "/admin/image-captions/redescribe": return captions.map { .json($0) } ?? .status(404)
            case "/admin/config": return .json("{}")
            case "/admin/sources": return .json(#"{"items":\#(Self.sources),"pageInfo":{"hasMore":false,"limit":50}}"#)
            case "/documents/bulk": return .json(previews)
            case _ where refusesResync && path.hasSuffix("/resync"): return .status(500)
            default: return path.hasSuffix("/resync") || path.hasSuffix("/cancel") ? .json("{}") : .status(404)
            }
        }
        let store = DesktopStore.preview()
        store.api = fixture.api
        store.approvals.features.imageUnderstanding = understands
        store.sources = try JSONDecoder().decode([DesktopSource].self, from: Data(Self.sources.utf8))
        store.descriptors = try JSONDecoder().decode([DesktopDescriptor].self, from: Data("""
        [\(Self.descriptor("example-drive", "Example Drive", "#297D62")),\(Self.descriptor("example-photos", "Example Photos", "#3467C5")),
         \(Self.descriptor("example-notes", "Example Notes", "#B8860B")),\(Self.descriptor("example-chat", "Example Chat", "#7A4FBF"))]
        """.utf8))
        return try Library(fixture: fixture, store: store, context: XCTUnwrap(store.apiContext))
    }

    func loaded(_ library: Library, assigned: Bool) async throws -> DesktopAISettingsModel {
        let model = DesktopAISettingsModel(context: library.context)
        await model.load()
        XCTAssertEqual(model.overview?.inference.assignments[Self.role] != nil, assigned)
        return model
    }

    /// A document that links to one with a picture and one without, and resembles a third.
    private func connected() throws -> DesktopDocumentContent {
        func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T {
            try JSONDecoder().decode(type, from: Data(json.utf8))
        }
        var content = try DesktopDocumentContent(document: decode(DocumentDetail.self, """
        {"id":"trip","provider_id":"example","source_id":"example-notes:maya","external_id":"t1","title":"Coast trip","content":"Boats.",
         "content_hash":"h","source_created_at":"2026-11-10T09:00:00Z","source_updated_at":"2026-11-10T09:00:00Z",
         "ingested_at":"2026-11-10T09:05:00Z","metadata":{"documentType":"note"}}
        """))
        content.outbound = try decode([OutboundRef].self, """
        [{"linkType":"reference","rawTarget":"harbour","normalizedTarget":"harbour","targetDocId":"harbour","targetTitle":"Harbour at dusk",
          "targetSourceId":"\(Self.drive)","preview":\(Self.preview("harbour"))},
         {"linkType":"reference","rawTarget":"list","normalizedTarget":"list","targetDocId":"list","targetTitle":"Coast trip packing list",
          "targetSourceId":"example-notes:maya"}]
        """)
        content.similar = try decode([NearDupEdge].self, """
        [{"otherDocId":"lake","otherTitle":"Campsite by the lake.jpg","otherSourceId":"\(Self.drive)","otherDocType":"file","jaccard":0.91,
          "pairUniqueDf2":4,"pairUniqueDf5":9,"containmentMin":0.9,"gateFamily":"text","preview":\(Self.preview("lake"))}]
        """)
        return content
    }

    private static func picturesAsked(_ library: Library) -> Set<String> {
        Set(library.fixture.requests.compactMap { $0.url?.pathComponents }.filter { $0.last == "preview" }
            .compactMap { $0.dropLast().last })
    }

    static func body(_ request: URLRequest?) throws -> NSDictionary {
        try XCTUnwrap(JSONSerialization.jsonObject(with: XCTUnwrap(request?.httpBody)) as? NSDictionary)
    }

    private static func descriptor(_ id: String, _ name: String, _ color: String) -> String {
        let svg = """
        <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><rect width="24" height="24" rx="6" fill="\(
            color
        )"/></svg>
        """
        let image = "data:image/svg+xml;base64," + Data(svg.utf8).base64EncodedString()
        return """
        {"id":"\(id)","name":"\(name)","description":"Invented","hasAuthFlow":false,"hasDiscover":false,
         "icon":{"imageDataUri":"\(image)","color":"\(color)"}}
        """
    }
}
