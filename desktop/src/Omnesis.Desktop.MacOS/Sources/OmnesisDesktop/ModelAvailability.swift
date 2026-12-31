// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
import Omnesis

extension DesktopModelSelection {
    /// Everything the page of `role` lets the person browse: the models that can be used, the private ones that can
    /// be downloaded, the servers that don’t list theirs, and the connected services that are not answering.
    static func offered(
        for role: String, overview: ModelsOverview, providers: [ProviderPreset]? = nil
    )
        -> [DesktopModelChoiceGroup] {
        let answering = groups(
            allChoices(for: role, overview: overview, providers: providers) + downloadable(for: role, overview: overview)
        )
        let others = withoutList(for: role, overview: overview, providers: providers)
            + silent(for: role, overview: overview, providers: providers)
        return answering + others.filter { service in !answering.contains { $0.id == service.id } }
    }

    /// Private models that are not on the library's computer yet.
    static func downloadable(for role: String, overview: ModelsOverview) -> [DesktopModelChoice] {
        guard CapabilityMeta.offersLocalModels(for: role), let catalogRole = CapabilityMeta.catalogRole(for: role) else { return [] }
        let installed = Set(overview.installed.map(\.id))
        return overview.catalog
            .filter { $0.kind == "gguf" && $0.roles.contains(catalogRole) && !installed.contains($0.id) }
            .map { privateChoice($0, catalogRole: catalogRole, download: $0.sizeBytes ?? 0) }
    }

    static func privateChoice(_ entry: CatalogEntry, catalogRole: String, download: Int? = nil) -> DesktopModelChoice {
        DesktopModelChoice(
            id: "local/" + entry.id,
            title: "\(entry.name) · On your library server",
            onHost: true,
            apply: .activate(entry.id, catalogRole),
            provider: DesktopAIProviderCatalog.privateModel,
            model: entry.name,
            brandId: "local",
            recommended: entry.recommended == true,
            download: download
        )
    }

    /// A connected OpenAI-compatible service that may do a kind of work.
    private struct Server {
        let key: String
        let backend: BackendStatus
        let name: String
        let brandId: String
        let confidential: Bool
    }

    private static func servers(for role: String, overview: ModelsOverview, providers: [ProviderPreset]?) -> [Server] {
        overview.inference.backends.sorted { $0.key < $1.key }.compactMap { key, backend in
            guard backend.type == "http", backend.servesOpenAI, !(role == "watch-judge" && backend.protocol == "responses")
            else { return nil }
            let general = overview.presets.first { $0.id == backend.preset }
            // Work with its own services lists a general one only for a model known to do it.
            if providers != nil, general != nil, backend.modelRoles?.values.contains(where: { $0.contains(role) }) != true {
                return nil
            }
            let preset = general ?? providers?.first { $0.id == backend.preset }
            return Server(
                key: key, backend: backend, name: DesktopAIProviderCatalog.plainProviderName(preset?.name ?? key),
                brandId: preset?.brandId ?? key, confidential: backend.isConfidential || preset?.isConfidential == true
            )
        }
    }

    /// Servers that answer without saying which models they have, so the person types the name of one.
    static func withoutList(
        for role: String, overview: ModelsOverview, providers: [ProviderPreset]? = nil
    )
        -> [DesktopModelChoiceGroup] {
        // Only a model made for calls can hold one, and nothing says what such a server's can do.
        guard role != "speech-to-speech" else { return [] }
        return servers(for: role, overview: overview, providers: providers)
            .filter { $0.backend.status == "ok" && $0.backend.models?.isEmpty != false && $0.backend.modelRoles?.isEmpty != false }
            .map { server in
                DesktopModelChoiceGroup(
                    provider: server.name, brandId: server.brandId, choices: [], id: server.key, confidential: server.confidential,
                    unnamed: .init(
                        id: server.key + "/", title: server.name, onHost: isOnHost(server.backend.url), apply: .assign(server.key + "/")
                    )
                )
            }
    }

    /// Connected services that could do `role`'s work and are not answering, under the name their models have.
    static func silent(
        for role: String, overview: ModelsOverview, providers: [ProviderPreset]? = nil
    )
        -> [DesktopModelChoiceGroup] {
        // Only a model made for calls can hold one, and a silent service names none.
        guard role != "speech-to-speech" else { return [] }
        var groups: [DesktopModelChoiceGroup] = []
        func add(_ id: String, _ name: String, _ brand: String, confidential: Bool = false) {
            groups.append(.init(
                provider: name, brandId: brand, choices: [], id: id, available: false, confidential: confidential
            ))
        }
        for server in servers(for: role, overview: overview, providers: providers) where server.backend.status == "unreachable" {
            add(server.key, server.name, server.brandId, confidential: server.confidential)
        }
        if let codex = overview.inference.codex, codex.loggedIn, codex.status == "unreachable", codex.runtime?.supported == true,
           codex.modelRoles?.values.contains(where: { $0.contains(role) }) == true {
            add("codex", "ChatGPT", "openai")
        }
        if let claude = overview.inference.backends["anthropic"], claude.hasApiKey == true, claude.status == "unreachable",
           let catalogRole = CapabilityMeta.catalogRole(for: role),
           overview.catalog.contains(where: { $0.kind == "anthropic-api" && $0.roles.contains(catalogRole) }) {
            add("anthropic", "Claude", "anthropic")
        }
        return groups
    }
}

extension DesktopAIProviderCatalog {
    /// Whether the library reported that the service it connected as `key` does not answer.
    static func isSilent(_ key: String?, _ overview: ModelsOverview) -> Bool {
        key.flatMap { overview.inference.backends[$0] }?.status == "unreachable"
    }

    /// Connected services outside the general list: those made for one kind of work, and servers the person added.
    static func connectedElsewhere(_ overview: ModelsOverview, roleProviders: [ProviderPreset]) -> [DesktopAIProvider] {
        let known = Set(overview.presets.compactMap { backendKey(for: $0, in: overview) })
        return overview.inference.backends
            .filter { $0.value.type == "http" && $0.value.servesOpenAI && !known.contains($0.key) }
            .sorted { $0.key.localizedCaseInsensitiveCompare($1.key) == .orderedAscending }
            .map { key, backend in
                let preset = roleProviders.first { $0.id == backend.preset || $0.id == key }
                return DesktopAIProvider(
                    kind: .backend(key: key),
                    name: preset.map { plainProviderName($0.name) } ?? key,
                    detail: backend.url.flatMap(URL.init(string:))?.host ?? "Your own server",
                    brandId: preset?.brandId ?? key,
                    symbol: preset.map { $0.isLocal ? "server.rack" : "key.fill" } ?? "server.rack",
                    connected: true,
                    silent: isSilent(key, overview),
                    confidential: backend.isConfidential || preset?.isConfidential == true
                )
            }
    }
}
