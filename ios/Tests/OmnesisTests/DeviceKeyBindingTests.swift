// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import CryptoKit
import Foundation
@testable import Omnesis
import XCTest

/// A paired device puts its device key on its own gateway row once per pairing, over the
/// pairing's own transport, so a later account sign-in lands on the same device.
final class DeviceKeyBindingTests: XCTestCase {
    private let clock = 1_800_000_000.0
    private let advertised = GatewayCapabilities(deviceKeyBinding: GatewayCapabilityRange(min: 1, max: 1))

    func testAGatewayThatDoesNotAdvertiseBindingIsNeverAsked() async throws {
        let unadvertised: [GatewayCapabilities?] = [
            nil,
            GatewayCapabilities(),
            GatewayCapabilities(taskConversations: GatewayCapabilityRange(min: 1, max: 1)),
            GatewayCapabilities(deviceKeyBinding: GatewayCapabilityRange(min: 2, max: 3)),
        ]
        let store = InMemoryStore()
        let session = BindingSession()
        let subject = try binder(store: store, session: session)
        for capabilities in unadvertised {
            let outcome = try await subject.bindIfNeeded(pairing: pairing(), capabilities: capabilities)
            XCTAssertEqual(outcome, .skipped)
        }
        XCTAssertTrue(session.paths.isEmpty)
        XCTAssertNil(DeviceKeyBindingRecord.load(store), "Nothing recorded, so the gateway is asked once it advertises binding")

        let upgraded = try await subject.bindIfNeeded(pairing: pairing(), capabilities: advertised)
        XCTAssertEqual(upgraded, .bound)
        XCTAssertEqual(session.paths, ["/devices/key/challenge", "/devices/key/bind"])
    }

    func testAPairingOfEveryTlsModeBindsAndSignsTheContractTranscript() async throws {
        for mode in [PairingTlsMode.pinnedLeaf, .pinnedLeafStrict, .pinnedKeyStrict, .system, .legacy] {
            let store = InMemoryStore()
            let session = BindingSession()
            let key = try softwareKey()
            let pairing = try pairing(tlsMode: mode)
            let outcome = try await binder(store: store, session: session, key: key).bindIfNeeded(
                pairing: pairing,
                capabilities: advertised
            )
            XCTAssertEqual(outcome, .bound, "\(mode)")
            XCTAssertEqual(session.paths, ["/devices/key/challenge", "/devices/key/bind"])
            XCTAssertEqual(session.methods, ["POST", "POST"])
            XCTAssertEqual(session.bearers, ["Bearer omn_paired", "Bearer omn_paired"])
            XCTAssertEqual(session.generations, ["tok_first", "tok_first"])

            let body = try XCTUnwrap(JSONSerialization.jsonObject(with: XCTUnwrap(session.lastBody)) as? [String: String])
            XCTAssertEqual(Set(body.keys), ["devicePublicKey", "challenge", "signature"], "The gateway's schema is strict")
            XCTAssertEqual(body["devicePublicKey"], key.publicKey)
            XCTAssertEqual(body["challenge"], BindingSession.challenge)
            let transcript = try DeviceEnrollmentContract.deviceKeyBindingTranscript(
                deviceId: pairing.deviceId,
                challenge: BindingSession.challenge,
                devicePublicKey: key.publicKey
            )
            let publicKey = try P256.Signing.PublicKey(derRepresentation: XCTUnwrap(cloudBase64URL(key.publicKey)))
            let signature = try P256.Signing.ECDSASignature(derRepresentation: XCTUnwrap(cloudBase64URL(XCTUnwrap(body["signature"]))))
            XCTAssertTrue(publicKey.isValidSignature(signature, for: transcript))

            let record = try XCTUnwrap(DeviceKeyBindingRecord.load(store))
            XCTAssertTrue(record.settled)
            XCTAssertTrue(record.names(pairing))
            XCTAssertEqual(record.attemptedAt, clock)
        }
    }

    func testASettledPairingIsNeverBoundAgain() async throws {
        let store = InMemoryStore()
        let session = BindingSession()
        let pairing = try pairing()
        let subject = try binder(store: store, session: session)
        let first = await subject.bindIfNeeded(pairing: pairing, capabilities: advertised)
        XCTAssertEqual(first, .bound)
        var muchLater = subject
        let nextMonth = clock + 30 * DeviceKeyBinder.retryInterval
        muchLater.now = { nextMonth }
        let again = await muchLater.bindIfNeeded(pairing: pairing, capabilities: advertised)
        XCTAssertEqual(again, .skipped)
        XCTAssertEqual(session.paths.count, 2)
    }

