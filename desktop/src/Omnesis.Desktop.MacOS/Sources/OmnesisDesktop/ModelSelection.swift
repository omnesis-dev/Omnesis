// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
import Omnesis

/// One model a capability can use, with what the person sees and how it is applied.
struct DesktopModelChoice: Identifiable, Equatable {
    enum Apply: Equatable { case assign(String), activate(String, String) }
    let id: String
    let title: String
    let onHost: Bool
    let apply: Apply
    /// The service's name ("OpenAI", "ChatGPT") and the model's display name.
    var provider = ""
    var model = ""
    /// The provider's brand id, for its mark.
    var brandId = ""
    /// Whether the service recommends this model for the work.
    var recommended = false
    /// Whether the service's probe says the model can do this work. A model it does not is offered
    /// only behind "Show other models", as the portal does, and is used anyway on request.
    var typical = true
    /// How large a private model that is not on the library's computer yet is, in bytes. It is downloaded before use.
    var download: Int?
    /// Whether the service answers without being able to read what it receives.
    var confidential = false

    /// Only the first slash separates a backend from its (possibly namespaced) model.
    var backend: String { String(id.prefix { $0 != "/" }) }
}

/// The models one service offers for a kind of work, under that service's name: those it suggests
/// for the work, and the others it serves, which stay hidden until asked for.
struct DesktopModelChoiceGroup: Identifiable, Equatable {
    let provider: String
    let brandId: String
    let choices: [DesktopModelChoice]
    var others: [DesktopModelChoice] = []
    let id: String
    /// Whether the service is answering. One that is not lists no models.
    var available = true
    /// Whether the service answers without being able to read what it receives.
    var confidential = false
    /// For a server that doesn’t say which models it has: a choice without a name, which the person types.
    var unnamed: DesktopModelChoice?

    /// The model the person typed, of a server that lists none.
    func named(_ name: String) -> DesktopModelChoice? {
        let name = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !name.isEmpty, let unnamed else { return nil }
        return DesktopModelChoice(
            id: id + "/" + name, title: "\(provider) · \(name)", onHost: unnamed.onHost, apply: .assign(id + "/" + name),
            provider: provider, model: name, brandId: brandId, confidential: confidential
        )
    }

    func matching(_ query: String) -> Self {
        let term = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !term.isEmpty else { return self }
        func matches(_ choice: DesktopModelChoice) -> Bool {
            choice.model.localizedCaseInsensitiveContains(term) ||
                String(choice.id.dropFirst(id.count + 1)).localizedCaseInsensitiveContains(term)
        }
        return Self(
            provider: provider, brandId: brandId, choices: choices.filter(matches), others: others.filter(matches), id: id,
            available: available, confidential: confidential, unnamed: unnamed
        )
    }

    var onHost: Bool { available && (choices + others + [unnamed].compactMap(\.self)).allSatisfy(\.onHost) }
    /// The model the service recommends, else its first, of those that can be used now.
    var recommended: DesktopModelChoice? {
        let ready = choices.filter { $0.download == nil }
        return ready.first(where: \.recommended) ?? ready.first
    }
}

enum DesktopModelSelection {
    static func isOnHost(_ url: String?) -> Bool {
        let host = url.flatMap(URL.init(string:))?.host?.lowercased()
        return ["localhost", "127.0.0.1", "::1", "[::1]"].contains(host ?? "")
    }

    private static func supportsHTTP(_ backend: BackendStatus, for role: String) -> Bool {
        backend.type == "http" && backend.status == "ok" && !(role == "watch-judge" && backend.protocol == "responses")
    }

    /// The models that ship with the library computer's macOS for `role`, runnable or not.
    static func nativeRuntimes(for role: String, overview: ModelsOverview) -> [NativeRuntimeStatus] {
        (overview.inference.nativeRuntimes ?? []).filter { $0.role == role }
    }

    /// Roles a ChatGPT plan's models can serve.
    static let chatGPTRoles: Set<String> = [
        "agent", "privacy-reviewer", "background-agent", "watch-compiler", "watch-judge", "entailment-verifier", "ocr",
    ]

