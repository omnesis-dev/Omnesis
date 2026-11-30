// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

/// How the app keeps the Safari extension's credential in step with a
/// pairing that changes while a token is being minted.
@MainActor
final class SafariCaptureCredentialSyncTests: XCTestCase {
    private let baseURL = URL(string: "https://gateway.example.test:17600")!
    private let leafPin = String(repeating: "a", count: 64)

    private func pairing(addresses: [String], generation: String = "tok_1") -> Pairing {
        Pairing(
            url: baseURL,
            token: "omn_broad",
            pairingGeneration: generation,
            accountId: "local",
            deviceId: "device_1",
            gatewayName: "Example gateway",
            scopes: ["admin", "read"],
            fingerprint: leafPin,
            directCandidates: candidates(addresses),
            tlsMode: .pinnedLeafStrict
        )
    }

    private func candidates(_ addresses: [String]) -> [GatewayDirectCandidate] {
        addresses.map { GatewayDirectCandidate(address: $0, port: 9443) }
    }

    func testNewAddressesDuringAMintMintOnceAndAreStored() async throws {
        let store = InMemoryStore()
        let http = SafariGatedHTTP()
        let sync = SafariCaptureCredentialSync(store: store, request: http.perform) { _ in .webCapture }
        var arrivals = http.arrivals.makeAsyncIterator()

        let mintTask = sync.configure(pairing: pairing(addresses: ["10.0.0.2"]))
        let mint = try XCTUnwrap(mintTask)
        _ = await arrivals.next()
        let update = sync.configure(pairing: pairing(addresses: ["10.0.0.4"]))
        XCTAssertNil(update, "a pairing whose direct addresses alone changed must not start a second mint")
        http.release()
        await mint.value

        XCTAssertEqual(http.requests.count, 1)
        let stored = try XCTUnwrap(SafariCaptureCredentials.stored(keychain: store))
        XCTAssertEqual(stored.token, "omn_web_1")
        XCTAssertEqual(stored.generation, "tok_1")
        XCTAssertEqual(stored.directCandidates, candidates(["10.0.0.4"]))
    }

    func testNewAddressesLaterKeepTheTokenAndAreStored() async throws {
        let store = InMemoryStore()
        let http = SafariGatedHTTP()
        let sync = SafariCaptureCredentialSync(store: store, request: http.perform) { _ in .webCapture }
        var arrivals = http.arrivals.makeAsyncIterator()

        let mintTask = sync.configure(pairing: pairing(addresses: ["10.0.0.2"]))
        let mint = try XCTUnwrap(mintTask)
        _ = await arrivals.next()
        http.release()
        await mint.value
        await sync.configure(pairing: pairing(addresses: ["10.0.0.4"]))?.value

        XCTAssertEqual(http.requests.count, 1)
        let stored = try XCTUnwrap(SafariCaptureCredentials.stored(keychain: store))
        XCTAssertEqual(stored.token, "omn_web_1")
        XCTAssertEqual(stored.directCandidates, candidates(["10.0.0.4"]))
    }

    func testANewPairingDuringAMintStoresOnlyItsOwnCredential() async throws {
        let store = InMemoryStore()
        let http = SafariGatedHTTP()
        let sync = SafariCaptureCredentialSync(store: store, request: http.perform) { _ in .webCapture }
        var arrivals = http.arrivals.makeAsyncIterator()

        let firstTask = sync.configure(pairing: pairing(addresses: ["10.0.0.2"]))
        let first = try XCTUnwrap(firstTask)
        _ = await arrivals.next()
        let repaired = sync.configure(pairing: pairing(addresses: ["10.0.0.2"], generation: "tok_2"))
        let second = try XCTUnwrap(repaired, "a new pairing generation needs its own credential")
        _ = await arrivals.next()
        http.release()
        http.release()
        await first.value
        await second.value

        XCTAssertEqual(http.requests.count, 2)
        let stored = try XCTUnwrap(SafariCaptureCredentials.stored(keychain: store))
        XCTAssertEqual(stored.token, "omn_web_2")
        XCTAssertEqual(stored.generation, "tok_2")
    }

    func testUnpairingDuringAMintStoresNothing() async throws {
        let store = InMemoryStore()
        let http = SafariGatedHTTP()
        let sync = SafariCaptureCredentialSync(store: store, request: http.perform) { _ in .webCapture }
        var arrivals = http.arrivals.makeAsyncIterator()

        let mintTask = sync.configure(pairing: pairing(addresses: ["10.0.0.2"]))
        let mint = try XCTUnwrap(mintTask)
        _ = await arrivals.next()
        sync.clear()
        http.release()
        await mint.value

        XCTAssertEqual(http.requests.count, 1)
        XCTAssertNil(try SafariCaptureCredentials.stored(keychain: store))
    }
}

/// Answers every token request with a freshly numbered web-capture token,
/// holding each answer until the test releases it.
final class SafariGatedHTTP: @unchecked Sendable {
    private let lock = NSLock()
    private var sent: [URLRequest] = []
    private var held: [CheckedContinuation<Void, Never>] = []
    private let arrived: AsyncStream<Void>.Continuation
    /// Yields once for each request that is waiting for its answer.
    let arrivals: AsyncStream<Void>

    init() {
        let (stream, continuation) = AsyncStream<Void>.makeStream()
        arrivals = stream
        arrived = continuation
    }

    var requests: [URLRequest] {
        lock.lock()
        defer { lock.unlock() }
        return sent
    }

    /// Lets the oldest waiting request have its answer.
    func release() {
        lock.lock()
        let next = held.isEmpty ? nil : held.removeFirst()
        lock.unlock()
        next?.resume()
    }

    private func record(_ request: URLRequest) -> Int {
        lock.lock()
        defer { lock.unlock() }
        sent.append(request)
        return sent.count
    }

    private func hold(_ continuation: CheckedContinuation<Void, Never>) {
        lock.lock()
        held.append(continuation)
        lock.unlock()
        arrived.yield()
    }

    lazy var perform: SafariCaptureCredentialProvisioner.Request = { [self] request in
        let number = record(request)
        await withCheckedContinuation { hold($0) }
        guard let url = request.url,
              let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: nil)
        else { throw URLError(.badServerResponse) }
        let body = #"{"deviceId":"device_1","scopes":["write:web"],"token":"omn_web_\#(number)"}"#
        return (Data(body.utf8), response)
    }
}
