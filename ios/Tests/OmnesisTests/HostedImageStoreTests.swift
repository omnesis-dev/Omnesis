// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
@testable import Omnesis
import UIKit
import XCTest

@MainActor
final class HostedImageStoreTests: XCTestCase {
    private actor Server {
        private(set) var requests = 0
        private var replies: [(Data, Int)]

        init(_ replies: [(Data, Int)]) {
            self.replies = replies
        }

        func reply(to url: URL) async throws -> (Data, URLResponse) {
            requests += 1
            await Task.yield()
            guard !replies.isEmpty else { throw URLError(.cannotConnectToHost) }
            let (data, status) = replies.removeFirst()
            return try (data, XCTUnwrap(HTTPURLResponse(url: url, statusCode: status, httpVersion: nil, headerFields: nil)))
        }
    }

    private let url = URL(string: "https://icons.example.com/a.png")!

    private func png() throws -> Data {
        let renderer = UIGraphicsImageRenderer(size: CGSize(width: 2, height: 2))
        return try XCTUnwrap(renderer.image { $0.fill(CGRect(x: 0, y: 0, width: 2, height: 2)) }.pngData())
    }

    func test_viewsThatAskTogetherShareOneRequestAndLaterOnesUseTheStoredImage() async throws {
        let server = try Server([(png(), 200)])
        let store = HostedImageStore { try await server.reply(to: $0) }
        async let first = store.image(at: url)
        async let second = store.image(at: url)
        let both = await (first, second)
        XCTAssertNotNil(both.0)
        XCTAssertNotNil(both.1)
        XCTAssertNotNil(store.cached(url))
        let later = await store.image(at: url)
        XCTAssertNotNil(later)
        let requests = await server.requests
        XCTAssertEqual(requests, 1)
    }

    func test_aFailureIsNotStoredAndTheNextViewTriesAgain() async throws {
        let server = try Server([(Data("no".utf8), 200), (png(), 404), (png(), 200)])
        let store = HostedImageStore { try await server.reply(to: $0) }
        let unreadable = await store.image(at: url)
        XCTAssertNil(unreadable)
        let missing = await store.image(at: url)
        XCTAssertNil(missing)
        XCTAssertNil(store.cached(url))
        let image = await store.image(at: url)
        XCTAssertNotNil(image)
    }

    func test_aViewGoingAwayDoesNotCancelTheRequestOthersWaitFor() async throws {
        let server = try Server([(png(), 200)])
        let store = HostedImageStore { try await server.reply(to: $0) }
        let url = url
        let leaving = Task { await store.image(at: url) }
        let staying = Task { await store.image(at: url) }
        leaving.cancel()
        let image = await staying.value
        XCTAssertNotNil(image)
    }
}
#endif