    /// Two saved connections to the same provider remain separate, including in the consent dialog.
    static func groups(_ choices: [DesktopModelChoice]) -> [DesktopModelChoiceGroup] {
        let members = Dictionary(grouping: choices, by: \.backend)
        let counts = Dictionary(grouping: members.values.compactMap { $0.first }, by: \.provider)
        var seen = Set<String>()
        return choices.compactMap { first in
            let key = first.backend
            guard seen.insert(key).inserted, var rows = members[key] else { return nil }
            let duplicate = (counts[first.provider]?.count ?? 0) > 1
            let name = duplicate ? "\(first.provider) · \(key)" : first.provider
            if duplicate {
                for index in rows.indices { rows[index].provider = name }
            }
            return DesktopModelChoiceGroup(
                provider: name, brandId: first.brandId,
                choices: rows.filter(\.typical), others: rows.filter { !$0.typical }, id: key, confidential: first.confidential
            )
        }
    }

    static func selectedGroup(
        _ groups: [DesktopModelChoiceGroup], selected: String?, assignment: ResolvedAssignment?
    ) -> DesktopModelChoiceGroup? {
        if let selected, let group = groups.first(where: { $0.id == selected }) { return group }
        if let assignment, let group = groups.first(where: {
            $0.id == (assignment.nativeRuntime ?? assignment.backendKey ?? assignment.kind)
        }) {
            return group
        }
        return groups.first { !$0.choices.isEmpty } ?? groups.first
    }

    /// History supplies ordering only. The current role's live choices determine availability,
    /// backend identity and whether choosing the shortcut requires off-host consent.
    static func recent(_ entries: [RecentModelEntry], groups: [DesktopModelChoiceGroup]) -> [DesktopModelChoice] {
        guard !entries.isEmpty else { return [] }
        let choices = groups.flatMap { $0.choices + $0.others }
        var seen = Set<String>()
        return entries.compactMap { entry in
            guard let choice = choices.first(where: { $0.id == entry.assignment }), choice.download == nil else { return nil }
            switch choice.apply {
            case .assign(let value):
                guard entry.apply.type == "assign", entry.apply.value == value else { return nil }
            case .activate(let id, let role):
                guard entry.apply.type == "activate", entry.apply.catalogId == id, entry.apply.catalogRole == role else { return nil }
            }
            return seen.insert(choice.id).inserted ? choice : nil
        }
    }

    /// Every model a connected OpenAI-compatible service offers for `role`: the ones its probe
    /// suggests, then the rest by id, marked not typical. A speech-to-speech page offers only the
    /// suggested ones, since no other model can hold a call.
    ///
    /// `providers` are the services offered for this role alone. When it has them, a general service
    /// is listed only once it serves a model for the work.
    static func allChoices(
        for role: String, overview: ModelsOverview, providers: [ProviderPreset]? = nil
    )
        -> [DesktopModelChoice] {
        let suggested = choices(for: role, overview: overview, providers: providers)
        guard role != "speech-to-speech" else { return suggested }
        var others: [DesktopModelChoice] = []
        for (key, backend) in overview.inference.backends.sorted(by: { $0.key < $1.key })
            where supportsHTTP(backend, for: role) {
            let general = overview.presets.first(where: { $0.id == backend.preset })
            if providers != nil, general != nil, !suggested.contains(where: { $0.backend == key }) { continue }
            let preset = general ?? providers?.first(where: { $0.id == backend.preset })
            let name = preset?.name ?? key
            // As on the portal, the candidates are the models the probe classified.
            let models = (backend.modelRoles ?? [:]).filter { !$0.value.contains(role) }.map(\.key)
            for model in models.sorted(by: { $0.lowercased() < $1.lowercased() }) {
                others.append(.init(
                    id: key + "/" + model,
                    title: "\(name) · \(model)",
                    onHost: isOnHost(backend.url),
                    apply: .assign(key + "/" + model),
                    provider: DesktopAIProviderCatalog.plainProviderName(name),
                    model: model,
                    brandId: preset?.brandId ?? key,
                    typical: false,
                    confidential: backend.isConfidential || preset?.isConfidential == true
                ))
            }
        }
        let known = Set(suggested.map(\.id))
        return suggested + others.filter { !known.contains($0.id) }
    }

