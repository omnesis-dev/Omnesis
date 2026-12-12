// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
import Omnesis
import Security
import SafariCaptureLink
@testable import SafariCaptureService
import XCTest

/// A Keychain stand-in that keeps values in memory.
private final class MemoryStore: PairingStore, @unchecked Sendable {
    private let lock = NSLock()
    private var values: [String: String] = [:]

    func set(_ value: String, forKey key: String) throws { locked { values[key] = value } }
    func get(_ key: String) throws -> String? { locked { values[key] } }
    func getLegacySynchronizable(_ key: String) throws -> String? { nil }
    func hasLegacySynchronizableValues() throws -> Bool { false }
    func deleteLegacySynchronizableValues() throws {}
    func delete(_ key: String) throws { _ = locked { values.removeValue(forKey: key) } }
    func deleteAll() throws { locked { values.removeAll() } }

    private func locked<T>(_ body: () -> T) -> T {
        lock.lock()
        defer { lock.unlock() }
        return body()
    }
}

/// A library that cannot be reached until it is told it can, recording what reached it.
private final class Library: @unchecked Sendable {
    private let lock = NSLock()
    private var online: Bool
    private(set) var received: [URLRequest] = []

    init(online: Bool) { self.online = online }

    func goOnline() {
        lock.lock()
        online = true
        lock.unlock()
    }

    var requests: [URLRequest] {
        lock.lock()
        defer { lock.unlock() }
        return received
    }

