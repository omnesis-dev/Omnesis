// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// Step two of changing the Decision model: what the chosen provider needs.
/// A new backend asks for its name, its decision URL (or the values that
/// complete a preset's URL), an API key when the provider takes one — the one
/// key serves its OpenAI-compatible models too when the provider has them —
/// and the model. A backend gaining decisions asks for the model, and for a
/// key only when it has none and the provider needs one. A
/// backend already answering decisions asks for the model and lets its URL
/// and key be changed; TypeSafe asks for the model and its key. A local or
/// hand-added server is asked for its models. A URL off the gateway's host
/// asks for cloud-inference consent before saving, when that is still off.
@available(iOS 17.0, *)
struct DecisionBackendForm: View {
    let choice: DecisionModelSetup.Choice
    let overview: ModelsOverview
    var actions: DecisionModelActions = .unavailable
    var onSave: (DecisionModelSetup.Draft) async throws -> Void = { _ in }
    var onRemove: (String) async throws -> Void = { _ in }

    @State private var name: String
    @State private var url: String
    @State private var paramValues: [String: String] = [:]
    @State private var apiKey = ""
    @State private var model: String
    @State private var probed: [String] = []
    @State private var probeNote: String?
    @State private var probing = false
    @State private var typesafeListed: Bool?
    @State private var saving = false
    @State private var saveError: String?
    @State private var consentPending = false
    @State private var confirmRemove = false
    private var isPreview = false

    /// How long typing settles before a server is asked for its models.
    private static let probeDelay = Duration.milliseconds(600)

    init(
        choice: DecisionModelSetup.Choice,
        overview: ModelsOverview,
        actions: DecisionModelActions = .unavailable,
        onSave: @escaping (DecisionModelSetup.Draft) async throws -> Void = { _ in },
        onRemove: @escaping (String) async throws -> Void = { _ in }
    ) {
        self.choice = choice
        self.overview = overview
        self.actions = actions
        self.onSave = onSave
        self.onRemove = onRemove
        let initial = DecisionModelSetup.formDefaults(choice, in: overview)
        _name = State(initialValue: initial.name)
        _url = State(initialValue: initial.url)
        _model = State(initialValue: initial.model)
    }

    #if DEBUG
    /// Preview/snapshot seam: typed values, probe results and a save error
    /// already on screen, and no gateway calls.
    init(
        choice: DecisionModelSetup.Choice,
        overview: ModelsOverview,
        previewParams: [String: String] = [:],
        previewURL: String? = nil,
        previewApiKey: String = "",
        previewModel: String? = nil,
        previewProbed: [String] = [],
        previewProbeNote: String? = nil,
        previewTypeSafeListed: Bool? = nil,
        previewError: String? = nil
    ) {
        self.init(choice: choice, overview: overview)
        _paramValues = State(initialValue: previewParams)
        if let previewURL { _url = State(initialValue: previewURL) }
        _apiKey = State(initialValue: previewApiKey)
        if let previewModel { _model = State(initialValue: previewModel) }
        _probed = State(initialValue: previewProbed)
        _probeNote = State(initialValue: previewProbeNote)
        _typesafeListed = State(initialValue: previewTypeSafeListed)
        _saveError = State(initialValue: previewError)
        isPreview = true
    }
    #endif

    // MARK: - What the choice is

    private var preset: ProviderPreset? {
        switch choice {
        case .preset(let preset): preset
        case .existing(let backend), .enable(let backend): backend.preset
        case .custom: nil
        }
    }

    /// A backend whose decision API is set up.
    private var existing: DecisionModelSetup.ExistingBackend? {
        if case .existing(let backend) = choice { return backend }
        return nil
    }

    /// A backend gaining its provider's decision API.
    private var enabling: DecisionModelSetup.ExistingBackend? {
        if case .enable(let backend) = choice { return backend }
        return nil
    }

    private var isTypeSafe: Bool {
        if case .preset(let preset) = choice { return preset.isTypeSafe }
        return false
    }

    private var isNewBackend: Bool {
        switch choice {
        case .preset(let preset): !preset.isTypeSafe
        case .custom: true
        case .existing, .enable: false
        }
    }

    /// Whether the decision URL comes from the preset, completed by the
    /// operator's values when it has `{key}` placeholders.
    private var urlFromPreset: Bool {
        (isNewBackend || enabling != nil) && preset?.decision != nil && !urlEditable
    }

    /// The backend's name once it exists; the header names the provider.
    private var title: String {
        existing?.key ?? enabling?.key ?? "Set up"
    }