    static func choices(
        for role: String, overview: ModelsOverview, providers: [ProviderPreset]? = nil
    )
        -> [DesktopModelChoice] {
        var choices = nativeRuntimes(for: role, overview: overview).filter(\.available).map { runtime in
            DesktopModelChoice(
                id: runtime.id,
                title: "\(runtime.name) · Built into macOS",
                onHost: true,
                apply: .assign(runtime.id),
                provider: "Built into macOS",
                model: runtime.name,
                brandId: "local",
                recommended: true
            )
        }
        if let catalogRole = CapabilityMeta.catalogRole(for: role) {
            let installed = Set(overview.installed.map(\.id))
            for entry in overview.catalog where entry.roles.contains(catalogRole) {
                if entry.kind == "gguf", installed.contains(entry.id), CapabilityMeta.offersLocalModels(for: role) {
                    choices.append(privateChoice(entry, catalogRole: catalogRole))
                } else if entry.kind == "anthropic-api", overview.inference.backends["anthropic"]?.hasApiKey == true,
                          overview.inference.backends["anthropic"]?.status == "ok" {
                    choices.append(.init(
                        id: entry.id.hasPrefix("anthropic/") ? entry.id : "anthropic/" + entry.id,
                        title: "\(entry.name) · Anthropic API",
                        onHost: false,
                        // Written with its settings in one change, so the library checks the model before any applies.
                        apply: role == DesktopImageDescriptions.role ? .assign(entry.id) : .activate(entry.id, catalogRole),
                        provider: "Claude",
                        model: DesktopAIProviderCatalog.plainModelName(entry.name),
                        brandId: "anthropic",
                        recommended: entry.recommended == true
                    ))
                }
            }
        }
        for (key, backend) in overview.inference.backends.sorted(by: { $0.key < $1.key })
            where supportsHTTP(backend, for: role) {
            let local = isOnHost(backend.url)
            let preset = (overview.presets + (providers ?? [])).first(where: { $0.id == backend.preset })
            let name = preset?.name ?? key
            let served = (backend.models ?? []).filter { backend.modelRoles?[$0]?.contains(role) == true }
            let suggested = preset?.knownModels?.first(where: served.contains)
            for model in served {
                choices.append(.init(
                    id: key + "/" + model,
                    title: "\(name) · \(model)",
                    onHost: local,
                    apply: .assign(key + "/" + model),
                    provider: DesktopAIProviderCatalog.plainProviderName(name),
                    model: model,
                    brandId: preset?.brandId ?? key,
                    recommended: model == suggested,
                    confidential: backend.isConfidential || preset?.isConfidential == true
                ))
            }
        }
        if let codex = overview.inference.codex, codex.status == "ok", codex.configured, codex.loggedIn, codex.runtime?.supported == true {
            let suggested = recommendedChatGPTModel(codex)
            for model in codex.models where codex.modelRoles?[model]?.contains(role) == true {
                let label = codex.modelDetails?.first(where: { $0.id == model })?.name ?? model
                choices.append(.init(
                    id: "codex/" + model,
                    title: "ChatGPT · \(label)",
                    onHost: false,
                    apply: .assign("codex/" + model),
                    provider: "ChatGPT",
                    model: label,
                    brandId: "openai",
                    recommended: model == suggested
                ))
            }
        }
        choices += claudeCodeChoices(for: role, overview: overview)
        var seen = Set<String>()
        return choices.filter { seen.insert($0.id).inserted }
    }

