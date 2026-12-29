// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

final class ImageSearchWireTests: XCTestCase {
    private final class Session: URLSessionLike, @unchecked Sendable {
        private let lock = NSLock()
        private var stored: [URLRequest] = []
        private let status: Int
        private let body: String
        private let headers: [String: String]

        init(status: Int = 200, body: String = "{}", headers: [String: String] = [:]) {
            self.status = status
            self.body = body
            self.headers = headers
        }

        var requests: [URLRequest] {
            lock.withLock { stored }
        }

        func data(for request: URLRequest) async throws -> (Data, URLResponse) {
            lock.withLock { stored.append(request) }
            let url = try XCTUnwrap(request.url)
            let response = try XCTUnwrap(HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: headers))
            return (Data(body.utf8), response)
        }
    }

    private let baseURL = URL(string: "https://gateway.example.com:7600")!

    // MARK: - Status

    func testStatusDecodesImageSearch() throws {
        let json = """
        {"state":"indexing","model":"studio/qwen3-vl","remote":true,"recipient":"api.example.com",
         "images":3410,"embedded":1876,"failed":2,"bytes":90210,"servingPrevious":true,"someday":"ignored"}
        """
        let status = try JSONDecoder().decode(ImageSearchStatus.self, from: Data(json.utf8))
        XCTAssertEqual(status, ImageSearchStatus(
            state: .indexing,
            model: "studio/qwen3-vl",
            remote: true,
            recipient: "api.example.com",
            images: 3410,
            embedded: 1876,
            failed: 2,
            bytes: 90210,
            servingPrevious: true
        ))
        XCTAssertEqual(status.summary, "\(1876.formatted()) of \(3410.formatted()) pictures searchable on your gateway, from all sources")
    }

    func testAStateThisBuildDoesNotKnowClaimsNothing() throws {
        let status = try JSONDecoder().decode(ImageSearchStatus.self, from: Data(#"{"state":"napping","model":null}"#.utf8))
        XCTAssertEqual(status.state, .unavailable)
        XCTAssertNil(status.model)
    }

    func testTheSnapshotSaysWhetherTheGatewayHasImageSearch() throws {
        func snapshot(_ extra: String) throws -> StatusSnapshot {
            try JSONDecoder().decode(StatusSnapshot.self, from: Data(#"{"documents":{"total":12,"bySource":{}}\#(extra)}"#.utf8))
        }
        XCTAssertNil(try snapshot("").imageSearch)
        XCTAssertEqual(try snapshot(#","imageSearch":{"state":"off","images":7}"#).imageSearch?.images, 7)
        XCTAssertNil(try snapshot(#","imageSearch":"soon""#).imageSearch, "an unreadable block hides the feature, not the status")
    }

    // MARK: - Search

    func testOnlyPicturesIsAskedForAndOlderGatewaysGetTheOrdinaryRequest() async throws {
        for only in [false, true] {
            let session = Session(status: 200, body: #"{"results":[],"imageMatches":7}"#)
            let response = try await SearchClient(baseURL: baseURL, token: "read", session: session)
                .search(text: "red bicycle", imagesOnly: only)
            XCTAssertEqual(response.imageMatches, 7)
            let sent = try XCTUnwrap(session.requests.last?.httpBody)
            let body = try XCTUnwrap(JSONSerialization.jsonObject(with: sent) as? [String: Any])
            XCTAssertEqual(body["imagesOnly"] as? Bool, only ? true : nil)
        }
    }

    func testPicturesAreOfferedOnlyWhenTheTopOfTheListShowsFewer() throws {
        func offered(_ count: String, matchesAt places: Set<Int>) throws -> Int? {
            let rows = (0 ..< 12).map { place in
                """
                {"documentId":"d\(place)","sourceId":"s","documentType":"photo","title":"Photo",
                 "sourceCreatedAt":"2026-11-14T08:00:00Z","chunkText":"","score":1,
                 "imageMatch":\(places.contains(place))}
                """
            }
            let json = "{\"results\":[\(rows.joined(separator: ","))]\(count)}"
            return try JSONDecoder().decode(SearchResponse.self, from: Data(json.utf8)).imageMatchesToOffer
        }
        XCTAssertEqual(try offered(#","imageMatches":3"#, matchesAt: [0, 11]), 3)
        XCTAssertNil(try offered(#","imageMatches":2"#, matchesAt: [0, 1]))
        XCTAssertNil(try offered(#","imageMatches":0"#, matchesAt: []))
        XCTAssertNil(try offered("", matchesAt: [0]), "an older gateway counts nothing")
    }

    func testSearchDecodesTheImageMatchAndLeavesOlderRowsAlone() throws {
        func item(_ extra: String) throws -> SearchResultItem {
            let json = """
            {"results":[{"documentId":"doc-1","sourceId":"web","documentType":"page","title":"Example page",
            "sourceCreatedAt":"2026-11-14T08:00:00Z","chunkText":"Body","score":0.5\(extra)}]}
            """
            return try XCTUnwrap(JSONDecoder().decode(SearchResponse.self, from: Data(json.utf8)).results.first)
        }
        XCTAssertFalse(try item("").imageMatch)
        XCTAssertFalse(try item(#","imageMatch":"yes""#).imageMatch)
        let matched = try item(#","imageMatch":true,"scoreBreakdown":{"imageRank":3}"#)
        XCTAssertTrue(matched.imageMatch)
        XCTAssertEqual(matched.scoreBreakdown?.imageRank, 3)
    }

    // MARK: - Pictures of cited documents

    func testCitedPicturesAreReadInOneRequestAndMissingOnesAreLeftOut() async throws {
        let session = Session(body: """
        {"docs":{"photo-1":{"id":"photo-1","preview":{"url":"/documents/photo-1/preview","contentType":"image/jpeg",
        "width":768,"height":576,"capturedAt":"2026-06-20T10:41:00Z"}},"mail-1":{"id":"mail-1"},"odd":{"preview":7}}}
        """)
        let client = SearchClient(baseURL: baseURL, token: "read", session: session)
        let previews = try await client.documentPreviews(ids: ["photo-1", "mail-1", "odd", "gone"])
        XCTAssertEqual(Array(previews.keys), ["photo-1"])
        XCTAssertEqual(previews["photo-1"]?.width, 768)
        let request = try XCTUnwrap(session.requests.first)
        XCTAssertEqual(session.requests.count, 1)
        XCTAssertEqual(request.httpMethod, "POST")
        XCTAssertEqual(request.url?.path, "/documents/bulk")
        let body = try XCTUnwrap(JSONSerialization.jsonObject(with: XCTUnwrap(request.httpBody)) as? [String: Any])
        XCTAssertEqual(body["ids"] as? [String], ["photo-1", "mail-1", "odd", "gone"])
        XCTAssertEqual(body["summary"] as? Bool, true)
    }

    func testMoreDocumentsThanOneRequestTakesAreSplit() async throws {
        let session = Session(body: #"{"docs":{}}"#)
        let client = SearchClient(baseURL: baseURL, token: "read", session: session)
        _ = try await client.documentPreviews(ids: (0 ..< 230).map { "doc-\($0)" })
        XCTAssertEqual(session.requests.count, 3)
        _ = try await client.documentPreviews(ids: [])
        XCTAssertEqual(session.requests.count, 3)
    }

    // MARK: - Sending copies

    private let upload = DocumentPreviewUpload(
        providerId: "photos:local",
        sourceId: "photos:local",
        externalId: "photo-1",
        contentType: "image/jpeg",
        width: 768,
        height: 576,
        capturedAt: "2026-06-20T10:41:00Z",
        image: Data([1, 2, 3])
    )

    func testACopyIsSentAsTheGatewayReadsIt() async throws {
        let session = Session()
        let client = GatewayClient(baseURL: baseURL, token: "write", session: session)
        let result = try await client.putDocumentPreview(upload, unmeteredOnly: true)
        XCTAssertEqual(result, .accepted)
        let request = try XCTUnwrap(session.requests.first)
        XCTAssertEqual(request.httpMethod, "PUT")
        XCTAssertEqual(request.url?.path, "/documents/preview")
        XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer write")
        XCTAssertFalse(request.allowsExpensiveNetworkAccess)
        XCTAssertFalse(request.allowsConstrainedNetworkAccess)
        let body = try XCTUnwrap(JSONSerialization.jsonObject(with: XCTUnwrap(request.httpBody)) as? [String: Any])
        XCTAssertEqual(body["image"] as? String, "AQID")
        XCTAssertEqual(body["externalId"] as? String, "photo-1")
        XCTAssertEqual(body["width"] as? Int, 768)

        _ = try await client.putDocumentPreview(upload, unmeteredOnly: false)
        XCTAssertEqual(session.requests.last?.allowsExpensiveNetworkAccess, true)
    }

    func testEveryAnswerHasItsMeaning() {
        func result(_ status: Int, _ code: String? = nil, retryAfter: String? = nil) -> DocumentPreviewUploadResult {
            GatewayClient.previewUploadResult(status: status, code: code, retryAfter: retryAfter)
        }
        XCTAssertEqual(result(200), .accepted)
        XCTAssertEqual(result(404, "PREVIEW_DOCUMENT_NOT_FOUND"), .documentMissing)
        XCTAssertEqual(result(409, "PREVIEWS_NOT_ACCEPTED"), .notKept)
        XCTAssertEqual(result(409, "PREVIEWS_UNAVAILABLE"), .notKept)
        XCTAssertEqual(result(410), .documentDeleted)
        XCTAssertEqual(result(400), .refused)
        XCTAssertEqual(result(413), .refused)
        XCTAssertEqual(result(429, retryAfter: "30"), .busy(retryAfter: 30))
        XCTAssertEqual(result(503), .busy(retryAfter: nil))
        XCTAssertEqual(result(507, retryAfter: "soon"), .outOfSpace(retryAfter: nil))
        for status in [401, 404, 409, 500] {
            XCTAssertEqual(result(status), .failed, "\(status)")
        }
    }

    func testTheErrorCodeAndRetryAfterAreReadFromTheAnswer() async throws {
        let missing = Session(status: 404, body: #"{"error":"No such document","code":"PREVIEW_DOCUMENT_NOT_FOUND"}"#)
        let first = try await GatewayClient(baseURL: baseURL, token: "w", session: missing).putDocumentPreview(upload, unmeteredOnly: false)
        XCTAssertEqual(first, .documentMissing)
        let full = Session(status: 507, body: "{}", headers: ["Retry-After": "120"])
        let second = try await GatewayClient(baseURL: baseURL, token: "w", session: full).putDocumentPreview(upload, unmeteredOnly: false)
        XCTAssertEqual(second, .outOfSpace(retryAfter: 120))
    }

    func testRetryAfterMayBeADate() throws {
        let now = Date(timeIntervalSince1970: 1_780_000_000)
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = TimeZone(identifier: "GMT")
        formatter.dateFormat = "EEE, dd MMM yyyy HH:mm:ss 'GMT'"
        let later = formatter.string(from: now.addingTimeInterval(90))
        XCTAssertEqual(try XCTUnwrap(GatewayClient.delay(fromRetryAfter: later, now: now)), 90, accuracy: 0.001)
        XCTAssertEqual(GatewayClient.delay(fromRetryAfter: "-5"), 0)
        XCTAssertNil(GatewayClient.delay(fromRetryAfter: "later"))
    }

    func testDeletingCopiesNamesTheSource() async throws {
        let session = Session(body: #"{"deleted":42}"#)
        let deleted = try await GatewayClient(baseURL: baseURL, token: "write", session: session)
            .deleteDocumentPreviews(sourceId: "photos:local")
        XCTAssertEqual(deleted, 42)
        let request = try XCTUnwrap(session.requests.first)
        XCTAssertEqual(request.httpMethod, "DELETE")
        XCTAssertEqual(request.url?.absoluteString, "https://gateway.example.com:7600/documents/previews?sourceId=photos:local")
        do {
            _ = try await GatewayClient(baseURL: baseURL, token: "write", session: Session(status: 500))
                .deleteDocumentPreviews(sourceId: "photos:local")
            XCTFail("a failed deletion must throw")
        } catch {}
    }

    // MARK: - What the settings page says

    func testStatusLines() {
        let ready = ImageSearchStatus(state: .ready, model: "studio/qwen3-vl", images: 14, embedded: 12, failed: 2)
        let done = PhotoCopiesStatusLines(isOn: true, tally: PhotoCopyTally(sent: 12), imageSearch: ready)
        XCTAssertNil(done.phone)
        XCTAssertNil(done.waiting)
        XCTAssertNil(done.remote)
        XCTAssertEqual(done.gateway, "12 pictures searchable on your gateway, from all sources")
        XCTAssertNil(done.cost)
        XCTAssertNil(done.chooseModel)

        let backlog = PhotoCopyTally(sent: 3, waiting: 9)
        let metered = PhotoCopiesStatusLines(isOn: true, tally: backlog, network: .metered, imageSearch: ready)
        XCTAssertEqual(metered.phone, "3 of 12 small copies sent from this iPhone")
        XCTAssertEqual(metered.waiting, "The rest are sent when this iPhone is on Wi-Fi.")
        XCTAssertEqual(
            PhotoCopiesStatusLines(isOn: true, tally: backlog, network: .offline, imageSearch: ready).waiting,
            "Waiting for a network connection."
        )
        let refused = PhotoCopyHold(reason: .notKept, until: Date())
        XCTAssertEqual(
            PhotoCopiesStatusLines(isOn: true, tally: PhotoCopyTally(ready: 4), hold: refused, imageSearch: ready).waiting,
            "Your gateway is set not to keep small copies of photos."
        )
        let full = PhotoCopyHold(reason: .outOfSpace, until: Date())
        XCTAssertEqual(
            PhotoCopiesStatusLines(isOn: true, tally: PhotoCopyTally(ready: 4), hold: full, imageSearch: ready).waiting,
            "Your gateway is low on storage. Sending continues when there is room."
        )
    }

    func testAGatewayNotReachedYetIsNotCalledTooOld() {
        XCTAssertEqual(
            PhotoCopiesStatusLines(isOn: true, gatewayWasReached: false, imageSearch: nil).gateway,
            "Your gateway cannot be reached."
        )
        XCTAssertEqual(
            PhotoCopiesStatusLines(isOn: true, imageSearch: nil).gateway,
            "This gateway cannot search pictures. Update it to use the small copies."
        )
    }

    func testTheCostAndTheMissingModelAreSaidBeforeTurningOn() {
        let noModel = PhotoCopiesStatusLines(isOn: false, imageSearch: ImageSearchStatus(state: .off))
        XCTAssertEqual(
            noModel.cost,
            "Copies are about 60 KB each. Existing photos are sent over Wi-Fi and can take hours or days."
        )
        XCTAssertEqual(noModel.chooseModel, "Your gateway has no image search model yet. Choose one in Models.")
        XCTAssertNil(PhotoCopiesStatusLines(isOn: false, imageSearch: ImageSearchStatus(state: .ready)).chooseModel)
        let on = PhotoCopiesStatusLines(isOn: true, imageSearch: ImageSearchStatus(state: .off))
        XCTAssertNotNil(on.chooseModel)
        XCTAssertNil(on.gateway, "the missing model is said once")
    }

    func testStatusLinesNameWhoReceivesTheCopiesEvenBeforeTurningOn() {
        let remote = ImageSearchStatus(state: .ready, model: "northstar/embed-3", remote: true)
        let off = PhotoCopiesStatusLines(isOn: false, imageSearch: remote)
        XCTAssertEqual(off.remote, "Your gateway sends the small copies to northstar/embed-3 to make them searchable.")
        XCTAssertNil(off.gateway)
        let named = ImageSearchStatus(state: .ready, model: "northstar/embed-3", remote: true, recipient: "api.example.com")
        XCTAssertEqual(
            PhotoCopiesStatusLines(isOn: false, imageSearch: named).remote,
            "Your gateway sends the small copies to api.example.com, which runs northstar/embed-3."
        )
        XCTAssertNil(PhotoCopiesStatusLines(isOn: false, imageSearch: nil).waiting)
        XCTAssertNotNil(PhotoCopiesStatusLines(isOn: false, isDeletionPending: true, imageSearch: remote).waiting)
    }

    // MARK: - Choosing a model

    func testOnlyAModelOnTheGatewaysMachineNeedsNoConfirmation() {
        let overview = ModelsOverview(
            assignmentDisplays: [:],
            capabilities: [],
            inference: InferenceOverview(
                backends: [
                    "here": BackendStatus(type: "http", status: "ok", url: "http://127.0.0.1:8001/v1", models: []),
                    "there": BackendStatus(type: "http", status: "ok", url: "https://api.example.com/v1", models: []),
                ],
                assignments: [:]
            ),
            catalog: [],
            installed: []
        )
        func recipient(_ value: String) -> String? {
            ModelManagement.imageCopiesRecipient(
                ModelManagement.PickerOption(id: value, providerId: "http", label: value, detail: "", apply: .assign(value: value)),
                overview: overview
            )
        }
        XCTAssertNil(recipient("here/qwen3-vl"))
        XCTAssertEqual(recipient("there/embed-3"), "api.example.com")
        XCTAssertEqual(recipient("unknown/embed-3"), "unknown")
    }
}
