// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

/// The work waiting for each model: how it reads off the wire, what it says,
/// and when the gateway is asked.
@MainActor
final class ModelPendingTests: XCTestCase {
    private final class Session: URLSessionLike, @unchecked Sendable {
        private let lock = NSLock()
        private var asked: [String] = []
        private let reply: String

        init(_ reply: String) {
            self.reply = reply
        }

        var paths: [String] {
            lock.withLock { asked }
        }

        func data(for request: URLRequest) async throws -> (Data, URLResponse) {
            let url = try XCTUnwrap(request.url)
            lock.withLock { asked.append(url.path) }
            let response = try XCTUnwrap(HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: [:]))
            return (Data(reply.utf8), response)
        }
    }

    private struct Unreachable: Error {}

    private let advertised = GatewayCapabilities(modelPending: GatewayCapabilityRange(min: 1, max: 1))

    private func admin(_ session: Session) throws -> AdminClient {
        try AdminClient(baseURL: XCTUnwrap(URL(string: "https://gateway.example.com:7600")), token: "admin", session: session)
    }

    private func read(_ json: String) async throws -> [ModelPending] {
        try await admin(Session(json)).modelPending()
    }

    private func work(
        _ state: ModelPending.State, _ pending: Int, _ unit: ModelPending.Unit = .document, of total: Int? = nil, role: String = "embedder"
    )
        -> ModelPending {
        ModelPending(role: role, state: state, pending: pending, unit: unit, total: total)
    }

    // MARK: Wire

    func testTheGatewaysReply() async throws {
        let file = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("wire-fixtures/model-pending.json")
        let session = try Session(String(contentsOf: file, encoding: .utf8))
        let roles = try await admin(session).modelPending()
        XCTAssertEqual(session.paths, ["/admin/models/pending"])
        XCTAssertEqual(roles, [
            work(.working, 1240, of: 98000),
            work(.working, 5600, .picture, of: 9000, role: "image-embedder"),
            work(.paused, 7150, .picture, of: 9000, role: "image-captioner"),
            work(.working, 12, .recording, role: "transcriber"),
            work(.working, 3, .file, role: "ocr"),
        ])
    }

    func testAnEntryThatCannotBeReadLosesOnlyItself() async throws {
        let roles = try await read("""
        {"roles":[7,{"role":"embedder","state":"working"},{"state":"working","pending":4,"unit":"file"},
        {"role":"agent","state":"working","pending":4,"unit":"file"},
        {"role":"ocr","state":"working","pending":3,"unit":"file","total":"many","someday":1}]}
        """)
        XCTAssertEqual(roles, [work(.working, 3, .file, role: "ocr")])
        let empty = try await read("{}")
        XCTAssertEqual(empty, [])
    }

    func testAnUnknownStateClaimsNothingAndAnUnknownUnitIsAnItem() async throws {
        let roles = try await read("""
        {"roles":[{"role":"embedder","state":"dreaming","pending":9,"unit":"document"},
        {"role":"ocr","state":"working","pending":1200,"unit":"page"},{"role":"transcriber","state":"working","pending":1}]}
        """)
        XCTAssertEqual(roles.map(\.state), [.idle, .working, .working])
        XCTAssertEqual(roles.map(\.listLine), [nil, "\(1200.formatted()) items waiting", "1 item waiting"])
    }

    // MARK: Words

    func testWhatEachUnitSays() {
        let units: [(ModelPending.Unit, String)] = [
            (.document, "document"), (.picture, "picture"), (.recording, "recording"), (.file, "file"), (.item, "item"),
        ]
        for (unit, word) in units {
            XCTAssertEqual(work(.working, 1, unit).headline, "1 \(word) waiting")
            XCTAssertEqual(work(.paused, 1240, unit).headline, "\(1240.formatted()) \(word)s waiting")
            XCTAssertEqual(work(.off, 1, unit).headline, "1 \(word) waiting for a model")
            XCTAssertEqual(work(.off, 12, unit).headline, "12 \(word)s waiting for a model")
        }
    }

    func testWhatEachStateSays() {
        let working = work(.working, 1240, of: 98000)
        XCTAssertEqual(working.listLine, "\(1240.formatted()) documents waiting")
        XCTAssertEqual(working.progress, "\(96760.formatted()) of \(98000.formatted()) done")
        XCTAssertEqual(try XCTUnwrap(working.fraction), 96760.0 / 98000, accuracy: 0.0001)
        XCTAssertNil(working.pausedNote)

        let paused = work(.paused, 1240, of: 98000)
        XCTAssertEqual(paused.listLine, working.listLine)
        XCTAssertEqual(paused.progress, working.progress)
        XCTAssertEqual(paused.fraction, working.fraction)
        XCTAssertEqual(paused.pausedNote, "Work continues when the model is available again.")

        let idle = work(.idle, 0, of: 98000)
        XCTAssertNil(idle.listLine)
        XCTAssertEqual(idle.headline, "Nothing waiting")
        XCTAssertNil(idle.progress)
        XCTAssertNil(idle.fraction)

        XCTAssertEqual(work(.off, 12, .recording).listLine, "12 recordings waiting for a model")
        XCTAssertNil(work(.off, 12, of: 90).fraction)
        XCTAssertNil(work(.off, 0).listLine)
        XCTAssertNil(work(.off, 0).headline)
        XCTAssertEqual(work(.working, 0), work(.idle, 0), "A model with nothing left is not at work")
    }

    func testOnlyATotalMakesABar() {
        XCTAssertNil(work(.working, 12, .recording).fraction)
        XCTAssertNil(work(.working, 12, .recording).progress)
        XCTAssertNil(work(.working, 12, of: 0).fraction)
        XCTAssertEqual(work(.working, 12, of: 10).fraction, 0)
        XCTAssertEqual(work(.working, 12, of: 10).progress, "0 of 10 done")
    }

    func testOnlyFilesSayWhatIsNotCounted() {
        for state in [ModelPending.State.working, .idle, .paused] {
            XCTAssertEqual(
                work(state, 3, .file, role: "ocr").countNote,
                "Files are read while each source syncs. Files in items a source has not reached yet are not counted."
            )
        }
        XCTAssertNil(work(.off, 3, .file, role: "ocr").countNote)
        XCTAssertNil(work(.working, 3).countNote)
    }

    // MARK: Asking

    func testAGatewayThatDoesNotAdvertiseItIsNeverAsked() async throws {
        let session = Session("{}")
        let client = try admin(session)
        let decoded = try JSONDecoder().decode(GatewayCapabilities.self, from: Data(#"{"sourceSettings":{"min":1,"max":1}}"#.utf8))
        let newer = GatewayCapabilities(modelPending: GatewayCapabilityRange(min: 2, max: 3))
        for capabilities in [nil, GatewayCapabilities(), decoded, newer] {
            let feed = ModelPendingFeed(roles: [work(.working, 3)])
            await feed.follow(source: ObjectIdentifier(client), capabilities: capabilities) { try await client.modelPending() }
            await feed.refresh()
            XCTAssertEqual(feed.roles, [], "What another gateway said is not shown for this one")
        }
        XCTAssertEqual(session.paths, [])
        XCTAssertTrue(
            try JSONDecoder().decode(GatewayCapabilities.self, from: Data(#"{"modelPending":{"min":1,"max":1}}"#.utf8)).supportsModelPending
        )
    }

    func testPicturesThatStartOrFinishAreReadAtOnce() async throws {
        let feed = ModelPendingFeed()
        let source = NSObject()
        var answer = [work(.idle, 0, .picture, role: "image-captioner")]
        var reads = 0
        let following = Task {
            await feed.follow(source: ObjectIdentifier(source), capabilities: advertised) {
                reads += 1
                return answer
            }
        }
        defer { following.cancel() }
        while feed.roles.isEmpty {
            try await Task.sleep(for: .milliseconds(10))
        }
        func note(_ state: ImageCaptionsStatus.State) async {
            await feed.note(.init(descriptions: ImageCaptionsStatus(state: state, described: 1, images: 3)))
        }
        await note(.ready)
        await note(.ready)
        XCTAssertEqual(reads, 1, "What was known already is not read again")

        answer = [work(.working, 2, .picture, of: 3, role: "image-captioner")]
        await note(.describing)
        XCTAssertEqual(feed.roles, answer)
        answer = [work(.idle, 0, .picture, of: 3, role: "image-captioner")]
        await note(.ready)
        XCTAssertEqual(feed.roles, answer)
        XCTAssertEqual(reads, 3)
    }

    func testAFailedReadKeepsTheLastAnswer() async throws {
        let feed = ModelPendingFeed()
        let source = NSObject()
        var answers: [[ModelPending]?] = [[work(.working, 3)], nil, [work(.idle, 0)]]
        let following = Task {
            await feed.follow(source: ObjectIdentifier(source), capabilities: advertised) {
                guard let answer = answers.removeFirst() else { throw Unreachable() }
                return answer
            }
        }
        defer { following.cancel() }
        while feed.roles.isEmpty {
            try await Task.sleep(for: .milliseconds(10))
        }
        XCTAssertEqual(feed.pending("embedder"), work(.working, 3))
        XCTAssertEqual(feed.interval, .seconds(3))
        await feed.refresh()
        XCTAssertEqual(feed.roles, [work(.working, 3)])
        await feed.refresh()
        XCTAssertEqual(feed.roles, [work(.idle, 0)])
        XCTAssertEqual(feed.interval, .seconds(30))
        XCTAssertNil(feed.pending("ocr"))
    }
}