    /// A recommendation can only select a model the signed-in runtime offers for answers.
    static func recommendedChatGPTModel(_ codex: CodexBackendStatus) -> String? {
        guard codex.configured, codex.loggedIn, codex.status == "ok", codex.runtime?.supported == true else { return nil }
        let candidates = codex.models.filter {
            !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && codex.modelRoles?[$0]?.contains("agent") == true
        }
        return codex.modelDetails?.first(where: { $0.recommended == true && candidates.contains($0.id) })?.id ?? candidates.first
    }
}

extension CapabilityMeta {
    /// Why the model chosen for this work can't be used at all, such as a service that was removed.
    func brokenModelReason(in overview: ModelsOverview) -> String? {
        guard let resolved = overview.inference.assignments[role], resolved.kind == "unresolved" else { return nil }
        return resolved.plainReason
    }
}

/// Whether Omnesis can answer questions, and with what.
struct DesktopAIReadiness: Equatable {
    enum State: Equatable {
        /// A model is chosen for answers and is available.
        case ready
        /// A model is chosen but cannot be used right now.
        case unavailable
        /// Signed in to ChatGPT, but nothing is chosen for answers yet.
        case chooseChatGPTModel
        /// Nothing is chosen for answers.
        case notSet
    }

    let state: State
    var provider = ""
    var model = ""
    var brandId = ""

    static func resolve(_ overview: ModelsOverview) -> Self {
        if let display = overview.assignmentDisplays["agent"], display.configured {
            return .init(
                state: display.available ? .ready : .unavailable,
                provider: DesktopAIProviderCatalog.plainProviderName(display.providerLabel),
                model: DesktopAIProviderCatalog.plainModelName(display.modelName),
                brandId: display.providerId
            )
        }
        if let codex = overview.inference.codex,
           DesktopModelSelection.recommendedChatGPTModel(codex) != nil {
            return .init(state: .chooseChatGPTModel, provider: "ChatGPT", brandId: "openai")
        }
        return .init(state: .notSet)
    }
}

/// Plain names and symbols for what each AI model does. The gateway's capability ids are generic,
/// not source-specific; titles the gateway sends are used for roles this table does not name.
enum DesktopAIRolePresentation {
    struct Presentation: Equatable {
        let title: String
        let detail: String
        let symbol: String
    }

    static func presentation(for capability: CapabilityMeta) -> Presentation {
        switch capability.role {
        case "agent": .init(
                title: "Answers questions",
                detail: "Writes answers from your library when you ask.",
                symbol: "bubble.left.and.text.bubble.right"
            )
        case "embedder": .init(
                title: "Understands meaning",
                detail: "Finds things by what they mean, not only exact words.",
                symbol: "text.magnifyingglass"
            )
        case DesktopImageSearch.role: .init(
                title: "Image search",
                detail: "Finds photos and picture attachments by what they show.",
                symbol: "photo.on.rectangle.angled"
            )
        case DesktopImageDescriptions.role: .init(
                title: PictureCopy.descriptionsTitle,
                detail: "Writes what each picture shows, so search and answers can use it.",
                symbol: "captions.bubble"
            )
        case "ocr": .init(title: "Reads images", detail: "Reads the text in photos and scanned documents.", symbol: "doc.text.viewfinder")
        case "transcriber": .init(title: "Transcribes voice", detail: "Turns voice notes and recordings into text.", symbol: "waveform")
        case "privacy-reviewer": .init(
                title: "Reviews privacy",
                detail: "Checks answers before other apps receive them.",
                symbol: "checkmark.shield"
            )
        default: .init(title: capability.title, detail: capability.description, symbol: "sparkles")
        }
    }

    /// Capabilities a person can set from the Mac, answers first, in the gateway's order otherwise.
    static func visible(_ overview: ModelsOverview) -> [CapabilityMeta] {
        let shown = overview.capabilities.filter(\.configurableOnDevice)
        return shown.filter { $0.role == "agent" } + shown.filter { $0.role != "agent" }
    }
}

