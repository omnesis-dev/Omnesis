// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

/// Image descriptions, older pictures and the pictures of linked documents on
/// the wire. Every field is optional: a gateway without them reads as before.
final class PictureWireTests: XCTestCase {
    private final class Session: URLSessionLike, @unchecked Sendable {
        private let lock = NSLock()
        private var stored: [URLRequest] = []
        private let replies: [String: String]

        init(_ replies: [String: String] = [:]) {
            self.replies = replies
        }

        var requests: [URLRequest] {
            lock.withLock { stored }
        }

        func data(for request: URLRequest) async throws -> (Data, URLResponse) {
            lock.withLock { stored.append(request) }
            let url = try XCTUnwrap(request.url)
            let response = try XCTUnwrap(HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: [:]))
            return (Data((replies[url.path] ?? "{}").utf8), response)
        }
    }

    private let sourceId = "gmail:maya.reeves@example.org"

    private func admin(_ session: Session) throws -> AdminClient {
        try AdminClient(baseURL: XCTUnwrap(URL(string: "https://gateway.example.com:7600")), token: "admin", session: session)
    }

    private func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T {
        try JSONDecoder().decode(type, from: Data(json.utf8))
    }

    private func body(_ request: URLRequest?) throws -> NSDictionary {
        try XCTUnwrap(JSONSerialization.jsonObject(with: XCTUnwrap(request?.httpBody)) as? NSDictionary)
    }

    private func listing(_ extra: String) -> [String: String] {
        ["/admin/sources": """
        {"items":[{"id":"\(sourceId)","type":"gmail","accountId":"maya.reeves@example.org","deviceId":"dev_1","config":{},
        "enabled":true,"createdAt":0,"updatedAt":0\(extra)}],"pageInfo":{"hasMore":false,"limit":1}}
        """]
    }

    // MARK: - Captions

    private func document(_ extra: String) throws -> DocumentDetail {
        try decode(DocumentDetail.self, """
        {"id":"photo-1","provider_id":"photos","source_id":"photos:local","external_id":"photo-1","title":"Photo",
        "content":"Place: Harbour Lane","content_hash":"sha256:x","metadata":"{}","source_created_at":"2026-06-20T10:41:00Z",
        "source_updated_at":"2026-06-20T10:41:00Z","ingested_at":"2026-06-20T11:00:00Z",
        "updated_at":"2026-06-20T11:00:00Z"\(extra)}
        """)
    }

    func testADocumentCarriesItsDescriptionApartFromItsText() throws {
        let described = try document(#","caption":{"text":"A red bicycle.","model":"vision-chat-2","createdAt":"2026-06-21T09:00:00Z"}"#)
        XCTAssertEqual(described.content, "Place: Harbour Lane")
        XCTAssertEqual(
            described.caption,
            DocumentCaption(text: "A red bicycle.", model: "vision-chat-2", createdAt: "2026-06-21T09:00:00Z")
        )
        XCTAssertEqual(described.caption?.attribution, "Written by AI (vision-chat-2). It can be wrong.")
        XCTAssertEqual(DocumentCaption(text: "A lake.", model: "").attribution, "Written by AI. It can be wrong.")
    }

    func testAnAbsentEmptyOrOddDescriptionIsNone() throws {
        for extra in ["", #","caption":null"#, #","caption":7"#, #","caption":{"model":"m"}"#, #","caption":{"text":" ","model":"m"}"#] {
            XCTAssertNil(try document(extra).caption, extra)
        }
    }

    func testStatusOfTheDescriptions() throws {
        let status = try decode(ImageCaptionsStatus.self, """
        {"state":"describing","described":412,"images":3410,"model":"northstar/vision-chat-2",
        "recipient":"api.northstar.example","describeExisting":false,"waiting":2996,"failed":2,"someday":1}
        """)
        XCTAssertEqual(status, ImageCaptionsStatus(
            state: .describing,
            described: 412,
            images: 3410,
            model: "northstar/vision-chat-2",
            recipient: "api.northstar.example",
            describeExisting: false,
            waiting: 2996,
            failed: 2
        ))
        XCTAssertEqual(status.summary, "412 of \(3410.formatted()) pictures described")
        XCTAssertEqual(
            status.recipientLine,
            "Your gateway sends the small copies to api.northstar.example, which runs northstar/vision-chat-2."
        )
        let unknown = try decode(ImageCaptionsStatus.self, #"{"state":"napping"}"#)
        XCTAssertEqual(unknown.state, .unavailable)
        XCTAssertNil(unknown.recipientLine)
        XCTAssertEqual(unknown.summary, "Pictures can't be described right now. Your gateway will try again by itself.")
        let unavailable = try decode(ImageCaptionsStatus.self, #"{"state":"unavailable","reason":"Studio could not be reached."}"#)
        XCTAssertEqual(unavailable.summary, unknown.summary)
        XCTAssertEqual(unavailable.reason, "Studio could not be reached.")
    }

    func testAFinishedLibraryDoesNotLookUnfinished() throws {
        let ready = try decode(ImageCaptionsStatus.self, """
        {"state":"ready","described":7,"images":9,"nothing":2,"model":null,"describeExisting":true,"waiting":0,"failed":0}
        """)
        XCTAssertEqual(ready.summary, "7 pictures described")
        XCTAssertNil(ready.model)
        XCTAssertEqual(ready.fraction, 1)
        XCTAssertEqual(ImageCaptionsStatus(state: .describing, described: 3, images: 10, nothing: 2).fraction, 0.5)
        XCTAssertEqual(PictureCopy.nothingToSay(1), "The model had nothing to say about 1 picture.")
        XCTAssertEqual(PictureCopy.nothingToSay(3410), "The model had nothing to say about \(3410.formatted()) pictures.")
        XCTAssertEqual(ImageCaptionsStatus(state: .ready).summary, "No small copies yet. New pictures get one as they sync.")
        XCTAssertEqual(ImageCaptionsStatus(state: .ready).fraction, 0)
    }

    func testOnlyThePicturesTheModelIsAskedAboutCount() {
        let newOnly = ImageCaptionsStatus(
            state: .describing, described: 2, images: 1240, nothing: 1, describeExisting: false, waiting: 4, failed: 1
        )
        XCTAssertEqual(newOnly.summary, "2 of 8 pictures described")
        XCTAssertEqual(newOnly.fraction, 0.5)
    }

    func testDescribingAgainDoesNotReadAsIfDescriptionsHadGone() throws {
        let again = try decode(ImageCaptionsStatus.self, """
        {"state":"describing","described":0,"images":10,"waiting":10,"again":10,"failed":0}
        """)
        XCTAssertEqual(again.summary, "Describing again: 0 of 10 done")
        XCTAssertEqual(
            PictureCopy.againKeeps, "Each picture keeps its earlier description until the new one is written."
        )
        let summary = ImageCaptionsStatus(state: .describing, described: 0, images: 10)
        XCTAssertEqual(summary.detailed(by: again), again)
        XCTAssertEqual(summary.detailed(by: nil), summary)
        XCTAssertEqual(summary.detailed(by: ImageCaptionsStatus(state: .off, images: 10)), summary)
        let ready = ImageCaptionsStatus(state: .ready, described: 10, images: 10)
        XCTAssertEqual(ready.detailed(by: again), ready, "a finished run is not hidden by an older reading")
    }

    func testAModelAndTheExistingPicturesAreChosenInOneChange() async throws {
        let session = Session(["/admin/config": "{}"])
        try await admin(session).assignDescriber("anthropic/claude-example", describeExisting: false)
        XCTAssertEqual(session.requests.map(\.httpMethod), ["PATCH"])
        XCTAssertEqual(try body(session.requests.last), ["inference": [
            "assignments": ["image-captioner": "anthropic/claude-example"],
            "imageCaptions": ["describeExisting": false],
        ]] as NSDictionary)
    }

    func testDescribingAgainWaitsUntilTheModelAnsweredForEveryPicture() {
        XCTAssertTrue(ImageCaptionsStatus(state: .ready, described: 7, images: 9).canDescribeAgain)
        XCTAssertFalse(ImageCaptionsStatus(state: .ready).canDescribeAgain)
        for state in [ImageCaptionsStatus.State.off, .describing, .unavailable] {
            XCTAssertFalse(ImageCaptionsStatus(state: state, described: 7, images: 9).canDescribeAgain)
        }
    }

    /// An older gateway would describe every picture again instead.
    func testOnlyTheFailedPicturesAreTriedAgain() async throws {
        let ready = #"{"state":"ready","described":7,"images":9,"failed":2"#
        XCTAssertTrue(try decode(ImageCaptionsStatus.self, ready + #","retriesFailed":true}"#).canRetryFailed)
        XCTAssertFalse(try decode(ImageCaptionsStatus.self, ready + "}").canRetryFailed)
        XCTAssertFalse(ImageCaptionsStatus(state: .ready, images: 9, retriesFailed: true).canRetryFailed)
        XCTAssertFalse(ImageCaptionsStatus(state: .describing, images: 9, failed: 2, retriesFailed: true).canRetryFailed)

        let session = Session(["/admin/image-captions/redescribe": #"{"state":"describing","images":9,"waiting":2}"#])
        let status = try await admin(session).retryFailedImages()
        XCTAssertEqual(status.waiting, 2)
        let sent = try XCTUnwrap(session.requests.first)
        XCTAssertEqual(sent.httpMethod, "POST")
        XCTAssertEqual(sent.url?.path, "/admin/image-captions/redescribe")
        XCTAssertEqual(sent.url?.query, "only=failed")
        XCTAssertNil(sent.httpBody)
    }

    func testTheQuestionBeforeAModelGetsThePictures() {
        XCTAssertEqual(PictureCopy.describeExisting(1), "Describe the 1 existing picture too")
        XCTAssertEqual(PictureCopy.describeExisting(3410), "Describe the \(3410.formatted()) existing pictures too")
        XCTAssertEqual(
            PictureCopy.sendCopiesQuestion("api.northstar.example"), "Send small copies of your pictures to api.northstar.example?"
        )
        XCTAssertEqual(PictureCopy.useDescriberQuestion("vision-chat-2"), "Use vision-chat-2 for image descriptions?")
    }

    func testDescribingAgainAndTheExistingPicturesChoice() async throws {
        let session = Session(["/admin/image-captions/redescribe": #"{"state":"describing","described":0,"images":9}"#])
        let admin = try admin(session)
        let status = try await admin.describeImagesAgain()
        XCTAssertEqual(status.images, 9)
        try await admin.setDescribeExistingImages(false)
        XCTAssertEqual(session.requests.map(\.httpMethod), ["POST", "PATCH"])
        XCTAssertEqual(session.requests.last?.url?.path, "/admin/config")
        XCTAssertEqual(
            try body(session.requests.last),
            ["inference": ["imageCaptions": ["describeExisting": false]]] as NSDictionary
        )
    }

    // MARK: - Older pictures

    func testOlderPicturesDecodeAndAnOlderGatewayListsNone() async throws {
        let session = Session(["/admin/image-search": """
        {"state":"ready","olderPictures":[
        {"sourceId":"gmail:a","narrow":true,"state":"running","seen":40,"added":7},
        {"sourceId":"imessage:local","narrow":false,"state":"offered","seen":0,"added":0,"note":"whole-source"},
        {"sourceId":"whatsapp:b","narrow":true,"state":"offered","note":"may-miss-expired"},
        {"sourceId":"imap:c","narrow":true,"state":"waiting","seen":0,"added":0,"failed":3,"paused":true,"note":"may-miss-inline"},
        {"sourceId":"imap:e","narrow":true,"state":"failed","reason":"The server closed the connection."},
        {"sourceId":"imap:d","narrow":true,"state":"offered","note":"may-miss-tuesdays"},
        {"sourceId":"onedrive:f","narrow":true,"state":"done","failed":5,"gone":3,"note":"may-miss-cloud-only"},
        {"sourceId":"odd","state":"levitating"},{"narrow":true}]}
        """])
        let listed = try await admin(session).imageSearchDetail().olderPictures
        XCTAssertEqual(listed, [
            OlderPictures(sourceId: "gmail:a", narrow: true, state: .running, seen: 40, added: 7),
            OlderPictures(sourceId: "imessage:local", narrow: false, state: .offered, note: .wholeSource),
            OlderPictures(sourceId: "whatsapp:b", narrow: true, state: .offered, note: .mayMissExpired),
            OlderPictures(sourceId: "imap:c", narrow: true, state: .waiting, failed: 3, paused: true, note: .mayMissInline),
            OlderPictures(sourceId: "imap:e", narrow: true, state: .failed, reason: "The server closed the connection."),
            OlderPictures(sourceId: "imap:d", narrow: true, state: .offered),
            OlderPictures(sourceId: "onedrive:f", narrow: true, state: .done, failed: 5, gone: 3, note: .mayMissCloudOnly),
        ])
        let older = try await admin(Session(["/admin/image-search": #"{"state":"ready"}"#])).imageSearchDetail().olderPictures
        XCTAssertNil(older)
        let nothingToFetch = try await admin(Session(["/admin/image-search": #"{"olderPictures":[]}"#])).imageSearchDetail().olderPictures
        XCTAssertEqual(nothingToFetch, [])
    }

    @MainActor
    func testAFailedPressIsExplainedForItsOwnSourceUntilTheNextOne() async throws {
        let offered = listing(#","resyncModes":["in-place"],"resyncContents":[{"content":"pictures","narrow":true}]"#)
        var client: AdminClient? = try admin(Session(listing("")))
        let work = PictureWork { client }
        await work.includeOlder(sourceId)
        XCTAssertEqual(work.olderFailures, [sourceId: "This could not be started. Try again."])
        XCTAssertNil(work.failure)
        XCTAssertTrue(work.asking.isEmpty)
        client = try admin(Session(offered))
        await work.includeOlder(sourceId)
        XCTAssertEqual(work.olderFailures, [:])
    }

    // MARK: - Reading one kind of content again

    func testOnlyPicturesIsAlwaysSentInPlace() async throws {
        let session = Session(listing(#","resyncModes":["in-place"],"resyncContents":[{"content":"pictures","narrow":true}]"#))
        try await admin(session).resyncSource(sourceId: sourceId, content: .pictures)
        try await admin(session).resyncSource(sourceId: sourceId, content: .pictures, deviceId: "dev_1")
        XCTAssertEqual(session.requests.map(\.httpMethod), ["GET", "POST", "GET", "POST"])
        XCTAssertEqual(session.requests[1].url?.path, "/admin/sources/\(sourceId)/resync")
        XCTAssertEqual(try body(session.requests[1]), ["mode": "in-place", "content": "pictures"] as NSDictionary)
        XCTAssertEqual(
            try body(session.requests[3]),
            ["mode": "in-place", "content": "pictures", "deviceId": "dev_1"] as NSDictionary
        )
    }

    /// A gateway that ignores the field would read everything, and one that
    /// ignores the mode would delete first.
    func testNothingIsSentToAGatewayThatDoesNotOfferIt() async throws {
        for extra in [
            "", #","resyncModes":["in-place"]"#,
            #","resyncModes":["in-place"],"resyncContents":[{"content":"pdfs","narrow":true}]"#,
            #","resyncModes":["from-scratch"],"resyncContents":[{"content":"pictures","narrow":true}]"#,
        ] {
            let session = Session(listing(extra))
            do {
                try await admin(session).resyncSource(sourceId: sourceId, content: .pictures)
                XCTFail("sent a resync that was not offered")
            } catch {
                XCTAssertEqual(error as? SourceResyncError, .notOffered)
            }
            XCTAssertEqual(session.requests.map(\.httpMethod), ["GET"])
        }
    }

    func testAListingKeepsTheContentsThisBuildKnows() async throws {
        let session = Session(listing(#","resyncContents":[{"content":"pdfs","note":"whole-source"},{"content":"videos","narrow":true}]"#))
        let source = try await admin(session).listSources().first
        XCTAssertEqual(source?.resyncContents, [ResyncContentOffer(content: .pdfs, narrow: false, note: .wholeSource)])
        let older = try await admin(Session(listing(""))).listSources().first
        XCTAssertEqual(older?.resyncContents, [])
    }

    func testStoppingNamesTheSourceAndTheContent() async throws {
        let session = Session()
        try await admin(session).stopContentPass(sourceId: sourceId, content: .pictures)
        XCTAssertEqual(session.requests.first?.httpMethod, "POST")
        XCTAssertEqual(session.requests.first?.url?.path, "/admin/sources/\(sourceId)/content-passes/pictures/cancel")
    }

    // MARK: - Pictures of linked documents

    func testLinkedDocumentsCarryTheirPicture() throws {
        func outbound(_ extra: String) throws -> OutboundRef {
            try decode(
                OutboundRef.self,
                #"{"linkType":"contains","rawTarget":"a","normalizedTarget":"a","targetDocId":"photo-1"\#(extra)}"#
            )
        }
        let picture = #","preview":{"url":"/documents/photo-1/preview","contentType":"image/jpeg","width":4,"height":3,"#
            + #""capturedAt":"2026-06-20T10:41:00Z"}"#
        XCTAssertEqual(try outbound(picture).preview?.url, "/documents/photo-1/preview")
        XCTAssertNil(try outbound("").preview)
        XCTAssertNil(try outbound(#","preview":"soon""#).preview, "an odd picture never loses the link")
        let inbound = try decode(
            InboundRef.self,
            #"{"sourceDocId":"m","sourceTitle":"Mail","sourceSourceId":"gmail:a","linkType":"contains"\#(picture)}"#
        )
        XCTAssertNotNil(inbound.preview)
    }

    private struct Asked: Decodable, Equatable {
        let ids: [String]
        let summary: Bool
    }

    /// Answers as the gateway does: only the full reply carries what a model wrote.
    private final class BulkGateway: URLSessionLike, @unchecked Sendable {
        private let lock = NSLock()
        private var stored: [Asked] = []
        private let fullStatus: Int

        init(fullStatus: Int = 200) {
            self.fullStatus = fullStatus
        }

        var asked: [Asked] {
            lock.withLock { stored }
        }

        func data(for request: URLRequest) async throws -> (Data, URLResponse) {
            let body = try JSONDecoder().decode(Asked.self, from: XCTUnwrap(request.httpBody))
            lock.withLock { stored.append(body) }
            let caption = body.summary ? "" : #","caption":{"text":"A lake.","model":"m"}"#
            let preview = #""preview":{"url":"/documents/photo-1/preview","contentType":"image/jpeg","width":768,"height":576,"#
                + #""capturedAt":"2026-06-20T10:41:00Z"}"#
            let reply = #"{"docs":{"photo-1":{"id":"photo-1",\#(preview)\#(caption)},"mail-1":{"id":"mail-1"}}}"#
            let response = try XCTUnwrap(HTTPURLResponse(
                url: XCTUnwrap(request.url), statusCode: body.summary ? 200 : fullStatus, httpVersion: "HTTP/1.1", headerFields: [:]
            ))
            return (Data(reply.utf8), response)
        }

        func client() throws -> SearchClient {
            try SearchClient(
                baseURL: XCTUnwrap(URL(string: "https://gateway.example.com:7600")), token: "read", session: self
            )
        }
    }

    func testDescriptionsAreAskedOnlyForThePicturesThatShowThem() async throws {
        let gateway = BulkGateway()
        let client = try gateway.client()
        let plain = try await client.documentPictures(ids: ["photo-1", "mail-1"])
        XCTAssertEqual(Array(plain.previews.keys), ["photo-1"])
        XCTAssertTrue(plain.captions.isEmpty)
        XCTAssertEqual(gateway.asked, [Asked(ids: ["photo-1", "mail-1"], summary: true)])

        let described = try await client.documentPictures(ids: ["photo-1", "mail-1"], described: true)
        XCTAssertEqual(described.previews, plain.previews)
        XCTAssertEqual(described.captions, ["photo-1": DocumentCaption(text: "A lake.", model: "m")])
        XCTAssertEqual(gateway.asked.last, Asked(ids: ["photo-1"], summary: false))
    }

    func testPicturesStandWhenTheirDescriptionsCannotBeRead() async throws {
        let pictures = try await BulkGateway(fullStatus: 500).client().documentPictures(ids: ["photo-1"], described: true)
        XCTAssertEqual(Array(pictures.previews.keys), ["photo-1"])
        XCTAssertTrue(pictures.captions.isEmpty)
    }

    private func passes(_ json: String) throws -> [SourceContentPass] {
        let row = #"""
        {"id":"drive:maya","type":"drive","accountId":"maya","deviceId":"dev_mac","config":{},
         "enabled":true,"createdAt":1,"updatedAt":1,"contentPasses":\#(json)}
        """#
        return try JSONDecoder().decode(SourceRecord.self, from: Data(row.utf8)).contentPasses
    }

    func testASourceSaysHowReadingItsPicturesOrPDFsGoes() throws {
        XCTAssertEqual(try passes("null"), [])
        let read = try passes("""
        [{"content":"pdfs","state":"running","seen":1240,"added":12},{"content":"pictures","state":"done","seen":3},
         {"content":"sounds","state":"running"},{"content":"pictures","state":"unheard-of"}]
        """)
        XCTAssertEqual(read.map(\.content), [.pdfs, .pictures])
        XCTAssertEqual(read.map(\.isOpen), [true, false])
        let pdfs = try XCTUnwrap(read.first)
        XCTAssertEqual(pdfs.title, "Only PDFs")
        XCTAssertEqual(pdfs.lines(paused: false), ["\(1240.formatted()) checked, 12 added"])
        XCTAssertEqual(pdfs.lines(paused: true), ["The source is paused. This continues when you resume it."])
        XCTAssertEqual(pdfs.buttonTitle, "Stop")
        XCTAssertEqual(pdfs.buttonLabel(source: "Drive"), "Stop “Only PDFs” for Drive")
    }

    func testAReadingThatStoppedEarlySaysWhyAndCanBeTriedAgain() throws {
        let failed = try XCTUnwrap(passes(
            #"[{"content":"pdfs","state":"failed","seen":3,"added":1,"failed":2,"reason":"The service is offline."}]"#
        ).first)
        XCTAssertEqual(failed.lines(paused: false), [
            "It stopped before the end: The service is offline.",
            "The PDFs already fetched are kept.",
            "2 PDFs could not be fetched.",
        ])
        let someGone = try XCTUnwrap(passes(#"[{"content":"pdfs","state":"failed","failed":3,"gone":1}]"#).first)
        XCTAssertEqual(someGone.lines(paused: false).suffix(2), ["2 PDFs could not be fetched.", "1 PDF is no longer available."])
        let allGone = try XCTUnwrap(passes(#"[{"content":"pictures","state":"failed","failed":4,"gone":4}]"#).first)
        XCTAssertEqual(allGone.lines(paused: false).suffix(1), ["4 pictures are no longer available."])
        XCTAssertEqual(allGone.lines(paused: false).count, 2)
        XCTAssertEqual(allGone.buttonTitle, "Try again", "the pass itself stopped early")
        XCTAssertEqual(failed.buttonTitle, "Try again")
        XCTAssertEqual(failed.buttonLabel(source: "Drive"), "Try “Only PDFs” again for Drive")
        let unexplained = SourceContentPass(content: .pictures, state: .failed)
        XCTAssertEqual(unexplained.lines(paused: false), ["It stopped before the end. What it brought stays."])
    }

    func testAReadingCarriedByOneOfEverythingHasNoStop() throws {
        let whole = try XCTUnwrap(passes(#"[{"content":"pictures","state":"waiting","whole":true}]"#).first)
        XCTAssertEqual(whole.title, "Reading everything again for pictures")
        XCTAssertEqual(whole.lines(paused: false), ["Waiting to start", "This source is read in one go and can't be stopped."])
        XCTAssertNil(whole.buttonTitle)
    }
}
