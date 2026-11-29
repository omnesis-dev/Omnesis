// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// The pairing a device-key binding last settled or tried. It lives in the enrollment Keychain,
/// beside the device key, never in the pairing bundle, and it is named by the pairing generation:
/// a pair or repair issues a new generation and clears the key from the gateway's row, so a new
/// generation binds again.
struct DeviceKeyBindingRecord: Codable, Equatable {
    static let key = "device.key.binding.v1"
    let origin: String
    let deviceId: String
    let pairingGeneration: String?
    /// True once the gateway gave an answer that retrying cannot change for this pairing.
    var settled: Bool
    var attemptedAt: TimeInterval

    init(pairing: Pairing, settled: Bool, attemptedAt: TimeInterval) {
        origin = pairing.url.absoluteString
        deviceId = pairing.deviceId
        pairingGeneration = pairing.pairingGeneration
        self.settled = settled
        self.attemptedAt = attemptedAt
    }

    func names(_ pairing: Pairing) -> Bool {
        origin == pairing.url.absoluteString && deviceId == pairing.deviceId && pairingGeneration == pairing.pairingGeneration
    }

    static func load(_ store: any PairingStore) -> Self? {
        guard let raw = try? store.get(key) else { return nil }
        return try? JSONDecoder().decode(Self.self, from: Data(raw.utf8))
    }

    func save(_ store: any PairingStore) {
        guard let data = try? JSONEncoder().encode(self), let raw = String(data: data, encoding: .utf8) else { return }
        try? store.set(raw, forKey: Self.key)
    }
}

/// Lets one binding run at a time in the process, so a foreground and a fresh pairing arriving
/// together send one challenge rather than two.
final class DeviceKeyBindingGate: @unchecked Sendable {
    static let shared = DeviceKeyBindingGate()
    private let lock = NSLock()
    private var running = false

    func enter() -> Bool {
        lock.withLock {
            guard !running else { return false }
            running = true
            return true
        }
    }

    func leave() {
        lock.withLock { running = false }
    }
}

/// Puts this install's device key on the paired device's own gateway row, so that signing in
/// with the Omnesis account later lands on the same device instead of a new one. Runs for any
/// pairing whose gateway advertises `deviceKeyBinding` on `/status`, over the same transport
/// the app uses for that pairing; a gateway that does not advertise it is never asked.
/// Opportunistic: an outage or a refusal changes nothing else and is never shown; it is tried
/// again a day later, or at once for a new pairing.
struct DeviceKeyBinder: Sendable {
    enum Outcome: Equatable {
        /// Nothing sent: the gateway does not advertise binding, already settled for this
        /// pairing, tried within the day, another run in flight, or the device key is not
        /// readable yet.
        case skipped
        case bound
        /// The gateway's row holds another key, or another device holds this one.
        case refused
        case failed
    }

    static let retryInterval: TimeInterval = 24 * 60 * 60
    static let settlingRefusals: Set = ["DEVICE_KEY_DIFFERS", "DEVICE_KEY_HELD_ELSEWHERE"]

    var store: any PairingStore = DeviceEnrollmentKey.sharedStore()
    var deviceKey: @Sendable () throws -> any DeviceEnrollmentSigning = { try DeviceEnrollmentKey.loadOrCreate() }
    var session: @Sendable () -> any URLSessionLike = { OmnesisURLSession.shared }
    var gate: DeviceKeyBindingGate = .shared
    var now: @Sendable () -> TimeInterval = { Date().timeIntervalSince1970 }

    /// `capabilities` are those of the status snapshot for this pairing's gateway; nil when none
    /// has been read yet.
    @discardableResult
    func bindIfNeeded(pairing: Pairing, capabilities: GatewayCapabilities?) async -> Outcome {
        guard capabilities?.supportsDeviceKeyBinding == true, gate.enter() else { return .skipped }
        defer { gate.leave() }
        if let previous = DeviceKeyBindingRecord.load(store), previous.names(pairing),
           previous.settled || now() - previous.attemptedAt < Self.retryInterval {
            return .skipped
        }
        // Before the first unlock the key cannot be read; the next foreground tries again.
        guard let key = try? deviceKey() else { return .skipped }
        var record = DeviceKeyBindingRecord(pairing: pairing, settled: false, attemptedAt: now())
        record.save(store)
        let outcome = await bind(pairing: pairing, key: key)
        if outcome != .failed {
            record.settled = true
            record.save(store)
        }
        return outcome
    }

    private func bind(pairing: Pairing, key: any DeviceEnrollmentSigning) async -> Outcome {
        let client = AdminClient(
            baseURL: pairing.url,
            token: pairing.token,
            pairingGeneration: pairing.pairingGeneration,
            session: session()
        )
        do {
            let challenge = try await client.deviceKeyChallenge()
            let transcript = try DeviceEnrollmentContract.deviceKeyBindingTranscript(
                deviceId: pairing.deviceId,
                challenge: challenge,
                devicePublicKey: key.publicKey
            )
            try await client.bindDeviceKey(devicePublicKey: key.publicKey, challenge: challenge, signature: key.sign(transcript))
            return .bound
        } catch let error as GatewayClient.Error where Self.settlingRefusals.contains(error.gatewayCode ?? "") {
            return .refused
        } catch {
            AppLog.make(category: "pairing").debug("Device key binding deferred: \(String(describing: error), privacy: .private)")
            return .failed
        }
    }
}

extension AdminClient {
    func deviceKeyChallenge() async throws -> String {
        struct Issued: Decodable { let challenge: String }
        let (data, _) = try await dispatch(method: "POST", path: "/devices/key/challenge", body: Data("{}".utf8))
        return try decodeOrThrow(Issued.self, from: data).challenge
    }

    /// The gateway's schema is strict: these three fields and nothing else.
    func bindDeviceKey(devicePublicKey: String, challenge: String, signature: String) async throws {
        struct Bind: Encodable {
            let devicePublicKey: String
            let challenge: String
            let signature: String
        }
        let body = try encoder.encode(Bind(devicePublicKey: devicePublicKey, challenge: challenge, signature: signature))
        _ = try await dispatch(method: "POST", path: "/devices/key/bind", body: body)
    }
}

#if canImport(UIKit)
@available(iOS 17.0, *)
extension AppStore {
    /// What a pairing that just became current starts without being held up by it: push
    /// registration, and binding the device key so a later account sign-in finds this device.
    func startPairingFollowUps(for pairing: Pairing) {
        Task { await requestPushAndRegister() }
        Task {
            // Whether the gateway takes the binding is on its status, which a new pairing may
            // not have read yet.
            if adminCoord.statusSnapshot == nil { await adminCoord.refreshGatewayStats() }
            await bindDeviceKeyIfNeeded(expected: pairing)
        }
    }

    /// With `expected`, binds only while that pairing is still the current one. Reads the
    /// gateway's capabilities from the status snapshot of the admin clients built for the
    /// current pairing; that snapshot is dropped whenever the pairing changes.
    func bindDeviceKeyIfNeeded(expected: Pairing? = nil) async {
        guard let pairing = pairingCoord.pairing else { return }
        if let expected, expected.url != pairing.url || expected.deviceId != pairing.deviceId
            || expected.pairingGeneration != pairing.pairingGeneration {
            return
        }
        guard adminCoord.searchClient?.baseURL == pairing.url, adminCoord.localDeviceId == pairing.deviceId else { return }
        await DeviceKeyBinder().bindIfNeeded(pairing: pairing, capabilities: adminCoord.statusSnapshot?.capabilities)
    }
}
#endif