    /// Whether the URL is typed in full: a backend already set up, a custom
    /// server, or a new local preset whose port the operator may have changed.
    private var urlEditable: Bool {
        if existing != nil { return true }
        guard isNewBackend else { return false }
        return preset == nil || (preset?.isLocal == true && preset?.decision?.urlParams.isEmpty != false)
    }

    private var keyField: DecisionModelSetup.KeyField {
        DecisionModelSetup.keyField(
            choice,
            in: overview,
            typesafeStored: DecisionModelSetup.typesafeKeyStored(listed: typesafeListed, in: overview)
        )
    }

    // MARK: - Validation

    private var nameError: String? {
        guard isNewBackend, !name.isEmpty else { return nil }
        return DecisionModelSetup.validateName(name, in: overview)
    }

    /// The decision endpoint this form saves, or nil while it is incomplete.
    private var resolvedURL: String? {
        if isTypeSafe { return overview.inference.typesafe?.url ?? preset?.decision?.url }
        if urlFromPreset, let decision = preset?.decision {
            guard case .ready(let filled) = DecisionModelSetup.fillURL(decision, values: paramValues) else { return nil }
            return filled
        }
        let typed = url.trimmingCharacters(in: .whitespacesAndNewlines)
        return DecisionModelSetup.validateURL(typed) == nil ? typed : nil
    }

    private var urlError: String? {
        guard urlEditable, !url.isEmpty else { return nil }
        return DecisionModelSetup.validateURL(url)
    }