    var transport: SafariBridge.Transport {
        { [self] request, _ in
            lock.lock()
            defer { lock.unlock() }
            guard online else { throw URLError(.cannotConnectToHost) }
            received.append(request)
            let response = HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!
            return (Data(#"{"accepted":1}"#.utf8), response)
        }
    }
}

final class SafariCaptureTests: XCTestCase {
    private let deviceId = "00000000-0000-4000-8000-0000000000a1"

    private func credential(url: String = "https://library.example.com:7600", token: String = "fictional-web-token") -> [String: Any] {
        [
            "url": url,
            "token": token,
            "deviceId": deviceId,
            "generation": "fictional-generation",
            "tlsMode": "pinned-leaf",
            "fingerprint": String(repeating: "a", count: 64),
        ]
    }

    private func page(deviceId: String? = nil) -> [String: Any] {
        [
            "type": "request",
            "deviceId": deviceId ?? self.deviceId,
            "method": "POST",
            "path": "/documents",
            "body": #"{"documents":[{"title":"Example page"}]}"#,
        ]
    }

    private func service(_ library: Library, store: MemoryStore = MemoryStore()) -> SafariCaptureService {
        SafariCaptureService(store: store, bridge: SafariBridge(store: store, transport: library.transport))
    }

    // MARK: - Forwarder

    func testForwarderWrapsTheExtensionMessageWithoutAddingAnything() throws {
        var sent: [String: Any]?
        let reply = SafariCaptureForwarder.forward(page()) { request in
            sent = try SafariCaptureLink.decode(request)
            return try SafariCaptureLink.encode(["ok": true, "status": 200, "body": "{}"])
        }
        XCTAssertEqual(reply["ok"] as? Bool, true)
        XCTAssertEqual(sent?["op"] as? String, "native")
        XCTAssertEqual(sent?["v"] as? Int, SafariCaptureLink.version)
        let message = try XCTUnwrap(sent?["message"] as? [String: Any])
        XCTAssertEqual(Set(message.keys), ["type", "deviceId", "method", "path", "body"])
        XCTAssertNil(sent?["credential"])
    }

    func testAnUnreachableServiceKeepsPagesQueuedAndNeverReadsAsUnpaired() {
        let failing: SafariCaptureForwarder.Exchange = { _ in throw SafariCaptureLink.Failure.closed }
        XCTAssertEqual(SafariCaptureForwarder.forward(page(), exchange: failing)["reason"] as? String, "network")
        XCTAssertEqual(SafariCaptureForwarder.forward(["type": "status"], exchange: failing)["reason"] as? String, "unavailable")
        XCTAssertEqual(SafariCaptureForwarder.forward("not a message", exchange: failing)["reason"] as? String, "refused")
    }

    // MARK: - Service

    func testOnlyTheAppStoresAndReadsTheCredentialAndOnlyTheExtensionSendsPages() async throws {
        let library = Library(online: true)
        let capture = service(library)
        let storeRequest = try SafariCaptureLink.decode(SafariCaptureLink.request(.store, fields: ["credential": credential()]))
        let native = try SafariCaptureLink.decode(SafariCaptureLink.request(.native, fields: ["message": page()]))

        for peer: SafariCapturePeer? in [nil, .safariExtension] {
            let reply = await capture.handle(storeRequest, from: peer)
            XCTAssertEqual(reply["reason"] as? String, "refused")
        }
        let status = await capture.handle(["v": 1, "op": "status"], from: .safariExtension)
        XCTAssertEqual(status["reason"] as? String, "refused")
        let stored = await capture.handle(storeRequest, from: .application)
        XCTAssertEqual((stored["credential"] as? [String: Any])?["deviceId"] as? String, deviceId)
        XCTAssertNil((stored["credential"] as? [String: Any])?["token"], "the token never leaves the service")

        let fromApp = await capture.handle(native, from: .application)
        XCTAssertEqual(fromApp["reason"] as? String, "refused")
        let unknown = await capture.handle(native, from: nil)
        XCTAssertEqual(unknown["reason"] as? String, "refused")
        XCTAssertTrue(library.requests.isEmpty)

        let sent = await capture.handle(native, from: .safariExtension)
        XCTAssertEqual(sent["status"] as? Int, 200)
        let request = try XCTUnwrap(library.requests.first)
        XCTAssertEqual(request.url?.absoluteString, "https://library.example.com:7600/documents")
        XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer fictional-web-token")
    }

    func testAPageWaitsInSafariWhileTheLibraryIsUnreachableThenArrives() async throws {
        let library = Library(online: false)
        let capture = service(library)
        let store = try SafariCaptureLink.decode(SafariCaptureLink.request(.store, fields: ["credential": credential()]))
        _ = await capture.handle(store, from: .application)
        let native = try SafariCaptureLink.decode(SafariCaptureLink.request(.native, fields: ["message": page()]))

        // "network" is the reply the extension keeps a page queued for, to send again later.
        let offline = await capture.handle(native, from: .safariExtension)
        XCTAssertEqual(offline["ok"] as? Bool, false)
        XCTAssertEqual(offline["reason"] as? String, "network")
        library.goOnline()
        let retried = await capture.handle(native, from: .safariExtension)
        XCTAssertEqual(retried["status"] as? Int, 200)
        XCTAssertEqual(library.requests.count, 1)
    }

    func testPagesQueuedForAnotherDeviceAreNotSent() async throws {
        let library = Library(online: true)
        let capture = service(library)
        _ = await capture.handle(try SafariCaptureLink.decode(SafariCaptureLink.request(.store, fields: ["credential": credential()])), from: .application)
        let native = try SafariCaptureLink.decode(SafariCaptureLink.request(.native, fields: ["message": page(deviceId: "another-device")]))
        let reply = await capture.handle(native, from: .safariExtension)
        XCTAssertEqual(reply["reason"] as? String, "unpaired")
        XCTAssertTrue(library.requests.isEmpty)
    }

    func testStatusReportsTheFirstPageAndClearingLeavesNothingUsable() async throws {
        let library = Library(online: false)
        let capture = service(library)
        let empty = await capture.handle(["v": 1, "op": "status"], from: .application)
        XCTAssertTrue(empty["credential"] is NSNull)
        XCTAssertEqual(empty["pageSeen"] as? Bool, false)

        _ = await capture.handle(try SafariCaptureLink.decode(SafariCaptureLink.request(.store, fields: ["credential": credential()])), from: .application)
        // A page reaching the service shows Safari let the extension read a website, even offline.
        _ = await capture.handle(try SafariCaptureLink.decode(SafariCaptureLink.request(.native, fields: ["message": page()])), from: .safariExtension)
        let seen = await capture.handle(["v": 1, "op": "status"], from: .application)
        XCTAssertEqual(seen["pageSeen"] as? Bool, true)
        XCTAssertEqual((seen["credential"] as? [String: Any])?["rejected"] as? Bool, false)

        let cleared = await capture.handle(["v": 1, "op": "clear"], from: .application)
        XCTAssertTrue(cleared["credential"] is NSNull)
        let afterClear = await capture.handle(try SafariCaptureLink.decode(SafariCaptureLink.request(.native, fields: ["message": page()])), from: .safariExtension)
        XCTAssertEqual(afterClear["reason"] as? String, "unpaired")
    }

    func testTheExtensionsWebsiteAccessReportIsKeptHereAndNeverReachesTheLibrary() async throws {
        let library = Library(online: true)
        let capture = service(library)
        let storing = try SafariCaptureLink.decode(SafariCaptureLink.request(.store, fields: ["credential": credential()]))
        _ = await capture.handle(storing, from: .application)
        func report(_ message: [String: Any], from peer: SafariCapturePeer = .safariExtension) async throws -> [String: Any] {
            await capture.handle(try SafariCaptureLink.decode(SafariCaptureLink.request(.native, fields: ["message": message])), from: peer)
        }
        func allowed() async -> Bool? {
            await capture.handle(["v": 1, "op": "status"], from: .application)["websitesAllowed"] as? Bool
        }
        let unreported = await allowed()
        XCTAssertEqual(unreported, false)

        let accepted = try await report(["type": "access", "websites": true])
        XCTAssertEqual(accepted["ok"] as? Bool, true)
        let afterAllow = await allowed()
        XCTAssertEqual(afterAllow, true)
        let pageSeen = await capture.handle(["v": 1, "op": "status"], from: .application)["pageSeen"] as? Bool
        XCTAssertEqual(pageSeen, false, "a report is not a page")

        _ = try await report(["type": "access", "websites": false])
        let afterRevoke = await allowed()
        XCTAssertEqual(afterRevoke, false)

        let malformed = try await report(["type": "access", "websites": "yes"])
        XCTAssertEqual(malformed["reason"] as? String, "refused")
        let fromApp = try await report(["type": "access", "websites": true], from: .application)
        XCTAssertEqual(fromApp["reason"] as? String, "refused", "only the extension sends native messages")
        let stillRevoked = await allowed()
        XCTAssertEqual(stillRevoked, false)
        XCTAssertTrue(library.requests.isEmpty, "the report never leaves this Mac")

        _ = try await report(["type": "access", "websites": true])
        capture.forget()
        let afterForget = await allowed()
        XCTAssertEqual(afterForget, false)
    }

    func testForgettingOnRemovalDropsTheCredentialAndTheFirstPageMark() async throws {
        let store = MemoryStore()
        let library = Library(online: true)
        let capture = service(library, store: store)
        _ = await capture.handle(try SafariCaptureLink.decode(SafariCaptureLink.request(.store, fields: ["credential": credential()])), from: .application)
        _ = await capture.handle(try SafariCaptureLink.decode(SafariCaptureLink.request(.native, fields: ["message": page()])), from: .safariExtension)
        capture.forget()
        let status = await capture.handle(["v": 1, "op": "status"], from: .application)
        XCTAssertTrue(status["credential"] is NSNull)
        XCTAssertEqual(status["pageSeen"] as? Bool, false)
    }

    func testACredentialThatCannotBeSentWithIsRefused() async throws {
        let capture = service(Library(online: true))
        for bad in [credential(url: "http://library.example.com"), credential(token: ""), ["url": "https://library.example.com"]] {
            let request = try SafariCaptureLink.decode(SafariCaptureLink.request(.store, fields: ["credential": bad]))
            let reply = await capture.handle(request, from: .application)
            XCTAssertEqual(reply["reason"] as? String, "refused")
        }
    }

    // MARK: - Channel

    /// This test process's own designated requirement: what an in-process listener's code meets.
    private func ownRequirement() throws -> String {
        var own: SecCode?
        var staticCode: SecStaticCode?
        var requirement: SecRequirement?
        var text: CFString?
        XCTAssertEqual(SecCodeCopySelf([], &own), errSecSuccess)
        XCTAssertEqual(SecCodeCopyStaticCode(try XCTUnwrap(own), [], &staticCode), errSecSuccess)
        XCTAssertEqual(SecCodeCopyDesignatedRequirement(try XCTUnwrap(staticCode), [], &requirement), errSecSuccess)
        XCTAssertEqual(SecRequirementCopyString(try XCTUnwrap(requirement), [], &text), errSecSuccess)
        return try XCTUnwrap(text) as String
    }

    /// A capture service on an anonymous XPC listener, the way the agent serves its Mach name.
    private final class Served {
        let listener = NSXPCListener.anonymous()
        let delegate: SafariCaptureListener
        let handled: Counter

        init(
            _ capture: SafariCaptureService,
            identify: @escaping SafariCaptureListener.Identify,
            bind: @escaping SafariCaptureListener.Bind = { _ in nil }
        ) {
            let handled = Counter()
            self.handled = handled
            delegate = SafariCaptureListener(identify: identify, bind: bind) { request, peer in
                handled.increment()
                return await capture.handle(request, from: peer)
            }
            listener.delegate = delegate
            listener.resume()
        }

        func client(requiring requirement: String) -> SafariCaptureClient {
            let endpoint = listener.endpoint
            return SafariCaptureClient(serviceRequirement: requirement) { NSXPCConnection(listenerEndpoint: endpoint) }
        }

        deinit { listener.invalidate() }
    }

    private func stored(_ library: Library) async throws -> SafariCaptureService {
        let capture = service(library)
        let store = try SafariCaptureLink.decode(SafariCaptureLink.request(.store, fields: ["credential": credential()]))
        _ = await capture.handle(store, from: .application)
        return capture
    }

    private func send(_ message: [String: Any], with client: SafariCaptureClient) async throws -> [String: Any] {
        let encoded = try SafariCaptureLink.encode(message)
        return await Task.detached {
            SafariCaptureForwarder.forward(try? SafariCaptureLink.decode(encoded)) { try client.exchange($0, timeout: .seconds(5)) }
        }.value
    }

    func testTheServiceIsNamedUnderTheAppGroupAndEachComponentByItsTeamSignature() {
        let name = SafariCaptureLink.serviceName(team: "ABCDE12345")
        XCTAssertEqual(name, "ABCDE12345.dev.omnesis.desktop.capture")
        // The App Sandbox lets the extension look up only names under its group and a period.
        XCTAssertTrue(name.hasPrefix(SafariCaptureLink.groupIdentifier(team: "ABCDE12345") + "."))
        XCTAssertEqual(
            SafariCaptureTrust.requirement(.service, team: "ABCDE12345"),
            #"anchor apple generic and identifier "dev.omnesis.desktop.capture" and certificate leaf[subject.OU] = "ABCDE12345""#
        )
        XCTAssertThrowsError(try SafariCaptureClient.live(team: nil))
        XCTAssertThrowsError(try SafariCaptureClient.live(team: "not a team"))
        let identifiers = SafariCaptureTrust.Component.allCases.map(\.rawValue)
        XCTAssertEqual(Set(identifiers).count, identifiers.count, "no two components share a signature")
        for peer: SafariCapturePeer in [.safariExtension, .application, .backgroundHelper] {
            XCTAssertFalse(SafariCaptureListener.requirement(for: peer, team: "ABCDE12345").contains("dev.omnesis.desktop.capture\""))
        }
    }

    func testAPageReachesTheServiceOnlyOverAConnectionToTheCodeTheClientRequires() async throws {
        let library = Library(online: true)
        let served = Served(try await stored(library)) { _ in .safariExtension }

        let impostor = served.client(requiring: SafariCaptureTrust.requirement(.service, team: "ABCDE12345"))
        let refused = try await send(page(), with: impostor)
        XCTAssertEqual(refused["reason"] as? String, "network", "the page stays queued in Safari")
        let unknown = try await send(["type": "status"], with: impostor)
        XCTAssertEqual(unknown["reason"] as? String, "unavailable", "never read as unpaired")
        XCTAssertEqual(served.handled.value, 0, "no request left the client")
        XCTAssertTrue(library.requests.isEmpty)

        let delivered = try await send(page(), with: served.client(requiring: try ownRequirement()))
        XCTAssertEqual(delivered["status"] as? Int, 200)
        XCTAssertEqual(served.handled.value, 1)
        XCTAssertEqual(library.requests.count, 1)
    }

    func testTheServiceRefusesAProcessThatIsNotSignedAsAnOmnesisComponent() async throws {
        let library = Library(online: true)
        let served = Served(try await stored(library)) { SafariCaptureListener.production(team: "ABCDE12345", pid: $0.processIdentifier) }
        XCTAssertNil(SafariCaptureListener.production(team: "ABCDE12345", pid: getpid()))
        let reply = try await send(page(), with: served.client(requiring: try ownRequirement()))
        XCTAssertEqual(reply["reason"] as? String, "network")
        XCTAssertEqual(served.handled.value, 0)
        XCTAssertTrue(library.requests.isEmpty)
    }

    func testAnAcceptedConnectionCarriesOnlyMessagesFromTheKindItWasAcceptedAs() async throws {
        let library = Library(online: true)
        // Accepted as the extension, but bound to a signature this process does not have.
        let served = Served(try await stored(library), identify: { _ in .safariExtension }) {
            SafariCaptureListener.requirement(for: $0, team: "ABCDE12345")
        }
        let reply = try await send(page(), with: served.client(requiring: try ownRequirement()))
        XCTAssertEqual(reply["reason"] as? String, "network")
        XCTAssertEqual(served.handled.value, 0)
        XCTAssertTrue(library.requests.isEmpty)
    }

    func testOperationsAreRefusedToEveryComponentThatMayNotSendThem() async throws {
        let capture = try await stored(Library(online: true))
        let native = try SafariCaptureLink.decode(SafariCaptureLink.request(.native, fields: ["message": page()]))
        let helperPage = await capture.handle(native, from: .backgroundHelper)
        XCTAssertEqual(helperPage["reason"] as? String, "refused")
        for operation: SafariCaptureLink.Operation in [.status, .store, .clear, .repin] {
            let reply = await capture.handle(try SafariCaptureLink.decode(SafariCaptureLink.request(operation)), from: .backgroundHelper)
            XCTAssertEqual(reply["reason"] as? String, "refused", operation.rawValue)
        }
        let fromExtension = await capture.handle(try SafariCaptureLink.decode(SafariCaptureLink.request(.forget)), from: .safariExtension)
        XCTAssertEqual(fromExtension["reason"] as? String, "refused")
        let held = await capture.handle(["v": 1, "op": "status"], from: .application)
        XCTAssertNotNil(held["credential"] as? [String: Any], "nothing above dropped the credential")

        let forgotten = await capture.handle(try SafariCaptureLink.decode(SafariCaptureLink.request(.forget)), from: .backgroundHelper)
        XCTAssertEqual(forgotten["ok"] as? Bool, true)
        let after = await capture.handle(["v": 1, "op": "status"], from: .application)
        XCTAssertTrue(after["credential"] is NSNull)
    }

    // MARK: - Certificate renewal

    private func repin(_ fields: [String: Any]) throws -> [String: Any] {
        try SafariCaptureLink.decode(SafariCaptureLink.request(.repin, fields: fields))
    }

    private var renewal: [String: Any] {
        [
            "deviceId": deviceId,
            "generation": "fictional-generation",
            "url": "https://library.example.com:7600",
            "fingerprint": String(repeating: "b", count: 64),
        ]
    }

    func testARenewedCertificateIsPinnedWithTheSameTokenOnlyAtTheAppsRequest() async throws {
        let library = Library(online: true)
        let capture = service(library)
        let nothingHeld = await capture.handle(try repin(renewal), from: .application)
        XCTAssertEqual(nothingHeld["reason"] as? String, "refused")
        _ = await capture.handle(try SafariCaptureLink.decode(SafariCaptureLink.request(.store, fields: ["credential": credential()])), from: .application)

        for peer: SafariCapturePeer? in [nil, .safariExtension] {
            let reply = await capture.handle(try repin(renewal), from: peer)
            XCTAssertEqual(reply["reason"] as? String, "refused")
        }
        let moved = await capture.handle(try repin(renewal), from: .application)
        let held = try XCTUnwrap(moved["credential"] as? [String: Any])
        XCTAssertEqual(held["fingerprint"] as? String, String(repeating: "b", count: 64))
        XCTAssertEqual(held["tlsMode"] as? String, "pinned-leaf")
        XCTAssertEqual(held["deviceId"] as? String, deviceId)
        XCTAssertNil(held["token"])

        _ = await capture.handle(try SafariCaptureLink.decode(SafariCaptureLink.request(.native, fields: ["message": page()])), from: .safariExtension)
        let request = try XCTUnwrap(library.requests.first)
        XCTAssertEqual(request.url?.absoluteString, "https://library.example.com:7600/documents")
        XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer fictional-web-token", "the same token, newly pinned")
    }

    func testARepinNeverChangesWhereOrWithWhatPagesAreSent() async throws {
        let capture = service(Library(online: true))
        _ = await capture.handle(try SafariCaptureLink.decode(SafariCaptureLink.request(.store, fields: ["credential": credential()])), from: .application)
        var changes: [[String: Any]] = []
        let others: [(String, String)] = [
            ("deviceId", "another-device"), ("generation", "another-generation"), ("url", "https://elsewhere.example.org"),
            ("fingerprint", "not-a-fingerprint"), ("fingerprint", String(repeating: "B", count: 64)),
        ]
        for (key, value) in others {
            var fields = renewal
            fields[key] = value
            changes.append(fields)
        }
        var missing = renewal
        missing["fingerprint"] = nil
        changes.append(missing)
        for fields in changes {
            let reply = await capture.handle(try repin(fields), from: .application)
            XCTAssertEqual(reply["reason"] as? String, "refused", "\(fields)")
        }
        let status = await capture.handle(["v": 1, "op": "status"], from: .application)
        XCTAssertEqual((status["credential"] as? [String: Any])?["fingerprint"] as? String, String(repeating: "a", count: 64))

        // A credential pinned to the library's key is never moved to a certificate pin.
        let keyPinned = service(Library(online: true))
        var strict = credential()
        strict["tlsMode"] = "pinned-key-strict"
        strict["fingerprint"] = nil
        strict["spkiFingerprint"] = String(repeating: "d", count: 64)
        strict["directCandidates"] = [] as [Any]
        let storeStrict = try SafariCaptureLink.decode(SafariCaptureLink.request(.store, fields: ["credential": strict]))
        let stored = await keyPinned.handle(storeStrict, from: .application)
        XCTAssertNotNil(stored["credential"] as? [String: Any])
        let refused = await keyPinned.handle(try repin(renewal), from: .application)
        XCTAssertEqual(refused["reason"] as? String, "refused")
    }
}

private final class Counter: @unchecked Sendable {
    private let lock = NSLock()
    private var count = 0

    var value: Int {
        lock.lock()
        defer { lock.unlock() }
        return count
    }

    func increment() {
        lock.lock()
        count += 1
        lock.unlock()
    }
}
