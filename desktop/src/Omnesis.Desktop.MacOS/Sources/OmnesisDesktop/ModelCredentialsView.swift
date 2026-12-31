// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Omnesis
import SwiftUI

/// Connects an AI service with an API key: one key field, the model for answers (the service's
/// recommendation first), and one Connect button. Problems appear under the field in one sentence.
/// Once connected the page shows only the connected card and the model for answers; the key field
/// comes back only when the person chooses Replace Key… from the card's menu.
struct DesktopAIKeyPage: View {
    enum Target: Equatable {
        /// An OpenAI-compatible service preset.
        case preset(String)
        /// A service whose key Omnesis keeps in its credential store.
        case credential(String)
        /// A connected service outside the general list, by the name of its connection.
        case backend(String)
    }

    let provider: DesktopAIProvider
    let target: Target
    let model: DesktopAISettingsModel
    @Environment(DesktopStore.self) private var store
    @State private var values: [String: String] = [:]
    @State private var selectedModel = ""
    /// Models the service offered after connecting, when it lists none in advance.
    @State private var offered: [String] = []
    @State private var working = false
    @State private var fieldProblem: String?
    @State private var problem: String?
    @State private var done: String?
    @State private var confirmingRemoval = false
    @State private var askingToReach = false
    /// The person chose Replace Key…: the key field shows again for a connected service.
    @State private var replacing: Bool

    init(
        provider: DesktopAIProvider,
        target: Target,
        model: DesktopAISettingsModel,
        initialKey: String = "",
        initialProblem: String? = nil,
        replacing: Bool = false
    ) {
        self.provider = provider
        self.target = target
        self.model = model
        _values = State(initialValue: initialKey.isEmpty ? [:] : ["apiKey": initialKey])
        _fieldProblem = State(initialValue: initialProblem)
        _replacing = State(initialValue: replacing)
    }

    private var preset: ProviderPreset? {
        guard case .preset(let id) = target else { return nil }
        return model.overview?.presets.first { $0.id == id }
    }

    private var credential: ModelCredentialEntry? {
        guard case .credential(let key) = target else { return nil }
        return model.credentials.first { $0.fileKey == key }
    }

    private var backendKey: String? {
        if case .backend(let key) = target { return model.overview?.inference.backends[key] == nil ? nil : key }
        guard let preset, let overview = model.overview else { return nil }
        return DesktopAIProviderCatalog.backendKey(for: preset, in: overview)
    }

    private var connected: Bool {
        credential?.configured == true || backendKey != nil
    }

    /// Whether a model for answers can be chosen here: every key service but those Omnesis only stores.
    private var choosesModel: Bool {
        !models.isEmpty && (credential == nil || credential?.providerType == "anthropic")
    }

    /// The model this service answers with now, when it is the one answering.
    private var answeringModel: String? {
        guard let display = model.overview?.assignmentDisplays["agent"], display.configured,
              display.providerId == provider.brandId || display.providerId == backendKey
        else { return nil }
        return model.overview?.inference.assignments["agent"]?.model
    }

    /// Fields the person fills in: the credential's own, or one API key.
    private var fields: [CredentialField] {
        credential?.spec.fields ?? [CredentialField(name: "apiKey", label: "API key", secret: true)]
    }

    /// Models for answers, the recommended one first.
    private var models: [Option] {
        if credential?.providerType == "anthropic" {
            return DesktopAIProviderCatalog.claudeModels(model.overview ?? .empty)
                .map { Option(id: $0.id, name: DesktopAIProviderCatalog.plainModelName($0.name)) }
        }
        if !offered.isEmpty { return offered.map { Option(id: $0, name: $0) } }
        let backend = backendKey.flatMap { model.overview?.inference.backends[$0] }
        return DesktopAIProviderCatalog.answerModels(backend: backend, preset: preset).map { Option(id: $0, name: $0) }
    }

    private struct Option: Identifiable, Hashable {
        let id: String
        let name: String
    }

    private var identifierKey: String {
        switch target {
        case .preset(let id): id
        case .credential(let key), .backend(let key): key
        }
    }

    var body: some View {
        DesktopSettingsSubpage(
            title: connected || own ? provider.name : "Connect \(provider.name)",
            subtitle: subtitle,
            icon: AnyView(DesktopProviderMark(brandId: provider.brandId, symbol: provider.symbol, size: 44, context: model.context))
        ) {
            if connected && !replacing {
                connectedCard
                if provider.confidential { DesktopPrivateExplanation() }
                if choosesModel { answerModelSection }
            } else if connected || !own {
                if provider.confidential { DesktopPrivateExplanation() }
                keyForm
            }
            if let done { DesktopInlineNotice(tone: .success, text: done) }
            if let problem { DesktopInlineNotice(tone: .error, text: problem) }
        }
        .onAppear { if selectedModel.isEmpty { selectedModel = models.first?.id ?? "" } }
        .onChange(of: models.map(\.id)) { _, ids in if !ids.contains(selectedModel) { selectedModel = ids.first ?? "" } }
        .onChange(of: connected) { _, now in if !now { replacing = false } }
        .onDisappear { values.removeAll() }
        .confirmationDialog("Remove \(provider.name)?", isPresented: $confirmingRemoval) {
            Button("Remove \(provider.name)", role: .destructive) { model.context?.run { _ in await remove() } }
                .accessibilityIdentifier("ai-remove-confirm-" + identifierKey)
        } message: {
            Text("Omnesis forgets the key. Anything that used \(provider.name) stops until you choose another model.")
        }
        .modifier(DesktopReachServiceQuestion(name: provider.name, isPresented: $askingToReach) {
            model.context?.run { _ in await connect(allowing: true) }
        })
    }