    private var canSave: Bool {
        if saving || model.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return false }
        if isNewBackend, DecisionModelSetup.validateName(name, in: overview) != nil { return false }
        if resolvedURL == nil { return false }
        if keyField.required, apiKey.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return false }
        return true
    }

    private var needsConsent: Bool {
        if isTypeSafe { return DecisionModelSetup.typesafeNeedsRemoteConsent(in: overview) }
        if let existing { return DecisionModelSetup.needsRemoteConsent(existing, url: url, in: overview) }
        guard let endpoint = resolvedURL else { return false }
        let openAIURL = isNewBackend ? preset?.defaultUrl : nil
        return DecisionModelSetup.needsRemoteConsent(urls: [endpoint] + [openAIURL].compactMap(\.self), in: overview)
    }

    /// What to ask a local or hand-added server for its models before it is
    /// saved; nil for anything else, or while the URL is incomplete. A
    /// backend gaining decisions lends its saved key.
    private var probeRequest: DecisionProbeRequest? {
        guard isNewBackend || enabling != nil, preset == nil || preset?.isLocal == true, let endpoint = resolvedURL else {
            return nil
        }
        let key = apiKey.trimmingCharacters(in: .whitespacesAndNewlines)
        return DecisionProbeRequest(
            url: endpoint,
            auth: preset?.decision?.auth,
            apiKey: key.isEmpty ? nil : key,
            protocol: preset?.decision?.protocol,
            preset: preset?.id,
            backendKey: enabling?.key
        )
    }

    // MARK: - Body

    var body: some View {
        Form {
            header
            if isNewBackend || urlEditable || urlFromPreset || keyField.shown {
                Section {
                    if isNewBackend {
                        GroupedField(
                            label: String(localized: "Name"),
                            text: $name,
                            placeholder: "my-decision-server",
                            problem: nameError,
                            hint: String(localized: "What Omnesis calls this backend.")
                        )
                    }
                    endpointFields
                    keyRows
                }
                .groupedRows()
            }
            DecisionModelField(
                model: $model,
                options: DecisionModelSetup.modelOptions(preset: preset, probed: probed),
                probing: probing,
                probeNote: probeNote
            )
            if let saveError {
                Section { GroupedOutcome(text: saveError, failed: true) }.groupedRows()
            }
            Section {
                Button(saving ? String(localized: "Saving…") : String(localized: "Save and verify"), action: requestSave)
                    .buttonStyle(GroupedConfirmButtonStyle())
                    .disabled(!canSave)
                    .pageButtonRow()
            }
            if let existing {
                Section {
                    GroupedActionRow(
                        title: existing.status.servesOpenAI
                            ? String(localized: "Stop using it for decision models")
                            : String(localized: "Remove this backend"),
                        destructive: true
                    ) { confirmRemove = true }
                }
                .groupedRows()
            }
        }
        .groupedPage()
        .disabled(saving)
        .scrollDismissesKeyboard(.interactively)
        .navigationTitle(title)
        .navigationBarTitleDisplayMode(.inline)
        .task { await prepare() }
        .task(id: probeRequest) { await probeUnsaved() }
        .alert(String(localized: "Enable cloud inference?"), isPresented: $consentPending) {
            Button(String(localized: "Enable cloud inference and save")) { save(enableRemote: true) }
            Button(String(localized: "Not now"), role: .cancel) {}
        } message: {
            Text(DecisionModelSetup.consentMessage(model: model, provider: consentProvider))
        }
        .alert(removeTitle, isPresented: $confirmRemove) {
            Button(
                existing?.status.servesOpenAI == true ? String(localized: "Stop") : String(localized: "Remove"),
                role: .destructive,
                action: remove
            )
            Button(String(localized: "Cancel"), role: .cancel) {}
        } message: {
            Text(removeMessage)
        }
    }

    private var consentProvider: String {
        preset?.name ?? resolvedURL.map(ModelManagement.displayHost) ?? title
    }

    private var header: some View {
        Section {
            PageHeader(title: "", detail: headerNote) {
                HStack(spacing: Theme.Spacing.sm) {
                    BackendBrandIcon(key: preset?.brandId ?? "http", size: 24).accessibilityHidden(true)
                    Text(preset?.name ?? String(localized: "Other server"))
                        .foregroundStyle(Theme.textPrimary)
                        .confidentialShield(existing?.status.isConfidential ?? enabling?.status.isConfidential ?? preset?
                            .isConfidential == true)
                        .font(.title2.weight(.semibold))
                        .accessibilityAddTraits(.isHeader)
                }
            }
        }
    }

    private var headerNote: String {
        if existing != nil { return String(localized: "Already set up. Pick the model it should answer with.") }
        if let enabling {
            let adds = String(localized: "Adds the decision models of \(preset?.name ?? enabling.key) to this backend.")
            return enabling.needsKeyForDecisions ? adds : adds + " " + String(localized:
                "Uses the API key this backend already has. Its other models stay as they are.")
        }
        guard let preset else {
            return String(localized: "A server that answers System One decisions, on the gateway's computer or elsewhere.")
        }
        let note = preset.decision?.note.map(DecisionProviderList.plainNote)
        let both = isNewBackend && preset.defaultUrl != nil
            ? String(localized: """
            Adds \(preset.name) as one backend with one key, for its OpenAI-compatible models and its decision models.
            """) : nil
        return [note, both].compactMap(\.self).joined(separator: " ")
    }

    @ViewBuilder
    private var endpointFields: some View {
        if urlEditable {
            GroupedField(
                label: String(localized: "Decision URL"),
                text: $url,
                placeholder: "http://127.0.0.1:8080/v1/systemone",
                problem: urlError
            )
            .keyboardType(.URL)
        } else if urlFromPreset, let decision = preset?.decision {
            ForEach(decision.urlParams) { param in
                GroupedField(label: param.label, text: paramBinding(param.key), placeholder: param.placeholder ?? "")
            }
            GroupedRow(title: String(localized: "Decision URL"), caption: resolvedURL ?? decision.url).textSelection(.enabled)
            if isNewBackend, let openAIURL = preset?.defaultUrl {
                GroupedRow(title: String(localized: "Base URL"), caption: openAIURL).textSelection(.enabled)
            }
        }
        if let docs = preset?.decision?.docsUrl.flatMap(URL.init(string:)) {
            Link(String(localized: "Documentation"), destination: docs)
        }
    }

    @ViewBuilder
    private var keyRows: some View {
        let field = keyField
        if field.shown {
            GroupedField(
                label: field.required || isTypeSafe ? String(localized: "API key") : String(localized: "API key (optional)"),
                text: $apiKey,
                placeholder: field.stored ? "••••••••" : String(localized: "Not set"),
                isSecret: true,
                problem: existing?.decision?.apiKeySecretError,
                hint: keyHint(field)
            )
            if let preset, let page = preset.decision?.keyUrl.flatMap(URL.init(string:)) {
                Link(String(localized: "Get a \(preset.name) key"), destination: page)
            }
        }
    }

    private func keyHint(_ field: DecisionModelSetup.KeyField) -> String? {
        let keep: String? = if field.stored {
            String(localized: "A key is saved. Leave blank to keep it.")
        } else if field.required {
            nil
        } else if isTypeSafe {
            String(localized: "Leave blank to keep a saved key.")
        } else {
            String(localized: "Leave blank for a server without a key.")
        }
        let shared = (existing ?? enabling)?.status.servesOpenAI == true
            ? String(localized: "This backend's OpenAI-compatible models use it too.") : nil
        let said = [keep, shared].compactMap(\.self)
        return said.isEmpty ? nil : said.joined(separator: " ")
    }

    private func paramBinding(_ key: String) -> Binding<String> {
        Binding(get: { paramValues[key] ?? "" }, set: { paramValues[key] = $0 })
    }

    // MARK: - Actions

    /// Ask whether a TypeSafe key is stored, and a saved local or hand-added
    /// decision server for its models.
    private func prepare() async {
        guard !isPreview else { return }
        if isTypeSafe, typesafeListed == nil {
            typesafeListed = await actions.typesafeKeyListed()
        }
        guard let existing, existing.listsModels else { return }
        probing = true
        defer { probing = false }
        do {
            let result = try await actions.probe(existing.key)
            probed = result.models
            probeNote = DecisionModelSetup.probeNote(result)
        } catch {
            probeNote = deviceGatewayMessage(error)
        }
    }

    /// Ask a server not saved yet for its models once the URL and key stop
    /// changing. A gateway without the route, or any other failed request,
    /// leaves the preset's suggestions as they are.
    private func probeUnsaved() async {
        guard !isPreview, let request = probeRequest else { return }
        do {
            try await Task.sleep(for: Self.probeDelay)
        } catch {
            return
        }
        probing = true
        defer { probing = false }
        guard let result = try? await actions.probeURL(request), !Task.isCancelled else { return }
        probed = result.models
        probeNote = DecisionModelSetup.probeNote(result)
    }

    private func requestSave() {
        guard canSave else { return }
        if needsConsent {
            consentPending = true
        } else {
            save(enableRemote: false)
        }
    }

    private func save(enableRemote: Bool) {
        guard let endpoint = resolvedURL else { return }
        let draft = DecisionModelSetup.Draft(
            choice: choice,
            name: existing?.key ?? enabling?.key ?? name,
            url: endpoint,
            apiKey: apiKey,
            model: model,
            enableRemoteInference: enableRemote
        )
        saving = true
        saveError = nil
        Task {
            defer { saving = false }
            do {
                try await onSave(draft)
            } catch {
                saveError = "Could not save: \(deviceGatewayMessage(error))"
            }
        }
    }

    private func remove() {
        guard let existing else { return }
        saving = true
        saveError = nil
        Task {
            defer { saving = false }
            do {
                try await onRemove(existing.key)
            } catch {
                saveError = "Could not remove: \(deviceGatewayMessage(error))"
            }
        }
    }
}

