// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
import Omnesis
import os
import SafariCaptureLink

/// Who is on the other end of a capture connection, from its code signature.
public enum SafariCapturePeer: Equatable, Sendable {
    /// Omnesis's Safari extension, running inside the installed app.
    case safariExtension
    /// The Omnesis app itself.
    case application
    /// The background helper, which only ever asks the service to forget everything.
    case backgroundHelper
}

/// This Mac's Safari capture service, run by the capture agent that launchd starts on demand, so
/// capture keeps working while the Omnesis window is closed. The extension's JavaScript holds no address and no credential: its
/// messages arrive here and are answered by the same bridge the iPhone app's extension handler runs,
/// which sends only the allow-listed requests, only to the library the credential names, only with
/// that web-capture credential. The app mints the credential for this Mac's own device and hands it
/// over; it lives in the agent's own Keychain item, which the extension cannot read.
///
/// When the library cannot be reached the bridge answers `network`, and the extension keeps the page
/// in its own durable queue and sends it again later, with the same queue, de-duplication and
/// retry rules it uses everywhere.
public struct SafariCaptureService: Sendable {
    private let store: PairingStore
    private let bridge: SafariBridge

    public init(store: PairingStore, bridge: SafariBridge) {
        self.store = store
        self.bridge = bridge
    }

    /// The service the capture agent runs: its own Keychain item and the pairing's trust rule.
    public static func live() -> SafariCaptureService {
        let store = Keychain(service: "dev.omnesis.desktop.safari-capture")
        return SafariCaptureService(store: store, bridge: .live(store: store))
    }

    public func handle(_ request: [String: Any], from peer: SafariCapturePeer?) async -> [String: Any] {
        guard let peer, let operation = SafariCaptureLink.operation(of: request) else { return Self.refused }
        switch (operation, peer) {
        case (.native, .safariExtension):
            if let reply = noteWebsiteAccess(request["message"]) { return reply }
            notePage(request["message"])
            return await bridge.respond(to: request["message"])
        case (.status, .application):
            return status()
        case (.store, .application):
            return save(request["credential"])
        case (.repin, .application):
            return repin(request)
        case (.clear, .application):
            SafariCaptureCredentials.clear(keychain: store)
            return status()
        case (.forget, .application), (.forget, .backgroundHelper):
            forget()
            return ["ok": true]
        default:
            return Self.refused
        }
    }

    /// Drops the credential, when Omnesis is being removed from this Mac.
    public func forget() {
        SafariCaptureCredentials.clear(keychain: store)
        try? store.delete(Self.pageSeenKey)
        try? store.delete(Self.websitesAllowedKey)
    }

    /// The extension reports whether Safari lets it read every website it asks for, each time it
    /// wakes and whenever that permission changes, so the app can finish its last setup step
    /// without waiting for a page. The report is answered here and never reaches the library.
    /// Nil for every other message.
    private func noteWebsiteAccess(_ message: Any?) -> [String: Any]? {
        guard let message = message as? [String: Any], message["type"] as? String == "access" else { return nil }
        guard let allowed = message["websites"] as? Bool else { return Self.refused }
        do {
            if allowed {
                try store.set(ISO8601DateFormatter().string(from: Date()), forKey: Self.websitesAllowedKey)
            } else {
                try store.delete(Self.websitesAllowedKey)
            }
        } catch {
            Self.log.error("Safari website access could not be recorded: \(String(describing: error), privacy: .public)")
            return ["ok": false, "reason": "unavailable"]
        }
        return ["ok": true]
    }

    /// A page upload reaches the service only once Safari let the extension read a website, so it
    /// is how the app learns that the last setup step is done, whether or not the library answered.
    private func notePage(_ message: Any?) {
        guard let message = message as? [String: Any], message["type"] as? String == "request",
              message["method"] as? String == "POST", message["path"] as? String == "/documents",
              (try? store.get(Self.pageSeenKey)) == nil else { return }
        try? store.set(ISO8601DateFormatter().string(from: Date()), forKey: Self.pageSeenKey)
    }

