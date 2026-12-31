// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Foundation
@testable import OmnesisDesktop
import SwiftUI
import XCTest

private final class WaitingDecisionProtocol: URLProtocol {
    nonisolated(unsafe) static var requests: [String] = []

    override class func canInit(with request: URLRequest) -> Bool {
        true
    }

    override class func canonicalRequest(for request: URLRequest) -> URLRequest {
        request
    }

    override func startLoading() {
        var body = request.httpBody ?? Data()
        if let stream = request.httpBodyStream {
            stream.open()
            var buffer = [UInt8](repeating: 0, count: 1024)
            while case let count = stream.read(&buffer, maxLength: buffer.count), count > 0 {
                body.append(contentsOf: buffer[..<count])
            }
            stream.close()
        }
        let path = request.url.flatMap { URLComponents(url: $0, resolvingAgainstBaseURL: false)?.percentEncodedPath } ?? ""
        Self.requests.append("\(request.httpMethod ?? "") \(path) \(String(bytes: body, encoding: .utf8) ?? "")")
        client?.urlProtocol(self, didReceive: HTTPURLResponse(
            url: request.url!, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: ["Content-Type": "application/json"]
        )!, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data("{}".utf8))
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}

@MainActor
final class DesktopSourceCurrencyTests: XCTestCase {
    private let vouched = "2026-03-04T09:00:00Z"
    private let checked = "2026-03-04T09:30:00Z"