// MARK: - Wording

@available(iOS 17.0, *)
extension DecisionBackendForm {
    private var removeTitle: String {
        guard let existing, existing.status.servesOpenAI else { return String(localized: "Remove this backend?") }
        return String(localized: "Stop decision models on \(existing.key)?")
    }

    private var removeMessage: String {
        guard let existing else { return "" }
        let current = overview.inference.assignments[DecisionModelSetup.role]
        let turnedOff = current?.kind == "decision" && current?.backendKey == existing.key
            ? String(localized: "The Decision model uses this backend, so it will be turned off.") : nil
        let consequence = existing.status.servesOpenAI
            ? String(localized: "Its OpenAI-compatible models and its key stay.")
            : String(localized: "Its saved key is deleted.")
        return [turnedOff, consequence].compactMap(\.self).joined(separator: " ")
    }
}

/// The model to answer with: typed freely, or picked from the suggestions.
@available(iOS 17.0, *)
struct DecisionModelField: View {
    @Binding var model: String
    let options: [DecisionModelOption]
    var probing = false
    var probeNote: String?

    var body: some View {
        let typed = model.trimmingCharacters(in: .whitespacesAndNewlines)
        Section {
            GroupedField(
                label: String(localized: "Model"),
                text: $model,
                placeholder: options.first?.id ?? String(localized: "Model id")
            )
            ForEach(options) { option in
                GroupedChoiceRow(
                    title: option.id,
                    caption: DecisionModelSetup.modelDetail(option),
                    selected: option.id == typed
                ) { model = option.id }
            }
            if probing {
                GatewaySettingsWaitingRow(text: String(localized: "Asking the server for its models…"))
            } else if let probeNote {
                GatewaySettingsNote(text: probeNote, tint: Theme.warning)
            }
        }
        .groupedRows()
    }
}
#endif
