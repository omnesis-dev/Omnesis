// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// Audio uses the paired gateway; only its trusted provider connection changes
/// session context and handles delegations.
@MainActor
protocol LiveVoiceMedia: AnyObject {
    var onEvent: ((Data) -> Void)? { get set }
    var onFailure: ((Error) -> Void)? { get set }
    var onLevels: ((Double, Double) -> Void)? { get set }
    func connect(path: String) async throws
    func startMicrophone() async throws
    func enableMicrophone(_ enabled: Bool)
    func close()
}

/// Authenticated media connections never accept a provider URL or arbitrary gateway path.
enum LiveAudioProtocol {
    static let maximumPlaybackBytes = 2 * 1024 * 1024
    static let maximumRetainedPCMBytes = RealtimePlaybackBuffer(maximumBytes: maximumPlaybackBytes).maximumPCMBytes

    static func mediaRequest(pairing: Pairing, path: String) throws -> URLRequest {
        guard pairing.url.scheme == "https", path.hasPrefix("/agent/realtime/sessions/"),
              path.hasSuffix("/media"),
              let id = path.split(separator: "/").dropFirst(3).first,
              UUID(uuidString: String(id)) != nil,
              path == "/agent/realtime/sessions/\(id)/media",
              var parts = URLComponents(url: pairing.url, resolvingAgainstBaseURL: false) else {
            throw URLError(.badURL)
        }
        parts.scheme = "wss"
        parts.path = path
        parts.query = nil
        parts.fragment = nil
        guard let url = parts.url else { throw URLError(.badURL) }
        var request = URLRequest(url: url)
        request.setValue("Bearer \(pairing.token)", forHTTPHeaderField: "Authorization")
        return request
    }

    static func outputPCM(_ event: [String: Any], retainedBytes: Int) throws -> Data {
        guard let encoded = event["delta"] as? String, let pcm = Data(base64Encoded: encoded),
              !pcm.isEmpty, pcm.count.isMultiple(of: 2),
              retainedBytes >= 0, retainedBytes <= maximumRetainedPCMBytes,
              pcm.count <= maximumRetainedPCMBytes - retainedBytes else {
            throw RealtimeCallFailure(code: "playback_failed", fatal: true, retryable: true)
        }
        return pcm
    }
}