    func testANewPairingGenerationBindsAgain() async throws {
        let store = InMemoryStore()
        let session = BindingSession()
        let subject = try binder(store: store, session: session)
        let first = try await subject.bindIfNeeded(pairing: pairing(), capabilities: advertised)
        XCTAssertEqual(first, .bound)
        let repaired = try pairing(generation: "tok_second")
        let second = await subject.bindIfNeeded(pairing: repaired, capabilities: advertised)
        XCTAssertEqual(second, .bound)
        XCTAssertEqual(session.paths.count, 4)
        XCTAssertEqual(session.generations.last, "tok_second")
        XCTAssertTrue(try XCTUnwrap(DeviceKeyBindingRecord.load(store)).names(repaired))
    }

    func testAPairingWithAnotherGatewayOrDeviceBindsAgain() async throws {
        let store = InMemoryStore()
        let session = BindingSession()
        let subject = try binder(store: store, session: session)
        _ = try await subject.bindIfNeeded(pairing: pairing(), capabilities: advertised)
        let elsewhere = try await subject.bindIfNeeded(pairing: pairing(url: "https://other.example.test"), capabilities: advertised)
        XCTAssertEqual(elsewhere, .bound)
        let otherDevice = try await subject.bindIfNeeded(
            pairing: pairing(deviceId: "11111111-2222-4333-8444-555555555555"),
            capabilities: advertised
        )
        XCTAssertEqual(otherDevice, .bound)
        XCTAssertEqual(session.paths.count, 6)
    }