    func testEachStandardClaimsOnlyWhatItCanProve() throws {
        let now = try XCTUnwrap(DesktopSourceText.date("2026-03-04T10:00:00Z"))
        func facts(_ json: String) throws -> [String] {
            let facts = try JSONDecoder().decode(DesktopSourceCurrency.self, from: Data(json.utf8)).facts(now: now)
            return facts.dates + [facts.note].compactMap { $0 }
        }
        func time(_ stamp: String) throws -> String {
            try XCTUnwrap(DesktopSourceText.date(stamp)).formatted(date: .omitted, time: .shortened)
        }
        let through = try "Everything through \(time(vouched))"
        let looked = try "Last looked \(time(checked))"
        XCTAssertEqual(
            try facts(#"{"standard":"vouched","vouchedThrough":"\#(vouched)","checkedThrough":"\#(checked)"}"#), [through, looked]
        )
        XCTAssertEqual(
            try facts(#"{"standard":"vouched","vouchedThrough":"\#(vouched)","checkedThrough":"2026-03-04T09:00:20Z"}"#), [through]
        )
        XCTAssertEqual(
            try facts(#"{"standard":"vouched","checkedThrough":"\#(checked)"}"#),
            [looked, "No read has confirmed yet that everything arrived."]
        )
        XCTAssertEqual(
            try facts(#"{"standard":"read","vouchedThrough":"\#(vouched)","checkedThrough":"\#(checked)"}"#),
            [looked, "Omnesis can look at this source, but it can’t prove that nothing is missing."]
        )
        XCTAssertEqual(try facts(#"{"standard":"read"}"#), ["No read has finished yet."])
        XCTAssertEqual(
            try facts(#"{"standard":"clock","checkedThrough":"\#(checked)"}"#),
            ["The version of Omnesis on this device doesn’t report this yet."]
        )
        XCTAssertEqual(
            try facts(#"{"standard":"vouched","vouchedThrough":"\#(vouched)","setAside":true}"#),
            [through, "Omnesis is not waiting for this device."]
        )
    }

    func testAStoppedSourceIsNotUpToDate() throws {
        for (state, label) in [
            ("synced", "May be behind"),
            ("completed", "May be behind"),
            ("idle", "May be behind"),
            ("syncing", "Collecting"),
            ("needs-auth", "Sign in again"),
            ("error", "Error"),
        ] {
            let status = try health(#"{"sourceId":"s","state":"\#(state)","currency":{"standard":"vouched","stopped":true}}"#)
            let shown = try DesktopSourceStatus.make(source: source(), health: status, devices: [])
            XCTAssertEqual(shown?.label, label)
        }
        let moving = try health(#"{"sourceId":"s","state":"synced","currency":{"standard":"vouched","stopped":false}}"#)
        XCTAssertEqual(try DesktopSourceStatus.make(source: source(), health: moving, devices: [])?.label, "Up to date")
    }

    func testAbsentOrUnknownFieldsNeverFailTheReport() throws {
        let older = try health(#"{"sourceId":"s","state":"synced","notices":[{"kind":"k","severity":"info","title":"T"}]}"#)
        XCTAssertNil(older.currency)
        XCTAssertEqual(older.collectionNotes.map(\.title), ["T"])
        XCTAssertTrue(try DesktopSourceCurrencyView.parts(source: source(), status: older) { $0 }.isEmpty)
        for currency in [#""soon""#, "7", "[]", "null", "{}", #"{"standard":4,"stopped":"yes","checkedThrough":{},"later":[1]}"#] {
            let status = try health(#"{"sourceId":"s","state":"synced","currency":\#(currency)}"#)
            XCTAssertFalse(status.isBehind)
            XCTAssertTrue(try DesktopSourceCurrencyView.parts(source: source(), status: status) { $0 }.isEmpty)
        }
        for (actions, decisions) in [
            (#""keep-waiting""#, []), ("null", []), ("[1]", []), (#"["later","stop-waiting"]"#, [DesktopWaitingDecision.stopWaiting]),
        ] {
            let status = try health(
                #"{"sourceId":"s","state":"synced","notices":[{"kind":"k","severity":"info","title":"T","actions":\#(actions)}]}"#
            )
            XCTAssertEqual(status.displayNotices.map(\.decisions), [decisions])
        }
    }

    func testOneDeviceIsShownOnceAndAnUndatedWholeLeavesItsPartsToSpeak() throws {
        let part = #"{"sourceId":"s","deviceId":"one","state":"synced","currency":{"standard":"read","checkedThrough":"\#(checked)"}}"#
        let single = try health(
            #"{"sourceId":"s","state":"synced","currency":{"standard":"read","checkedThrough":"\#(checked)"},"members":[\#(part)]}"#
        )
        XCTAssertEqual(try DesktopSourceCurrencyView.parts(source: source(), status: single) { $0 }.map(\.device), [nil])
        let other = part.replacingOccurrences(of: "one", with: "two")
        for (whole, ids) in [
            (#"{"standard":"read"}"#, ["one", "two"]),
            (#"{"standard":"read","checkedThrough":"\#(checked)"}"#, ["whole", "one", "two"]),
        ] {
            let status = try health(#"{"sourceId":"s","state":"synced","currency":\#(whole),"members":[\#(part),\#(other)]}"#)
            XCTAssertEqual(try DesktopSourceCurrencyView.parts(source: source(), status: status) { $0 }.map(\.id), ids)
        }
    }

    func testADeviceDoesNotRepeatTheWholeOrItsOwnQuestion() throws {
        let read = #""currency":{"standard":"read","checkedThrough":"\#(checked)"}"#
        let aside = #""currency":{"standard":"vouched","vouchedThrough":"\#(vouched)","setAside":true}"#
        let question = #""notices":[{"kind":"set-aside","severity":"info","title":"T","actions":["keep-waiting"]}]"#
        let shared = try health("""
        {"sourceId":"s","state":"synced",\(read),"members":[
          {"sourceId":"s","deviceId":"one","state":"synced",\(read)},
          {"sourceId":"s","deviceId":"two","state":"idle",\(aside),\(question)},
          {"sourceId":"s","deviceId":"three","state":"idle",\(aside)}
        ]}
        """)
        let parts = try DesktopSourceCurrencyView.parts(source: source(), status: shared) { $0 }
        XCTAssertEqual(parts.map(\.id), ["whole", "one", "two", "three"])
        XCTAssertEqual(parts.map(\.note), [
            "Omnesis can look at this source, but it can’t prove that nothing is missing.", nil, nil,
            "Omnesis is not waiting for this device.",
        ])
        XCTAssertEqual(parts.map(\.dates.count), [1, 1, 1, 1])
    }

    func testEachDeviceShowsItsDatesAndTakesItsAnswer() async throws {
        let status = try health("""
        {"sourceId":"s","state":"synced","currency":{"standard":"vouched","vouchedThrough":"\(vouched)","stopped":true},"members":[
          {"sourceId":"s","deviceId":"one","state":"synced",
           "currency":{"standard":"vouched","vouchedThrough":"\(checked)"},"notices":[]},
          {"sourceId":"s","deviceId":"two","state":"idle",
           "currency":{"standard":"vouched","vouchedThrough":"\(vouched)","stopped":true},
           "notices":[{"kind":"quiet","severity":"warning","title":"Not heard from in a while",
             "detail":"Omnesis is still waiting for it.","actions":["keep-waiting","stop-waiting"]}]},
          {"sourceId":"s","deviceId":"three","state":"idle","currency":{"standard":"clock","setAside":true},
           "notices":[{"kind":"set-aside","severity":"info","title":"Not waiting for this device","actions":["keep-waiting"]}]}
        ]}
        """)
        let names = ["one": "Example desktop", "two": "Example phone", "three": "Example tablet"]
        let parts = try DesktopSourceCurrencyView.parts(source: source(), status: status) { names[$0] ?? $0 }
        var answers: [String] = []
        try await DesktopSnapshotRenderer.renderVisibleWindow(
            DesktopSourceCurrencyView(parts: parts) { answers.append("\($1) \($0.rawValue)") }.padding(24),
            name: "source-currency", size: CGSize(width: 620, height: 560)
        ) { root in
            for text in ["Example desktop", "Example phone", "Not heard from in a while", "Keep waiting", "Wait for it again"] {
                XCTAssertTrue(try DesktopAccessibilityDriver.contains(text, in: root), text)
            }
            answers = []
            for id in ["two", "three"] {
                XCTAssertTrue(
                    try DesktopAccessibilityDriver.element("source-settings-keep-waiting-\(id)", in: root).accessibilityPerformPress()
                )
            }
            for _ in 0 ..< 50 where answers.count < 2 {
                try await Task.sleep(for: .milliseconds(10))
            }
            XCTAssertEqual(answers.sorted(), ["three keep-waiting", "two keep-waiting"])
        }
    }

    func testAnAnswerNamesTheSourceAndTheDevice() async throws {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [WaitingDecisionProtocol.self]
        let session = URLSession(configuration: configuration)
        defer { session.invalidateAndCancel() }
        let connection = try JSONDecoder().decode(
            DesktopConnection.self, from: Data(#"{"url":"http://localhost","token":"fixture-token"}"#.utf8)
        )
        let store = DesktopStore(startRuntime: false, monitorPrerequisites: false)
        store.api = try DesktopAPI(connection: connection, sessionOverride: session)
        let context = try XCTUnwrap(store.apiContext)
        try await context.decideWaiting(.stopWaiting, sourceId: "invented:a/b", deviceId: "two")
        let decision = WaitingDecisionProtocol.requests.filter { $0.contains("/waiting") }
        XCTAssertEqual(decision, [#"POST /admin/sources/invented%3Aa%2Fb/devices/two/waiting {"decision":"stop-waiting"}"#])
        store.api = nil
        await context.drain()
    }

    private func source() throws -> DesktopSource {
        try JSONDecoder().decode(DesktopSource.self, from: Data(
            #"{"id":"s","type":"invented","accountId":"a","enabled":true,"deviceId":"one"}"#.utf8
        ))
    }

    private func health(_ json: String) throws -> DesktopSourceHealth {
        try JSONDecoder().decode(DesktopSourceHealth.self, from: Data(json.utf8))
    }
}
