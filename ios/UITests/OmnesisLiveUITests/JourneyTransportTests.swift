// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
import XCTest

final class JourneyTransportTests: XCTestCase {
    func testRecoversFromBothKindsOfSimulatorTimeout() throws {
        var calls = 0
        let response = try JourneyGateway.readWithTimeoutRecovery("/health") {
            calls += 1
            if calls == 1 { throw JourneyGatewayError.timedOut("/health") }
            if calls == 2 { throw URLError(.timedOut) }
            return ["ok": true]
        }
        XCTAssertEqual(response["ok"] as? Bool, true)
        XCTAssertEqual(calls, 3)
    }

    func testFailsAfterPersistentTimeouts() {
        var calls = 0
        XCTAssertThrowsError(try JourneyGateway.readWithTimeoutRecovery("/health") {
            calls += 1
            throw JourneyGatewayError.timedOut("/health")
        })
        XCTAssertEqual(calls, 4)
    }

    func testNeverRetriesACertificateFailure() {
        var calls = 0
        XCTAssertThrowsError(try JourneyGateway.readWithTimeoutRecovery("/health") {
            calls += 1
            throw URLError(.serverCertificateUntrusted)
        }) { error in
            XCTAssertEqual((error as? URLError)?.code, .serverCertificateUntrusted)
        }
        XCTAssertEqual(calls, 1)
    }
}

/// The transport probe against a stub that withholds its first replies the way a
/// loaded simulator does (#2355): the request is never answered and ends in a
/// timeout, while the gateway behind it would answer at once.
final class JourneyTransportProbeTests: XCTestCase {
    /// What the probe logged; it logs from the calling thread.
    private var logged: [String] = []

    private func gateway() -> JourneyGateway {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [WithholdingGateway.self]
        return JourneyGateway(
            url: URL(string: "https://journey.invalid:17601")!,
            token: "unused",
            fingerprint: "unused",
            configuration: configuration,
            log: { [weak self] line in self?.logged.append(line) }
        )
    }

    override func tearDown() {
        WithholdingGateway.reset()
        super.tearDown()
    }

    func testWaitsThroughWithheldRepliesAndLogsEachProbe() throws {
        WithholdingGateway.reset(withholding: 2)
        // Two withheld probes take over the one second after which the wait is logged.
        try gateway().waitForTransport(budget: 30, attempt: 0.6)
        XCTAssertEqual(WithholdingGateway.requests, 3)
        let probes = logged.filter { $0.hasPrefix("GET /health failed with \(NSURLErrorDomain) \(NSURLErrorTimedOut) after") }
        XCTAssertEqual(probes.count, 2, "\(logged)")
        XCTAssertTrue(logged.last?.hasPrefix("transport ready after") == true, "\(logged)")
    }

    func testGivesUpAfterItsBudgetWithAClearError() {
        WithholdingGateway.reset(withholding: .max)
        XCTAssertThrowsError(try gateway().waitForTransport(budget: 1, attempt: 0.4)) { error in
            guard case JourneyGatewayError.noTransport = error else {
                return XCTFail("unexpected \(error)")
            }
            XCTAssertTrue(String(describing: error).hasPrefix("No answer from the gateway after"))
        }
        XCTAssertGreaterThanOrEqual(WithholdingGateway.requests, 1)
        XCTAssertEqual(logged.count, WithholdingGateway.requests, "\(logged)")
    }

    func testAnyAnswerEndsTheWait() throws {
        // The reply comes a second late, past what a tight attempt would allow: a fresh
        // test process on a loaded host can take that long over its first request. The
        // attempt is the probe's real one, so a late answer still ends the wait at once.
        WithholdingGateway.reset(status: 503, replyDelay: 1)
        try gateway().waitForTransport(budget: 60, attempt: 15)
        XCTAssertEqual(WithholdingGateway.requests, 1)
        XCTAssertFalse(logged.contains { $0.contains(" failed with ") }, "\(logged)")
    }

    func testPhasesSayHowFarTheRequestGot() {
        let start = Date(timeIntervalSinceReferenceDate: 0)
        var stuck = RequestPhases.Transaction()
        stuck.fetch = start
        stuck.dns = (start, start.addingTimeInterval(0.01))
        stuck.connect = (start.addingTimeInterval(0.02), nil)
        XCTAssertEqual(
            RequestPhases(start: start, transactions: [stuck]).description,
            "#1 reused=false fetch=+0.00s dns=+0.00s 0.01s connect=+0.02s unfinished tls=- sent=- firstByte=- body=- peer=-"
        )
        XCTAssertEqual(RequestPhases(start: start, transactions: []).description, "no connection was attempted")
    }
}

/// Withholds the reply to its first requests until their timeout, then answers.
private final class WithholdingGateway: URLProtocol {
    private static let lock = NSLock()
    private static var withholding = 0
    private static var status = 200
    private static var count = 0
    private static var replyDelay: TimeInterval = 0

    static var requests: Int {
        lock.withLock { count }
    }

    static func reset(withholding: Int = 0, status: Int = 200, replyDelay: TimeInterval = 0) {
        lock.withLock {
            self.withholding = withholding
            self.status = status
            self.replyDelay = replyDelay
            count = 0
        }
    }

    override class func canInit(with request: URLRequest) -> Bool {
        request.url?.host == "journey.invalid"
    }

    override class func canonicalRequest(for request: URLRequest) -> URLRequest {
        request
    }

    private let stopped = NSLock()
    private var isStopped = false

    override func startLoading() {
        let (withheld, status, replyDelay) = Self.lock.withLock {
            Self.count += 1
            return (Self.count <= Self.withholding, Self.status, Self.replyDelay)
        }
        if withheld {
            // The reply never comes; the loader reports the request's own timeout.
            let client = client
            DispatchQueue.global().asyncAfter(deadline: .now() + request.timeoutInterval) { [weak self] in
                guard let self, !stopped.withLock({ self.isStopped }) else { return }
                client?.urlProtocol(self, didFailWithError: URLError(.timedOut))
            }
            return
        }
        let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: "HTTP/1.1", headerFields: nil)!
        let client = client
        DispatchQueue.global().asyncAfter(deadline: .now() + replyDelay) { [weak self] in
            guard let self, !stopped.withLock({ self.isStopped }) else { return }
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: Data(#"{"ok":true}"#.utf8))
            client?.urlProtocolDidFinishLoading(self)
        }
    }

    override func stopLoading() {
        stopped.withLock { isStopped = true }
    }
}