/// An AI service a person can connect.
struct DesktopAIProvider: Identifiable, Equatable, Hashable {
    enum Kind: Hashable {
        /// Sign in with a ChatGPT plan.
        case chatGPT
        /// Claude Code on the library's computer, under the sign-in its owner made there.
        case claudeCode
        /// A provider whose key Omnesis keeps in its credential store, with catalog models.
        case credential(fileKey: String)
        /// An OpenAI-compatible provider preset, connected as a backend with a key.
        case preset(id: String)
        /// A connected service outside the general list, by the name of its connection.
        case backend(key: String)
        /// Models that run on the computer that keeps the library.
        case local
        /// A service offered for one kind of work, or a server at an address the person types.
        case server(preset: ProviderPreset?)
        /// The searchable list of every other provider.
        case more
    }

    let kind: Kind
    let name: String
    let detail: String
    let brandId: String
    let symbol: String
    var connected = false
    /// Whether it is connected and not answering.
    var silent = false
    /// Whether it answers without being able to read what it receives.
    var confidential = false

    /// Whether connecting it adds a server under a name of its own.
    var isServer: Bool {
        if case .server = kind { true } else { false }
    }

    var id: String {
        switch kind {
        case .chatGPT: "chatgpt"
        case .claudeCode: "claude-code"
        case .credential(let key): "credential-" + key
        case .preset(let id): "preset-" + id
        case .backend(let key): "backend-" + key
        case .local: "local"
        case .server(let preset): preset.map { "server-" + $0.id } ?? "server"
        case .more: "more"
        }
    }
}

enum DesktopAIProviderCatalog {
    /// The services shown as their own tiles rather than under "More AI services". Presets carry no
    /// "featured" flag, so the choice lives here: the API-key presets by id with their tile name and
    /// symbol, and the provider type of the Claude key Omnesis keeps itself.
    static let featuredPresets: [(id: String, name: String, symbol: String)] = [
        ("openai", "OpenAI", "key.fill"),
        ("google", "Gemini", "sparkles"),
    ]
    static let claudeProviderType = "anthropic"

    /// The few services most people already have, then "More AI services".
    static func featured(
        _ overview: ModelsOverview,
        credentials: [ModelCredentialEntry],
        libraryOnThisMac: Bool,
        roleProviders: [ProviderPreset] = []
    )
        -> [DesktopAIProvider] {
        var tiles: [DesktopAIProvider] = []
        // One whose program on the library's computer is too old is listed, and its page says what to update.
        if let codex = overview.inference.codex, let supported = codex.runtime?.supported {
            tiles.append(.init(
                kind: .chatGPT, name: "ChatGPT", detail: "Sign in with your plan", brandId: "openai",
                symbol: "bubble.left.fill", connected: supported && codex.loggedIn,
                silent: supported && codex.loggedIn && codex.status == "unreachable"
            ))
        }
        // The app's own library never runs Claude Code; one kept on another computer can.
        if let claudeCode = overview.inference.claudeCode, !libraryOnThisMac {
            tiles.append(.init(
                kind: .claudeCode, name: "Claude Code", detail: "Use your Claude plan", brandId: "claude-code",
                symbol: "asterisk", connected: claudeCode.loggedIn == true
            ))
        }
        if let claude = claudeCredential(credentials), !claudeModels(overview).isEmpty {
            tiles.append(.init(
                kind: .credential(fileKey: claude.fileKey), name: "Claude", detail: "Anthropic API key", brandId: "anthropic",
                symbol: "asterisk", connected: claude.configured, silent: claude.configured && isSilent(claude.providerType, overview)
            ))
        }
        for (presetId, name, symbol) in featuredPresets {
            guard let preset = overview.presets.first(where: { $0.id == presetId && $0.defaultUrl != nil }) else { continue }
            let backend = backendKey(for: preset, in: overview)
            tiles.append(.init(
                kind: .preset(id: preset.id), name: name, detail: "\(plainProviderName(preset.name)) API key", brandId: preset.brandId,
                symbol: symbol, connected: backend != nil, silent: isSilent(backend, overview), confidential: preset.isConfidential
            ))
        }
        let others = more(overview, credentials: credentials, libraryOnThisMac: libraryOnThisMac, roleProviders: roleProviders)
        if !others.isEmpty {
            let names = others.prefix(3).map(\.name).joined(separator: ", ")
            tiles.append(.init(kind: .more, name: "More AI services", detail: names, brandId: "", symbol: "square.grid.2x2"))
        }
        return tiles
    }

