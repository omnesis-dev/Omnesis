// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

extension Pairing {
    var shareCredential: ExtensionGatewayCredential? {
        // Empty scopes on older pairings mean unknown. The gateway makes
        // the authoritative access decision on every request.
        guard scopes.isEmpty || scopes.contains("admin") else { return nil }
        let credential = ExtensionGatewayCredential(
            url: url,
            token: token,
            deviceId: deviceId,
            generation: pairingGeneration,
            tlsMode: tlsMode.rawValue,
            fingerprint: fingerprint,
            spkiFingerprint: spkiFingerprint,
            directCandidates: directCandidates
        )
        return credential.isSecure ? credential : nil
    }
}

#if os(iOS)

/// The app reconciles staged shares on pairing changes, launch and foreground,
/// just like the pending text-note queue. Cancellation preserves the body.
@MainActor
enum ShareAppBridge {
    private static var retry: Task<Void, Never>?

    static func configure(pairing: Pairing?) {
        guard let access = ShareAccess.current else { return }
        retry?.cancel()
        let credential = pairing?.shareCredential
        do {
            try access.publish(credential)
        } catch {
            try? access.publish(nil)
            return
        }
        guard let owner = credential?.shareOwner, credential?.isSecure == true else { return }
        retry = Task.detached(priority: .utility) {
            await drain(access: access, owner: owner)
        }
    }

    /// The share sheet has no status of its own to read.
    static func record(imageUnderstanding: Bool) {
        try? ShareAccess.current?.record(imageUnderstanding: imageUnderstanding)
    }

    nonisolated static func backgroundRetry() async {
        guard let access = ShareAccess.current, let owner = try? access.read().shareOwner else { return }
        await drain(access: access, owner: owner, background: true)
    }

    private nonisolated static func drain(access: ShareAccess, owner: NotePairingOwner, background: Bool = false) async {
        guard let outbox = try? ShareAccess.outbox(), let entries = try? outbox.list(for: owner) else { return }
        for entry in entries.reversed() where entry.pending {
            guard !Task.isCancelled else { return }
            if let code = entry.refusal, (400 ..< 500).contains(code), ![401, 408, 429].contains(code) { continue }
            do {
                try await ShareTransport(access: access).deliver(entry, in: outbox, timeout: background ? 8 : 30)
            } catch ShareError.rejected {
                if background { return }
                continue
            } catch {
                return
            }
            if background { return }
        }
    }
}
#endif