    /// What the service holds, without the token: enough for the app to decide whether to mint, and
    /// whether Safari has sent a page yet.
    private func status() -> [String: Any] {
        let stored: SafariCaptureCredentials.StoredCredential?
        let pageSeen: Bool
        let websitesAllowed: Bool
        do {
            stored = try SafariCaptureCredentials.stored(keychain: store)
            pageSeen = try store.get(Self.pageSeenKey) != nil
            websitesAllowed = try store.get(Self.websitesAllowedKey) != nil
        } catch {
            return ["ok": false, "reason": "unavailable"]
        }
        guard let stored else {
            return ["ok": true, "credential": NSNull(), "pageSeen": pageSeen, "websitesAllowed": websitesAllowed]
        }
        var summary: [String: Any] = [
            "deviceId": stored.deviceId,
            "url": stored.url,
            "tlsMode": stored.tlsMode,
            "rejected": SafariCaptureCredentials.isRejected(stored, keychain: store),
        ]
        if let generation = stored.generation { summary["generation"] = generation }
        if let fingerprint = stored.fingerprint { summary["fingerprint"] = fingerprint }
        if let spki = stored.spkiFingerprint { summary["spkiFingerprint"] = spki }
        return ["ok": true, "credential": summary, "pageSeen": pageSeen, "websitesAllowed": websitesAllowed]
    }

    private func save(_ value: Any?) -> [String: Any] {
        guard let value, JSONSerialization.isValidJSONObject(value),
              let data = try? JSONSerialization.data(withJSONObject: value),
              let credential = try? JSONDecoder().decode(SafariCaptureCredentials.StoredCredential.self, from: data),
              credential.baseURL != nil
        else { return Self.refused }
        do {
            try SafariCaptureCredentials.commit(credential, keychain: store)
        } catch {
            Self.log.error("Safari capture credential could not be stored: \(String(describing: error), privacy: .public)")
            return ["ok": false, "reason": "unavailable"]
        }
        return status()
    }

    /// Moves the held credential's certificate pin to a library's renewed certificate, keeping its
    /// token. Only a credential pinned to one certificate is moved, and only when the request names
    /// the same device, connection and address, so it never changes where pages go or with what.
    private func repin(_ request: [String: Any]) -> [String: Any] {
        guard let fingerprint = request["fingerprint"] as? String,
              fingerprint.count == 64, fingerprint.allSatisfy({ $0.isHexDigit && !$0.isUppercase }) else { return Self.refused }
        let held: SafariCaptureCredentials.StoredCredential?
        do {
            held = try SafariCaptureCredentials.stored(keychain: store)
        } catch {
            return ["ok": false, "reason": "unavailable"]
        }
        guard let held, held.tlsMode == PairingTlsMode.pinnedLeaf.rawValue, held.spkiFingerprint == nil,
              held.deviceId == request["deviceId"] as? String, held.generation == request["generation"] as? String,
              held.url == request["url"] as? String else { return Self.refused }
        let moved = SafariCaptureCredentials.StoredCredential(
            url: held.url,
            token: held.token,
            deviceId: held.deviceId,
            generation: held.generation,
            tlsMode: held.tlsMode,
            fingerprint: fingerprint,
            spkiFingerprint: nil,
            directCandidates: held.directCandidates
        )
        guard moved.baseURL != nil else { return Self.refused }
        do {
            try SafariCaptureCredentials.commit(moved, keychain: store)
        } catch {
            Self.log.error("Safari capture credential could not be stored: \(String(describing: error), privacy: .public)")
            return ["ok": false, "reason": "unavailable"]
        }
        return status()
    }

    static let pageSeenKey = "safari.page-seen.v1"
    static let websitesAllowedKey = "safari.websites-allowed.v1"
    static let refused: [String: Any] = ["ok": false, "reason": "refused"]
    static let log = Logger(subsystem: "dev.omnesis.desktop", category: "safari-capture")
}