    /// Whether this is a service that is only listed while it is connected.
    private var own: Bool {
        if case .backend = target { true } else { false }
    }

    private var silent: Bool {
        DesktopAIProviderCatalog.isSilent(backendKey ?? credential?.providerType, model.overview ?? .empty)
    }

    private var subtitle: String {
        if own { return "At \(provider.detail)." }
        if preset?.isLocal == true { return "Use models running on your own computer." }
        return "Answers use your \(provider.name) account. \(provider.name) receives what each answer needs and may charge for use."
    }

    /// The key field, with the model for answers and Connect before the first connection, or Save Key
    /// and Cancel when replacing the key of a connected service.
    private var keyForm: some View {
        DesktopSection(title: replacing ? "Replace the key" : nil) {
            VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.regular) {
                ForEach(fields) { field in
                    DesktopLabeledField(
                        label: field.label,
                        text: binding(field.name),
                        secure: field.secret != false,
                        placeholder: field.placeholder ?? "Paste your key",
                        invalid: fieldProblem != nil,
                        identifier: "model-credential-" + identifierKey + "-" + field.name
                    )
                }
                if let fieldProblem { DesktopInlineNotice(tone: .error, text: fieldProblem) }
                if choosesModel, !connected, !model.answersWithAModel { modelPicker(selection: $selectedModel) }
                HStack(spacing: DesktopDesignTokens.Space.medium) {
                    Button(working ? "Connecting…" : connected ? "Save Key" : "Connect") {
                        model.context?.run { _ in await connect() }
                    }
                    .buttonStyle(DesktopButtonStyle(primary: true))
                    .disabled(working)
                    .keyboardShortcut(.defaultAction)
                    .accessibilityIdentifier("model-credential-save-" + identifierKey)
                    if replacing {
                        Button("Cancel") {
                            values.removeAll()
                            fieldProblem = nil
                            replacing = false
                        }
                        .buttonStyle(DesktopButtonStyle())
                        .keyboardShortcut(.cancelAction)
                        .accessibilityIdentifier("model-credential-cancel-" + identifierKey)
                    }
                    if let page = credential?.spec.keyPage {
                        Button("Get a Key", systemImage: "arrow.up.forward.square") { store.openBrowser(page) }
                            .accessibilityIdentifier("service-get-key")
                    }
                    if working { DesktopActivityIndicator().controlSize(.small) }
                }
            }
        }
    }

    /// The model for answers of a connected service; a choice applies at once.
    private var answerModelSection: some View {
        DesktopSection(title: nil) {
            modelPicker(selection: Binding(
                get: { answeringModel.flatMap { current in models.contains { $0.id == current } ? current : nil } ?? "" },
                set: { chosen in
                    guard !chosen.isEmpty, chosen != answeringModel else { return }
                    model.context?.run { _ in await answer(with: chosen) }
                }
            ))
            .disabled(working)
        }
    }

    private func modelPicker(selection: Binding<String>) -> some View {
        Picker("Model for answers", selection: selection) {
            if connected, !replacing, answeringModel == nil || !models.contains(where: { $0.id == answeringModel }) {
                Text("Not used for answers").tag("")
            }
            ForEach(models) { entry in
                Text(entry.id == models.first?.id ? "\(entry.name) (recommended)" : entry.name).tag(entry.id)
            }
        }
        .frame(maxWidth: 360, alignment: .leading)
        .accessibilityIdentifier("ai-key-model-" + identifierKey)
    }

    private var connectedCard: some View {
        DesktopStatusCard(
            kind: silent ? .attention : .ready,
            title: silent ? "\(provider.name) is connected, but it isn’t responding" : "\(provider.name) is connected",
            message: silent ? "Check that the service is available." : inUse
        ) {
            Menu {
                Button("Replace Key…") {
                    problem = nil
                    done = nil
                    replacing = true
                }
                .accessibilityIdentifier("ai-replace-key-" + identifierKey)
                Button("Remove \(provider.name)…", role: .destructive) { confirmingRemoval = true }
            } label: {
                DesktopMoreIcon().font(.system(size: 16))
            }
            .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
            .accessibilityLabel("More actions for \(provider.name)")
            .accessibilityIdentifier("ai-provider-actions-" + identifierKey)
        }
    }

    private var inUse: String {
        guard let display = model.overview?.assignmentDisplays["agent"], display.configured,
              display.providerId == provider.brandId || display.providerId == backendKey
        else { return "Choose it for any kind of AI work in Settings › AI." }
        return "Answering with \(DesktopAIProviderCatalog.plainModelName(display.modelName))."
    }

    private func binding(_ name: String) -> Binding<String> {
        Binding(get: { values[name] ?? "" }, set: {
            values[name] = $0
            fieldProblem = nil
        })
    }

    /// The first problem with what was typed, before anything is sent.
    private func validate() -> String? {
        for field in fields {
            let value = (values[field.name] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            if value.isEmpty { return field.secret != false ? "Enter your API key." : "Enter the \(DesktopSourceText.fieldInSentence(field.label))." }
            if value.utf8.count > 16384 { return "That key is too long. Check that you copied only the key." }
            if let pattern = field.pattern, value.range(of: pattern, options: .regularExpression) == nil {
                return "That doesn’t look like a \(provider.name) key. Check that you copied all of it."
            }
        }
        return nil
    }

    /// Where the library reaches this service, when it is asked whether it accepts the key.
    private var address: String? {
        backendKey.flatMap { model.overview?.inference.backends[$0]?.url } ?? preset?.defaultUrl
    }

    private func connect(allowing: Bool = false) async {
        if let invalid = validate() {
            fieldProblem = invalid
            return
        }
        if credential == nil, !allowing, model.needsPermission(toReach: address) {
            askingToReach = true
            return
        }
        let answers = !replacing && !model.answersWithAModel
        let typed = values.mapValues { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
        working = true
        problem = nil
        done = nil
        defer { working = false }
        do {
            if let credential {
                try await model.saveCredential(credential, fields: typed)
                values.removeAll()
                if answers, credential.providerType == "anthropic", !selectedModel.isEmpty {
                    try await useForAnswers(selectedModel)
                }
            } else if let preset {
                let available = try await model.connect(preset: preset, apiKey: typed["apiKey"] ?? "", allowing: allowing)
                values.removeAll()
                let chosen = available.contains(selectedModel) ? selectedModel : available[0]
                if !models.contains(where: { $0.id == chosen }) { offered = available }
                if answers { try await useForAnswers(chosen) }
                selectedModel = chosen
            } else if let backendKey {
                try await model.replaceKey(of: backendKey, with: typed["apiKey"] ?? "", allowing: allowing)
                values.removeAll()
            }
            replacing = false
        } catch DesktopAISettingsModel.ConnectFailure.keyRefused {
            fieldProblem = "\(provider.name) didn’t accept that key. Check it and try again."
        } catch DesktopAISettingsModel.ConnectFailure.unreachable {
            problem = "\(provider.name) didn’t answer. Check that it is available, then try again."
        } catch DesktopAISettingsModel.ConnectFailure.noModels {
            problem = "That key works, but \(provider.name) offers no model for answers on this account."
        } catch is CancellationError {} catch {
            problem = DesktopSettingsError.sentence(error, "Omnesis couldn’t connect \(provider.name). Try again.")
        }
    }

    /// Makes this service answer with the chosen model.
    private func answer(with chosen: String) async {
        working = true
        problem = nil
        done = nil
        defer { working = false }
        do {
            try await useForAnswers(chosen)
        } catch is CancellationError {} catch {
            problem = DesktopSettingsError.sentence(error, "Omnesis couldn’t change the model for answers. Try again.")
        }
    }

    private func useForAnswers(_ chosen: String) async throws {
        if let backendKey {
            try await model.useForAnswers(backend: backendKey, model: chosen)
        } else if credential?.providerType == "anthropic" {
            try await model.apply(DesktopModelChoice(
                id: "anthropic/" + chosen, title: chosen, onHost: false,
                apply: .activate(chosen, "agent"), provider: provider.name
            ), for: "agent")
        }
    }

    private func remove() async {
        working = true
        defer { working = false }
        do {
            if let credential { try await model.removeCredential(credential) }
            else if let backendKey { try await model.removeBackend(key: backendKey) }
            done = "\(provider.name) was removed."
        } catch is CancellationError {} catch {
            problem = DesktopSettingsError.sentence(error, "Omnesis couldn’t remove \(provider.name). Try again.")
        }
    }
}

/// Asks before the library reaches a service outside its own computer, which even checking a key does.
struct DesktopReachServiceQuestion: ViewModifier {
    let name: String
    @Binding var isPresented: Bool
    let allow: () -> Void

    func body(content: Content) -> some View {
        content.confirmationDialog("Let your library use \(name)?", isPresented: $isPresented, titleVisibility: .visible) {
            Button("Allow and Connect", action: allow).accessibilityIdentifier("ai-connect-confirm")
        } message: {
            Text(
                "\(name) is outside your library’s computer. It receives what a task needs once you choose one of its models. "
                    + "Other models you chose outside your library’s computer may also receive information."
            )
        }
    }
}

extension ModelsOverview {
    /// An overview with nothing in it, for code that needs one before the library answers.
    static let empty = ModelsOverview(
        assignmentDisplays: [:], capabilities: [], inference: InferenceOverview(backends: [:], assignments: [:]),
        catalog: [], installed: []
    )
}
