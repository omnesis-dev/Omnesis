// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// Shared `URLSession` used by every iOS transport client (`GatewayClient`,
/// `AdminClient`, `SearchClient`, `DeviceSocket`).
///
/// The persisted pairing trust mode is authoritative: system trust uses
/// ``systemTrust``, pinned-leaf trust requires a valid fingerprint, and
/// malformed pinned state gets a session that rejects every TLS challenge.
/// Pairings written before the explicit mode key infer pinned trust when a
/// fingerprint exists and legacy trust otherwise.
///
/// A pinned session also knows the paired host, so a renewed publicly trusted
/// certificate on a DNS name keeps working. When it sees one, it calls the
/// handler installed with ``setSystemTrustUpgradeHandler(_:)`` with the host
/// and pin it verified; the app uses that to persist system trust for the
/// pairing those still describe. The notification-service extension
/// installs none, so it only recovers the connection.
///
/// Without this plumbing the pin would only be enforced during the pairing
/// exchange itself — every other call (Apple Health upload, search, sync
/// poll, WebSocket events) would fall back to system trust, which can't
/// validate the gateway's auto-generated self-signed cert. The result
/// would be a paired-but-mute iPhone after the gateway flips to HTTPS.
public enum OmnesisURLSession {
    /// Split-key names used only when reading pairings written before the
    /// atomic `PairingCredentialBundle` representation.
    public static let fingerprintKeychainKey = "gateway.fingerprint"
    public static let tlsModeKeychainKey = "gateway.tlsMode"
    public static let urlKeychainKey = "gateway.url"

    /// The session for anything the platform's own trust evaluation covers. It is
    /// `URLSession.shared` without the HTTP cache; see
    /// ``Foundation/URLSessionConfiguration/withoutResponseCache()``.
    static let systemTrust = URLSession(configuration: .default.withoutResponseCache())

    /// Lowercase-hex SHA-256 of the leaf cert. 64 hex chars exactly.
    private static let fingerprintPattern = "^[0-9a-fA-F]{64}$"

    private static let lock = NSLock()
    private static var cached: URLSession?
    private static var cachedCredential: PairingCredentialBundle?
    private static var systemTrustUpgradeHandler: PinnedSession.SystemTrustVerified?

    /// The session handed out for every access made while the store is
    /// unreadable. Held apart from ``cached`` so a later successful read still
    /// wins, and a `let` so reuse is structural: a `URLSession` retains its
    /// delegate until it is invalidated, and minting one per failed read would
    /// accumulate them. Nothing about a rejecting session goes stale, so it
    /// never needs replacing.
    private static let unreadableFallback: URLSession = RejectingTrustSession.make()

    /// Where the persisted trust contract is read from. Production reads the
    /// pairing Keychain; tests substitute a fake via ``_setStore(_:)``.
    private static var store: PairingStore = Keychain()

    /// Resolved session for transport clients. Lazy + thread-safe; the
    /// first call reads the stored trust contract, subsequent calls return
    /// the cached instance. Call ``reset()`` after re-pair / unpair so the
    /// next access re-reads the (possibly new) fingerprint.
    ///
    /// Only a contract that was actually read becomes the cached session.
    /// An unreadable store still yields a session that rejects every TLS
    /// challenge — an unavailable contract must never downgrade a pinned
    /// pairing to WebPKI — but that session is never adopted as the contract,
    /// so the next access reads the store again. Pairing values are stored
    /// `AfterFirstUnlockThisDeviceOnly` (see `Keychain.addQuery`), so a
    /// process launched by push or a background task before the first unlock
    /// after a reboot reads them as unavailable; adopting that would keep
    /// every later access rejecting for the life of the process, long after
    /// the item became readable.
    ///
    /// While the store is unreadable each access costs one local `securityd`
    /// lookup, and the retrying stops as soon as a read succeeds. Most callers
    /// resolve this once, when they build a transport client;
    /// `PushRegistrationCoordinator` resolves it per request, so during that
    /// window each of its requests pays a lookup — cheap next to the network
    /// call it is about to fail.
    public static var shared: URLSession {
        lock.lock()
        defer { lock.unlock() }
        if let cached { return cached }
        // The store is read under the lock so a concurrent `reset()` cannot be
        // overtaken: a resolve that read pre-change state would otherwise
        // install it after the reset meant to discard it.
        switch resolve(from: store) {
        case .contract(let session, let credential):
            cached = session
            cachedCredential = credential
            return session
        case .unreadable:
            return unreadableFallback
        }
    }

