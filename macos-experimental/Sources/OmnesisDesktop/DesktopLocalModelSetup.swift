// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
import Omnesis

/// A private model the library is setting up on its own for one kind of work, as served under
/// `localSetup` by `GET /admin/models`. The library chooses and sizes the model; the app only
/// shows what it is doing, or why this computer has none.
struct DesktopLocalModelSetup: Decodable, Equatable {
    enum State: String, Decodable {
        case downloading, failed, unavailable
    }

    let state: State
    var modelId: String?
    var name: String?
    var sizeBytes: Int?
    var reason: String?

    /// Whether a model is on its way, so the card reads as working rather than off.
    var settingUp: Bool {
        state != .unavailable
    }

    /// One line for the capability card and page, using the live download when there is one.
    func line(downloads: [ActiveDownload]) -> String {
        switch state {
        case .downloading:
            let progress = downloads.first { $0.modelId == modelId }?.progress
            let total = progress.map(\.totalBytes).flatMap { $0 > 0 ? $0 : nil } ?? sizeBytes ?? 0
            return "Setting up · \(Self.bytes(progress?.downloadedBytes ?? 0)) of \(Self.bytes(total))"
        case .failed:
            return "Setting up \(name ?? "a private model") · tries again shortly"
        case .unavailable:
            return reason ?? "No private model can do this on this computer."
        }
    }

    static func bytes(_ count: Int) -> String {
        ByteCountFormatter.string(fromByteCount: Int64(count), countStyle: .file)
    }
}

/// The models overview together with the setup the library runs on its own, read in one request.
struct DesktopModelsRead: Decodable {
    let overview: ModelsOverview
    let localSetup: [String: DesktopLocalModelSetup]
    /// The services offered for a role that has its own, by role; other roles use the general list.
    let roleProviders: [String: [ProviderPreset]]

    private struct RoleProviders: Decodable {
        let role: String
        let providers: [ProviderPreset]?
    }

    private enum CodingKeys: String, CodingKey {
        case localSetup, capabilities
    }

    init(from decoder: Decoder) throws {
        overview = try ModelsOverview(from: decoder)
        let container = try decoder.container(keyedBy: CodingKeys.self)
        // A newer library may report a state this app does not know; the overview still loads.
        localSetup = (try? container.decodeIfPresent([String: DesktopLocalModelSetup].self, forKey: .localSetup)) ?? [:]
        let roles = (try? container.decodeIfPresent([RoleProviders].self, forKey: .capabilities)) ?? []
        roleProviders = Dictionary(
            roles.compactMap { row in row.providers.map { (row.role, $0) } },
            uniquingKeysWith: { first, _ in first }
        )
    }
}
