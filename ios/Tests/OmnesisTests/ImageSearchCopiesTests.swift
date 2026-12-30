// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

/// Reading every picture again and deleting a source's small copies, from the
/// gateway's list to the words that ask first.
@MainActor
final class ImageSearchCopiesTests: XCTestCase {
    private final class Session: URLSessionLike, @unchecked Sendable {
        private let lock = NSLock()
        private var stored: [URLRequest] = []
        private let detail: String
        private let refuses: Bool

        init(_ detail: String, refuses: Bool = false) {
            self.detail = detail
            self.refuses = refuses
        }

        /// What was asked for, without the reads that follow it.
        var changes: [String] {
            lock.withLock { stored }.filter { $0.httpMethod != "GET" }.map { request in
                let url = request.url.flatMap { URLComponents(url: $0, resolvingAgainstBaseURL: false) }
                let source = url?.queryItems?.first { $0.name == "sourceId" }?.value
                return [request.httpMethod, url?.path, source].compactMap(\.self).joined(separator: " ")
            }
        }

        func data(for request: URLRequest) async throws -> (Data, URLResponse) {
            lock.withLock { stored.append(request) }
            let url = try XCTUnwrap(request.url)
            let refused = refuses && request.httpMethod != "GET"
            let response = try XCTUnwrap(
                HTTPURLResponse(url: url, statusCode: refused ? 503 : 200, httpVersion: "HTTP/1.1", headerFields: [:])
            )
            return (Data((url.path == "/admin/image-search" ? detail : "{}").utf8), response)
        }
    }

    private let sourceId = "gmail:maya.reeves@example.org"
    private let detail = """
    {"state":"indexing","model":"studio/Qwen3-VL-Embedding-2B","images":1241,"embedded":12,"bytes":2048,"deletesCopies":true,
    "sources":[{"sourceId":"gmail:maya.reeves@example.org","images":1240,"bytes":81500000},
    {"sourceId":"photos:local","images":1,"bytes":2048},{"sourceId":"imap:empty","images":0,"bytes":0},{"images":3}],
    "olderPictures":[]}
    """

    private func work(_ session: Session) throws -> PictureWork {
        let client = try AdminClient(
            baseURL: XCTUnwrap(URL(string: "https://gateway.example.com:7600")), token: "admin", session: session
        )
        return PictureWork { client }
    }

    func testThePageListsTheSourcesThatHaveCopies() async throws {
        let work = try work(Session(detail))
        await work.refresh()
        XCTAssertEqual(work.copies, [
            KeptPictureCopies(sourceId: sourceId, images: 1240, bytes: 81_500_000),
            KeptPictureCopies(sourceId: "photos:local", images: 1, bytes: 2048),
        ])
        XCTAssertTrue(work.deletesCopies)
        XCTAssertEqual(work.search?.embedded, 12)
        XCTAssertTrue(work.isMoving, "the numbers are followed closely while the model reads")
        XCTAssertEqual(work.older, [])
    }

    func testAGatewayThatDoesNotSayItDeletesCopiesOnlyListsThem() async throws {
        let work = try work(Session(#"{"state":"ready","sources":[{"sourceId":"photos:local","images":1,"bytes":2048}]}"#))
        await work.refresh()
        XCTAssertEqual(work.copies.map(\.sourceId), ["photos:local"])
        XCTAssertFalse(work.deletesCopies)
        XCTAssertNil(work.older)
    }

    func testTheButtonsAskForExactlyOneThing() async throws {
        let session = Session(detail)
        let work = try work(session)
        await work.readImagesAgain()
        await work.deleteCopies(sourceId)
        XCTAssertEqual(session.changes, ["POST /admin/image-search/reembed", "DELETE /admin/image-search/copies \(sourceId)"])
        XCTAssertNil(work.readingAgainFailure)
        XCTAssertEqual(work.copiesFailures, [:])
        XCTAssertFalse(work.readingAgain)
        XCTAssertTrue(work.deletingCopies.isEmpty)
    }

    func testAFailedPressIsExplainedWhereItWasMade() async throws {
        let work = try work(Session(detail, refuses: true))
        await work.deleteCopies(sourceId)
        XCTAssertEqual(Array(work.copiesFailures.keys), [sourceId])
        XCTAssertNil(work.readingAgainFailure)
        await work.readImagesAgain()
        XCTAssertNotNil(work.readingAgainFailure)
        XCTAssertFalse(work.readingAgain)
    }

    func testOnlyAModelWithCopiesCanReadThemAgain() {
        XCTAssertTrue(ImageSearchStatus(state: .ready, images: 3).canReadAgain)
        XCTAssertTrue(ImageSearchStatus(state: .indexing, images: 3).canReadAgain)
        XCTAssertFalse(ImageSearchStatus(state: .ready).canReadAgain)
        XCTAssertFalse(ImageSearchStatus(state: .off, images: 3).canReadAgain)
        XCTAssertFalse(ImageSearchStatus(state: .unavailable, images: 3).canReadAgain)
    }

    func testTheWordsSayWhatItCostsAndWhoDecides() {
        XCTAssertFalse(ImageSearchCopy.readAgainMessage(paid: false).contains("paid service"))
        XCTAssertTrue(ImageSearchCopy.readAgainMessage(paid: true).hasSuffix("A paid service charges for every picture."))
        let kept = ImageSearchCopy.deleteMessage(sentByDevice: false, keepsDescriptions: true)
        XCTAssertTrue(kept.contains("“Keep small image copies”"))
        XCTAssertTrue(kept.hasSuffix("Image descriptions already written stay."))
        let sent = ImageSearchCopy.deleteMessage(sentByDevice: true, keepsDescriptions: false)
        XCTAssertTrue(sent.hasSuffix("turn off “Find photos by what they show” on the phone."))
        XCTAssertEqual(ImageSearchCopy.size(KeptPictureCopies(sourceId: "photos:local", images: 1, bytes: 2048)), "1 picture · 2.0 KB")
        XCTAssertEqual(
            ImageSearchCopy.size(KeptPictureCopies(sourceId: "photos:local", images: 1240, bytes: 2048)),
            "\(1240.formatted()) pictures · 2.0 KB"
        )
    }
}