    /// ``shared`` for request/response clients, resolved now like ``shared`` is. A request its
    /// routed session's loopback endpoint refused is repaired and sent once more; see
    /// ``RouteHealingSession``. Streaming and WebSocket callers use ``shared`` directly.
    public static var client: RouteHealingSession {
        RouteHealingSession(session: shared)
    }

    /// Discard the cached session so the next access re-reads the store.
    /// Call from `PairingService` after the pairing bundle changes.
    ///
    /// Legacy sessions stay valid for live clients (#75). Routed sessions are
    /// scoped to one pairing generation and retire their listener and streams.
    public static func reset() {
        lock.lock()
        defer { lock.unlock() }
        if let pinned = cached?.delegate as? PinnedSession, pinned.hasDirectRoute { pinned.retireRouting() }
        cached = nil
        cachedCredential = nil
    }

    /// Checks the cached routed session's local endpoint, which iOS can close while the app is
    /// suspended. Never resolves a session; without a routed one this does nothing.
    public static func verifyRouting() {
        lock.lock()
        let pinned = cached?.delegate as? PinnedSession
        lock.unlock()
        pinned?.verifyRoutingInBackground()
    }

    /// Replace route facts on the currently cached authority without retiring
    /// its existing HTTP uploads. Old/new pairing generations cannot cross.
    public static func updateDirectCandidates(expected authority: PairingCredentialBundle, candidates: [GatewayDirectCandidate]) throws {
        lock.lock()
        defer { lock.unlock() }
        guard let cachedCredential, cachedCredential.sameAuthority(as: authority),
              let raw = try store.get(PairingCredentialBundle.key),
              let current = try? PairingCredentialBundle.decode(raw), current.sameAuthority(as: authority),
              let owner = cached?.delegate as? PinnedSession else { return }
        try owner.updateCandidates(candidates)
        self.cachedCredential = current
    }

    /// Install what a pinned session calls, with its host and pin, when the
    /// gateway's chain verifies under the system roots for the paired host.
    /// Sessions resolved before the call use it too, including ones dropped
    /// by ``reset()`` that live clients still hold, so the handler must check
    /// that the host and pin still describe the current pairing. Pass `nil` to
    /// remove it.
    public static func setSystemTrustUpgradeHandler(_ handler: PinnedSession.SystemTrustVerified?) {
        lock.lock()
        defer { lock.unlock() }
        systemTrustUpgradeHandler = handler
    }

    /// Runs the installed handler outside the lock, so a handler that resolves
    /// or resets the shared session cannot deadlock.
    private static func notifySystemTrustVerified(host: String, fingerprintHex: String) {
        lock.lock()
        let handler = systemTrustUpgradeHandler
        lock.unlock()
        handler?(host, fingerprintHex)
    }

    /// Pure routing helper extracted so unit tests can drive the persisted
    /// trust contract without spinning up a Keychain. `host` is the paired
    /// gateway's host, which decides whether a pinned session may fall back
    /// to system trust; `systemTrust` replaces the system roots in tests.
    static func resolveSession(
        tlsMode rawMode: String?,
        fingerprint: String?,
        host: String?,
        systemTrust: @escaping PinnedSession.SystemTrustEvaluator = PinnedSession.systemRoots,
        spkiFingerprint: String? = nil,
        directRoute: GatewayDirectRoute? = nil
    )
        -> URLSession {
        let mode = PairingTlsMode(rawValue: rawMode ?? "") ??
            (fingerprint == nil ? .legacy : .pinnedLeaf)
        switch mode {
        case .system, .legacy:
            return Self.systemTrust
        case .pinnedKeyStrict:
            guard let host, !host.isEmpty, let spkiFingerprint,
                  spkiFingerprint.range(of: fingerprintPattern, options: .regularExpression) != nil else {
                return RejectingTrustSession.make()
            }
            return PinnedSession(spkiFingerprint: spkiFingerprint, host: host, directRoute: directRoute).session
        case .pinnedLeaf, .pinnedLeafStrict:
            guard let fp = fingerprint,
                  !fp.isEmpty,
                  fp.range(of: fingerprintPattern, options: .regularExpression) != nil
            else {
                return RejectingTrustSession.make()
            }
            return PinnedSession(
                fingerprintHex: fp,
                host: mode == .pinnedLeafStrict ? nil : host,
                onSystemTrustVerified: { host, fingerprintHex in
                    notifySystemTrustVerified(host: host, fingerprintHex: fingerprintHex)
                },
                systemTrust: systemTrust,
                requireCertificateValidity: mode == .pinnedLeafStrict,
                directRoute: mode == .pinnedLeafStrict ? directRoute : nil
            ).session
        }
    }

