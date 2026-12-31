// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

// AI services outside the computer that holds the library: whether any is
// chosen, and the one setting that lets them receive anything.

extension ModelsOverview {
    /// The services outside the gateway's computer that work is given to, each named once, including for work this app has
    /// no page for and a service that is unavailable now. A server the owner added without a known provider is named by its host.
    var outsideServices: [String] {
        let listed = capabilities.map(\.role)
        let roles = listed + inference.assignments.keys.filter { !listed.contains($0) }.sorted()
        var names: [String] = []
        for name in roles.compactMap(outsideService) where !names.contains(name) {
            names.append(name)
        }
        return names
    }

    private func outsideService(_ role: String) -> String? {
        guard let assignment = inference.assignments[role], let display = assignmentDisplays[role], display.configured,
              !["local", "disabled", "unresolved", "replay"].contains(assignment.kind) else { return nil }
        let url = assignment.backendKey.flatMap { inference.backends[$0]?.url }
        guard !(assignment.onHost ?? url.map(DecisionModelSetup.isLoopback) ?? false) else { return nil }
        if assignment.kind == "typesafe", let typesafe = inference.typesafe, typesafe.selfHosted == true {
            return Self.host(typesafe.url) ?? display.providerLabel
        }
        if assignment.kind == "http", display.providerId == "http" {
            return Self.host(url) ?? assignment.backendKey ?? display.providerLabel
        }
        return display.providerLabel
    }

    private static func host(_ url: String?) -> String? {
        url.flatMap { URL(string: $0)?.host }
    }

    /// Who receives information once the owner allows it.
    static func outsideServicesQuestion(_ services: [String]) -> String {
        let names = services.formatted(.list(type: .and))
        return services.count == 1
            ? String(localized: "\(names) will receive what its work needs from your library.")
            : String(localized: "\(names) will receive what their work needs from your library.")
    }
}

extension AdminClient {
    /// `PATCH /admin/config` — let the chosen AI services outside the gateway's
    /// computer receive what their work needs, or stop them all at once.
    public func setOutsideAIServices(allowed: Bool) async throws {
        let body = ["inference": ["allowRemoteInference": allowed]]
        _ = try await dispatch(method: "PATCH", path: "/admin/config", body: encoder.encode(body))
    }
}