    private static func localInference(_ overview: ModelsOverview, libraryOnThisMac: Bool) -> DesktopAIProvider? {
        let models = overview.catalog.filter { $0.kind == "gguf" && $0.roles.contains("agent") }
        guard !models.isEmpty else { return nil }
        let installed = Set(overview.installed.map(\.id))
        return DesktopAIProvider(
            kind: .local, name: "Local inference",
            detail: libraryOnThisMac ? "Run a model on this Mac" : "Run a model on your library computer",
            brandId: "local", symbol: "desktopcomputer",
            connected: models.contains { installed.contains($0.id) }
        )
    }

    /// Every other service Omnesis can connect, by name: OpenAI-compatible services, then services
    /// whose key Omnesis keeps itself, then the connected services outside the general list, then local inference.
    static func more(
        _ overview: ModelsOverview,
        credentials: [ModelCredentialEntry],
        libraryOnThisMac: Bool,
        roleProviders: [ProviderPreset] = []
    )
        -> [DesktopAIProvider] {
        let keyed = credentials
            .filter { !$0.spec.fields.isEmpty && $0.providerType != claudeProviderType }
            .map { entry in
                DesktopAIProvider(
                    kind: .credential(fileKey: entry.fileKey), name: plainProviderName(entry.providerName), detail: "API key",
                    brandId: entry.providerType, symbol: "key.fill", connected: entry.configured,
                    silent: entry.configured && isSilent(entry.providerType, overview)
                )
            }
        var services = presetServices(overview) + keyed + connectedElsewhere(overview, roleProviders: roleProviders)
        if let local = localInference(overview, libraryOnThisMac: libraryOnThisMac) { services.append(local) }
        return services
    }

    private static func presetServices(_ overview: ModelsOverview) -> [DesktopAIProvider] {
        overview.presets
            .filter { preset in
                preset.defaultUrl != nil && preset.builtIn == nil && !featuredPresets.contains { $0.id == preset.id }
            }
            .sorted { $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending }
            .map { preset in
                let backend = backendKey(for: preset, in: overview)
                return DesktopAIProvider(
                    kind: .preset(id: preset.id),
                    name: plainProviderName(preset.name),
                    detail: preset.isLocal ? "Runs on your own computer" : "API key",
                    brandId: preset.brandId,
                    symbol: preset.isLocal ? "desktopcomputer" : "key.fill",
                    connected: backend != nil,
                    silent: isSilent(backend, overview),
                    confidential: preset.isConfidential
                )
            }
    }

    /// Services not connected yet whose models can do `role`'s work, in the order Settings → AI shows
    /// them. A service listed here offers at least one model for the work once it is connected.
    static func connectable(
        for role: String,
        overview: ModelsOverview,
        credentials: [ModelCredentialEntry],
        libraryOnThisMac: Bool
    ) -> [DesktopAIProvider] {
        let catalogRole = CapabilityMeta.catalogRole(for: role)
        // Private models are listed with the others, to be downloaded there.
        let all = featured(overview, credentials: credentials, libraryOnThisMac: libraryOnThisMac).filter { $0.kind != .more }
            + presetServices(overview)
        return all.filter { provider in
            guard !provider.connected else { return false }
            switch provider.kind {
            case .chatGPT:
                return DesktopModelSelection.chatGPTRoles.contains(role)
            case .claudeCode:
                return role == "agent"
            case .credential:
                guard let catalogRole else { return false }
                return overview.catalog.contains { $0.kind == "anthropic-api" && $0.roles.contains(catalogRole) }
            case .preset(let id):
                guard let catalogRole else { return false }
                return overview.presets.first { $0.id == id }?.capabilities.contains(catalogRole) == true
            case .backend, .local, .server, .more:
                return false
            }
        }
    }