    func testAFailureIsQuietAndWaitsADayBeforeTryingAgain() async throws {
        let refused = #"{"error":"Device key binding refused","code":"DEVICE_KEY_BINDING_REFUSED"}"#
        let failures: [(label: String, session: BindingSession)] = [
            ("not found", BindingSession(challengeReply: .status(404, #"{"error":"Not found"}"#))),
            ("network", BindingSession(challengeReply: .failure(URLError(.notConnectedToInternet)))),
            ("unreadable challenge", BindingSession(challengeReply: .status(200, "<html>"))),
            ("bad token", BindingSession(challengeReply: .status(401, #"{"error":"Unauthorized"}"#))),
            ("server error", BindingSession(bindReply: .status(500, #"{"error":"Internal error"}"#))),
            ("refused signature", BindingSession(bindReply: .status(403, refused))),
            ("another conflict", BindingSession(bindReply: .status(409, #"{"error":"Conflict","code":"SOMETHING_ELSE"}"#))),
        ]
        for (label, session) in failures {
            let store = InMemoryStore()
            let pairing = try pairing()
            let subject = try binder(store: store, session: session)
            let first = await subject.bindIfNeeded(pairing: pairing, capabilities: advertised)
            XCTAssertEqual(first, .failed, label)
            let record = try XCTUnwrap(DeviceKeyBindingRecord.load(store), label)
            XCTAssertFalse(record.settled, label)
            XCTAssertEqual(record.attemptedAt, clock, label)
            let attempts = session.paths.count

            var soon = subject
            let laterToday = clock + DeviceKeyBinder.retryInterval - 60
            soon.now = { laterToday }
            let retried = await soon.bindIfNeeded(pairing: pairing, capabilities: advertised)
            XCTAssertEqual(retried, .skipped, label)
            XCTAssertEqual(session.paths.count, attempts, "\(label): a foreground soon after a failure must not retry")

            var tomorrow = subject
            let nextDay = clock + DeviceKeyBinder.retryInterval
            tomorrow.now = { nextDay }
            _ = await tomorrow.bindIfNeeded(pairing: pairing, capabilities: advertised)
            XCTAssertGreaterThan(session.paths.count, attempts, label)
        }
    }

    func testRefusalsThatRetryingCannotChangeSettleThePairing() async throws {
        for code in ["DEVICE_KEY_DIFFERS", "DEVICE_KEY_HELD_ELSEWHERE"] {
            let store = InMemoryStore()
            let session = BindingSession(bindReply: .status(409, #"{"error":"Refused","code":"\#(code)"}"#))
            let pairing = try pairing()
            let subject = try binder(store: store, session: session)
            let outcome = await subject.bindIfNeeded(pairing: pairing, capabilities: advertised)
            XCTAssertEqual(outcome, .refused, code)
            XCTAssertTrue(try XCTUnwrap(DeviceKeyBindingRecord.load(store)).settled, code)

            var nextWeek = subject
            let later = clock + 7 * DeviceKeyBinder.retryInterval
            nextWeek.now = { later }
            let again = await nextWeek.bindIfNeeded(pairing: pairing, capabilities: advertised)
            XCTAssertEqual(again, .skipped, code)
            XCTAssertEqual(session.paths.count, 2, code)
        }
    }

    func testAnUnreadableDeviceKeySendsAndRecordsNothing() async throws {
        let store = InMemoryStore()
        let session = BindingSession()
        let pairing = try pairing()
        var locked = try binder(store: store, session: session)
        locked.deviceKey = { throw KeychainLocked() }
        let outcome = await locked.bindIfNeeded(pairing: pairing, capabilities: advertised)
        XCTAssertEqual(outcome, .skipped)
        XCTAssertTrue(session.paths.isEmpty)
        XCTAssertNil(DeviceKeyBindingRecord.load(store))

        let unlocked = try await binder(store: store, session: session).bindIfNeeded(pairing: pairing, capabilities: advertised)
        XCTAssertEqual(unlocked, .bound, "Once the key is readable the next run binds at once")
    }

    func testTheTokenRotationRecordIsLeftAlone() async throws {
        let store = InMemoryStore()
        let pairing = try pairing()
        let none = try await binder(store: store, session: BindingSession()).bindIfNeeded(pairing: pairing, capabilities: advertised)
        XCTAssertEqual(none, .bound)
        XCTAssertNil(DeviceEnrollmentRecord.load(store), "A QR pairing must never start rotating its token")

        let signedIn = InMemoryStore()
        DeviceEnrollmentRecord.begin(origin: pairing.url, spkiFingerprint: String(repeating: "c", count: 64), store: signedIn, now: 5)
        let before = try signedIn.get(DeviceEnrollmentRecord.key)
        let outcome = try await binder(store: signedIn, session: BindingSession()).bindIfNeeded(pairing: pairing, capabilities: advertised)
        XCTAssertEqual(outcome, .bound)
        XCTAssertEqual(try signedIn.get(DeviceEnrollmentRecord.key), before)
    }

    func testOnlyOneBindingRunsAtATime() async throws {
        let store = InMemoryStore()
        let session = BindingSession()
        let gate = DeviceKeyBindingGate()
        var subject = try binder(store: store, session: session)
        subject.gate = gate
        XCTAssertTrue(gate.enter())
        let concurrent = try await subject.bindIfNeeded(pairing: pairing(), capabilities: advertised)
        XCTAssertEqual(concurrent, .skipped)
        XCTAssertTrue(session.paths.isEmpty)
        XCTAssertNil(DeviceKeyBindingRecord.load(store))
        gate.leave()
        let next = try await subject.bindIfNeeded(pairing: pairing(), capabilities: advertised)
        XCTAssertEqual(next, .bound)
        XCTAssertTrue(gate.enter(), "A finished run releases the gate")
    }

    private func softwareKey() throws -> any DeviceEnrollmentSigning {
        try DeviceEnrollmentKey.loadOrCreate(store: InMemoryStore(), enclaveAvailable: false)
    }

    private func pairing(
        url: String = "https://gateway.example.test",
        deviceId: String = "99999999-8888-4777-8666-555555555555",
        generation: String = "tok_first",
        tlsMode: PairingTlsMode = .pinnedLeaf
    ) throws
        -> Pairing {
        try Pairing(
            url: XCTUnwrap(URL(string: url)),
            token: "omn_paired",
            pairingGeneration: generation,
            accountId: "local",
            deviceId: deviceId,
            gatewayName: "Fictional gateway",
            scopes: ["read", "write", "admin"],
            fingerprint: tlsMode == .pinnedLeaf || tlsMode == .pinnedLeafStrict ? String(repeating: "a", count: 64) : nil,
            spkiFingerprint: tlsMode == .pinnedKeyStrict ? String(repeating: "b", count: 64) : nil,
            tlsMode: tlsMode
        )
    }

    private func binder(
        store: any PairingStore,
        session: BindingSession,
        key: (any DeviceEnrollmentSigning)? = nil
    ) throws
        -> DeviceKeyBinder {
        let signing = try key ?? softwareKey()
        let clock = clock
        return DeviceKeyBinder(
            store: store,
            deviceKey: { signing },
            session: { session },
            gate: DeviceKeyBindingGate(),
            now: { clock }
        )
    }
}

/// `deviceKeyBinding` on `GET /status` is what lets the app ask a gateway to bind.
final class DeviceKeyBindingCapabilityTests: XCTestCase {
    func testOnlyAnAdvertisedVersionOneSupportsBinding() throws {
        XCTAssertFalse(try status(nil).capabilities.supportsDeviceKeyBinding)
        XCTAssertFalse(try status("{}").capabilities.supportsDeviceKeyBinding)
        XCTAssertFalse(try status(#"{"taskConversations":{"min":1,"max":1}}"#).capabilities.supportsDeviceKeyBinding)
        XCTAssertFalse(try status(#"{"deviceKeyBinding":{"min":2,"max":3}}"#).capabilities.supportsDeviceKeyBinding)
        XCTAssertFalse(try status(#"{"deviceKeyBinding":true}"#).capabilities.supportsDeviceKeyBinding)
        let advertised = try status(#"{"taskNoteCapture":{"min":1,"max":1},"deviceKeyBinding":{"min":1,"max":1}}"#)
        XCTAssertEqual(advertised.capabilities.deviceKeyBinding, GatewayCapabilityRange(min: 1, max: 1))
        XCTAssertTrue(advertised.capabilities.supportsDeviceKeyBinding)
        XCTAssertTrue(advertised.capabilities.supportsTaskNoteCapture, "One entry does not disturb another")
        XCTAssertTrue(try status(#"{"deviceKeyBinding":{"min":1,"max":4}}"#).capabilities.supportsDeviceKeyBinding)
    }

    private func status(_ capabilities: String?) throws -> StatusSnapshot {
        let field = capabilities.map { #","capabilities":\#($0)"# } ?? ""
        return try JSONDecoder().decode(StatusSnapshot.self, from: Data(#"{"documents":{"total":0,"bySource":{}}\#(field)}"#.utf8))
    }
}

private struct KeychainLocked: Error {}

private final class BindingSession: URLSessionLike, @unchecked Sendable {
    enum Reply {
        case status(Int, String)
        case failure(URLError)
    }

    static let challenge = String(repeating: "k", count: 43)
    private let lock = NSLock()
    private let bindReply: Reply
    private let challengeReply: Reply?
    private var requests: [URLRequest] = []

    init(bindReply: Reply = .status(200, #"{"bound":true}"#), challengeReply: Reply? = nil) {
        self.bindReply = bindReply
        self.challengeReply = challengeReply
    }

    var paths: [String] {
        lock.withLock { requests.compactMap(\.url?.path) }
    }

    var methods: [String?] {
        lock.withLock { requests.map(\.httpMethod) }
    }

    var bearers: [String?] {
        lock.withLock { requests.map { $0.value(forHTTPHeaderField: "Authorization") } }
    }

    var generations: [String?] {
        lock.withLock { requests.map { $0.value(forHTTPHeaderField: "Omnesis-Pairing-Generation") } }
    }

    var lastBody: Data? {
        lock.withLock { requests.last?.httpBody }
    }

    func data(for request: URLRequest) async throws -> (Data, URLResponse) {
        lock.withLock { requests.append(request) }
        let isChallenge = request.url?.path == "/devices/key/challenge"
        let reply = isChallenge ? challengeReply ?? .status(200, #"{"challenge":"\#(Self.challenge)","expiresAt":1}"#) : bindReply
        switch reply {
        case .failure(let error):
            throw error
        case .status(let status, let body):
            let response = try XCTUnwrap(HTTPURLResponse(
                url: XCTUnwrap(request.url),
                statusCode: status,
                httpVersion: nil,
                headerFields: nil
            ))
            return (Data(body.utf8), response)
        }
    }
}