    /// What reading the persisted trust contract produced.
    private enum Resolution {
        /// The stored contract was read. Authoritative, and it stands until
        /// the pairing changes and `reset()` clears it.
        case contract(URLSession, PairingCredentialBundle?)
        /// The store could not be read, so no contract is known yet.
        case unreadable
    }

    private static func resolve(from store: PairingStore) -> Resolution {
        do {
            if let raw = try store.get(PairingCredentialBundle.key) {
                guard let credential = try? PairingCredentialBundle.decode(raw) else {
                    // The bundle was read and is unusable. Only a re-pair
                    // changes that, and a re-pair calls `reset()`, so rejecting
                    // trust is this pairing's contract rather than a transient
                    // verdict.
                    return .contract(RejectingTrustSession.make(), nil)
                }
                let mode = PairingTlsMode(rawValue: credential.tlsMode)
                let url = URL(string: credential.url)
                if mode?.isStrict == true, url?.scheme?.lowercased() != "https" || url?.host == nil {
                    return .contract(RejectingTrustSession.make(), nil)
                }
                let route: GatewayDirectRoute? = if mode == .pinnedKeyStrict, let url {
                    try? GatewayDirectRoute.maintained(origin: url, candidates: credential.directCandidates ?? [])
                } else if mode?.isStrict == true, let url, let candidates = credential.directCandidates {
                    try? GatewayDirectRoute(origin: url, candidates: candidates)
                } else { nil }
                return .contract(resolveSession(
                    tlsMode: credential.tlsMode,
                    fingerprint: credential.fingerprint,
                    host: URL(string: credential.url)?.host,
                    spkiFingerprint: credential.spkiFingerprint,
                    directRoute: route
                ), credential)
            }
            let session = try resolveSession(
                tlsMode: store.get(tlsModeKeychainKey),
                fingerprint: store.get(fingerprintKeychainKey),
                host: store.get(urlKeychainKey).flatMap { URL(string: $0)?.host }
            )
            return .contract(session, nil)
        } catch {
            return .unreadable
        }
    }
}

#if DEBUG
extension OmnesisURLSession {
    /// Test-only override: drop in a fixed session so unit tests can assert
    /// which delegate fired without touching Keychain. Pass `nil` to fall back
    /// to the production resolution path.
    static func _setCached(_ session: URLSession?) {
        lock.lock()
        defer { lock.unlock() }
        cached = session
        cachedCredential = nil
    }

    /// Test-only override: read the trust contract from a substitute store, so
    /// a test can drive an unreadable store without a Keychain. Pass `nil` to
    /// restore the production Keychain. Drops the cached session, which belongs
    /// to the store that produced it.
    static func _setStore(_ substitute: PairingStore?) {
        lock.lock()
        defer { lock.unlock() }
        store = substitute ?? Keychain()
        if let pinned = cached?.delegate as? PinnedSession, pinned.hasDirectRoute { pinned.retireRouting() }
        cached = nil
        cachedCredential = nil
    }
}
#endif

final class RejectingTrustSession: NSObject, URLSessionDelegate, @unchecked Sendable {
    static func make() -> URLSession {
        URLSession(configuration: .ephemeral, delegate: RejectingTrustSession(), delegateQueue: nil)
    }

    func urlSession(
        _ session: URLSession,
        didReceive challenge: URLAuthenticationChallenge,
        completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
    ) {
        completionHandler(.cancelAuthenticationChallenge, nil)
    }
}
