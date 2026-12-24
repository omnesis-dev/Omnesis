// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if os(iOS)
import Foundation

/// The app reconciles staged shares on pairing changes, launch and foreground,
/// just like the pending text-note queue. Cancellation preserves the body.
@MainActor
enum ShareAppBridge {
    private static var retry: Task<Void, Never>?

    static func configure(pairing: Pairing?) {
        guard let access = ShareAccess.current else { return }
        retry?.cancel()
        let credential = pairing.map {
            ExtensionGatewayCredential(
                url: $0.url,
                token: $0.token,
                deviceId: $0.deviceId,
                generation: $0.pairingGeneration,
                tlsMode: $0.tlsMode.rawValue,
                fingerprint: $0.fingerprint,
                spkiFingerprint: $0.spkiFingerprint,
                directCandidates: $0.directCandidates
            )
        }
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