    /// The services offered for a role that has its own, less those already connected, then any other server.
    static func servers(_ providers: [ProviderPreset], overview: ModelsOverview) -> [DesktopAIProvider] {
        providers.filter { backendKey(for: $0, in: overview) == nil }.map { preset in
            DesktopAIProvider(
                kind: .server(preset: preset),
                name: preset.isLocal ? "Your own server (\(preset.name))" : preset.name,
                detail: preset.isLocal ? "Runs on a computer you choose" : "API key",
                brandId: preset.brandId, symbol: preset.isLocal ? "server.rack" : "key.fill", confidential: preset.isConfidential
            )
        } + [DesktopAIProvider(
            kind: .server(preset: nil), name: "Other server", detail: "Any server with an OpenAI-compatible address",
            brandId: "", symbol: "server.rack"
        )]
    }

    /// The heading a connected service's models appear under on a capability page.
    static func groupName(for provider: DesktopAIProvider, overview: ModelsOverview) -> String {
        switch provider.kind {
        case .chatGPT: "ChatGPT"
        case .claudeCode: "Claude Code"
        case .credential: "Claude"
        case .preset(let id): plainProviderName(overview.presets.first { $0.id == id }?.name ?? id)
        case .local: "Private model"
        case .backend, .server, .more: provider.name
        }
    }

    static func claudeCredential(_ credentials: [ModelCredentialEntry]) -> ModelCredentialEntry? {
        credentials.first { $0.providerType == claudeProviderType && !$0.spec.fields.isEmpty }
    }

    /// Claude models that answer questions, the catalog's recommendation first.
    static func claudeModels(_ overview: ModelsOverview) -> [CatalogEntry] {
        let models = overview.catalog.filter { $0.kind == "anthropic-api" && $0.roles.contains("agent") }
        return models.filter { $0.recommended == true } + models.filter { $0.recommended != true }
    }

    /// The backend made from `preset`, if one is configured.
    static func backendKey(for preset: ProviderPreset, in overview: ModelsOverview) -> String? {
        if overview.inference.backends[preset.id]?.type == "http" { return preset.id }
        return overview.inference.backends.first { $0.value.type == "http" && $0.value.preset == preset.id }?.key
    }

    /// "Google AI (Gemini)" reads as "Google AI"; a name without a parenthesis is unchanged. The service a
    /// ChatGPT plan answers through is "ChatGPT" to the person, who signed in with ChatGPT and never chose the
    /// program the library runs for it.
    /// A label that only says how the library reaches a model reads as whose model it is.
    static func plainProviderName(_ name: String) -> String {
        let base = withoutQualifier(name)
        return switch base.lowercased() {
        case "local": privateModel
        case "http": ownServer
        case let label where label.hasPrefix("codex"): "ChatGPT"
        default: base
        }
    }

    static let privateModel = "Private model"
    static let ownServer = "Your own server"

    /// "Claude Sonnet 4.6 (Anthropic API)" reads as "Claude Sonnet 4.6".
    static func plainModelName(_ name: String) -> String {
        withoutQualifier(name)
    }

    private static func withoutQualifier(_ name: String) -> String {
        guard let open = name.firstIndex(of: "(") else { return name }
        let base = name[..<open].trimmingCharacters(in: .whitespaces)
        return base.isEmpty ? name : base
    }

    /// Chat models a connected backend offers, the preset's suggestions first.
    static func answerModels(backend: BackendStatus?, preset: ProviderPreset?) -> [String] {
        let known = preset?.knownModels ?? []
        guard let backend else { return known }
        let served = (backend.models ?? []).filter { backend.modelRoles?[$0]?.contains("agent") ?? true }
        guard !served.isEmpty else { return known }
        return known.filter(served.contains) + served.filter { !known.contains($0) }.sorted()
    }
}
