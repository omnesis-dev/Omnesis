// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

/// What the live suites share: a phone paired with the gateway that
/// `scripts/run-ios-e2e.sh` boots, and the ids of what `native-live-fixture.ts`
/// made on it. Without that script every case skips itself.
class GatewayLiveE2ECase: XCTestCase {
    struct Fixture: Decodable {
        let receiverOrigin: String
        let hostIssuer: String
        let studyDeviceId: String
        let hallDeviceId: String
        let keeperConnectionId: String
        let spareConnectionId: String
        let leavingConnectionId: String
        let watchId: String
        let spareWatchId: String
        let recordingId: String
        let spareRecordingId: String
        let conversationId: String
    }

    private struct Config: Decodable {
        let gatewayURL: URL
        let apiToken: String
        let deviceId: String
        let fixture: Fixture
    }

    private static let configPath = "/tmp/omnesis-ios-e2e-config.json"

    private(set) var baseURL: URL!
    private(set) var token: String!
    private(set) var deviceId: String!
    private(set) var fixture: Fixture!
    private(set) var session: URLSession!

    var admin: AdminClient {
        AdminClient(baseURL: baseURL, token: token, session: session)
    }

    var search: SearchClient {
        SearchClient(baseURL: baseURL, token: token, session: session)
    }

    /// This gateway has no confirmed passkey, so nothing may ask for one.
    let noPasskey: GatewayStepUp.Confirm = { page, _ in
        XCTFail("the gateway asked for a passkey at \(page.path)")
        throw URLError(.userAuthenticationRequired)
    }

    override func setUp() async throws {
        try await super.setUp()
        guard let data = FileManager.default.contents(atPath: Self.configPath) else {
            throw XCTSkip("\(Self.configPath) not found: run scripts/run-ios-e2e.sh")
        }
        let config = try JSONDecoder().decode(Config.self, from: data)
        baseURL = config.gatewayURL
        token = config.apiToken
        deviceId = config.deviceId
        fixture = config.fixture
        let configuration = URLSessionConfiguration.ephemeral
        configuration.requestCachePolicy = .reloadIgnoringLocalAndRemoteCacheData
        session = URLSession(configuration: configuration, delegate: SelfSignedGateway(), delegateQueue: nil)
        try await waitForTransport()
    }

    override func tearDown() {
        session?.invalidateAndCancel()
        session = nil
        super.tearDown()
    }

    /// A simulator on a loaded runner can hold every request for over a minute before
    /// it opens a socket. Only a timeout is tried again; any answer ends the wait.
    private func waitForTransport() async throws {
        var probe = URLRequest(url: baseURL.appendingPathComponent("health"))
        probe.timeoutInterval = 15
        let deadline = Date().addingTimeInterval(240)
        while true {
            do {
                _ = try await session.data(for: probe)
                return
            } catch let error as URLError where error.code == .timedOut {
                guard Date() < deadline else { throw error }
            } catch {
                return
            }
        }
    }

    /// `XCTUnwrap` for a value that was awaited, which its autoclosure cannot hold.
    func required<T>(_ value: T?, file: StaticString = #filePath, line: UInt = #line) throws -> T {
        try XCTUnwrap(value, file: file, line: line)
    }

    /// The status and code the gateway refuses `request` with; fails when it does not.
    func refusal(
        file: StaticString = #filePath,
        line: UInt = #line,
        _ request: () async throws -> some Any
    ) async throws
        -> (status: Int, code: String?) {
        do {
            _ = try await request()
        } catch let error as GatewayClient.Error {
            switch error {
            case .notFound: return (404, nil)
            case .forbidden: return (403, nil)
            case .serverError(let status, _): return (status, error.gatewayCode ?? error.gatewayMessage)
            default: throw error
            }
        }
        XCTFail("the gateway accepted a request it should refuse", file: file, line: line)
        return (0, nil)
    }

    /// Reads until `ready` holds, for what the gateway does after it has answered.
    func eventually<T>(
        _ what: String,
        file: StaticString = #filePath,
        line: UInt = #line,
        read: () async throws -> T,
        until ready: (T) -> Bool
    ) async throws
        -> T {
        var value = try await read()
        for _ in 0 ..< 120 where !ready(value) {
            try await Task.sleep(nanoseconds: 250_000_000)
            value = try await read()
        }
        XCTAssertTrue(ready(value), "timed out waiting for \(what)", file: file, line: line)
        return value
    }

    /// Removes a source and waits for its data to go: until then the gateway refuses to add it again.
    func removeSourceCompletely(_ sourceId: String) async throws {
        try await admin.removeSource(sourceId: sourceId)
        _ = try await eventually("\(sourceId) to be removed") {
            try await admin.listSourcesAndInternal()
        } until: { inventory in
            !inventory.pendingRemovals.contains { $0.id == sourceId }
        }
    }
}

/// Accepts the certificate the test gateway made for itself; the app pins it instead.
private final class SelfSignedGateway: NSObject, URLSessionDelegate {
    func urlSession(
        _: URLSession,
        didReceive challenge: URLAuthenticationChallenge,
        completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
    ) {
        if let trust = challenge.protectionSpace.serverTrust {
            completionHandler(.useCredential, URLCredential(trust: trust))
        } else {
            completionHandler(.performDefaultHandling, nil)
        }
    }
}
