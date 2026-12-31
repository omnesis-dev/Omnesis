// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Omnesis
import SwiftUI

/// Browse one connected service at a time. Browsing never changes the assignment. Both the
/// recent shortcuts and the full model list ask first before using an off-host model.
struct DesktopModelCapabilityPage: View {
    let role: String
    let model: DesktopAISettingsModel
    @Environment(DesktopStore.self) private var store
    @State private var pending: DesktopModelChoice?
    /// A model that did not pass its test, which the person can still use.
    @State private var refused: DesktopModelChoice?
    /// A private model the person is about to delete from the library's computer.
    @State private var deleting: DesktopModelChoice?
    /// A model waiting for the person to say which pictures it describes.
    @State private var describer: DesktopModelChoice?
    @State private var confirmDefault = false
    @State private var applying: String?
    @State private var notice: String?
    @State private var problem: String?
    @State private var connecting: DesktopAIProvider?
    /// The heading of the service connected from this page, whose recommended model is offered first.
    @State private var connected: String?
    @State private var opened: DesktopAIProvider?
    /// The services connected when that page opened.
    @State private var before: Set<String> = []
    @State private var selectedBackend: String?
    @State private var query = ""
    @FocusState private var searchFocused: Bool
    @State private var recent: [RecentModelEntry] = []

    private struct RecentRequest: Equatable {
        let context: UInt64?
        let role: String
        let assignment: ResolvedAssignment?
    }

    private var capability: CapabilityMeta? {
        model.overview?.capabilities.first { $0.role == role }
    }

    private var followsAgent: Bool {
        guard let capability, let overview = model.overview else { return false }
        return capability.followsAgent(in: overview)
    }

    /// A choice saved for this work that the owner can take back, whether or not it still works.
    private var hasOverride: Bool {
        guard let capability, let overview = model.overview else { return false }
        return capability.defaultsToAgent ? !followsAgent : capability.brokenModelReason(in: overview) != nil
    }

    private var groups: [DesktopModelChoiceGroup] {
        model.overview.map { DesktopModelSelection.offered(for: role, overview: $0, providers: providers) } ?? []
    }

    /// The services offered for this work alone, when it has its own.
    private var providers: [ProviderPreset]? {
        model.roleProviders[role]
    }

    private var services: [DesktopAIProvider] {
        guard let overview = model.overview else { return [] }
        if let providers { return DesktopAIProviderCatalog.servers(providers, overview: overview) }
        return DesktopAIProviderCatalog.connectable(
            for: role, overview: overview, credentials: model.credentials, libraryOnThisMac: store.state.mode == "home"
        )
    }

    /// A private model is on its way for this work; the owner can still choose another or turn it off.
    private var settingUp: Bool {
        model.setupLine(for: role)?.setup.settingUp == true
    }

    var body: some View {
        let presentation = capability.map(DesktopAIRolePresentation.presentation(for:))
            ?? .init(title: "AI model", detail: "", symbol: "sparkles")
        let groups = self.groups
        let assignment = model.overview?.inference.assignments[role]
        let selected = DesktopModelSelection.selectedGroup(groups, selected: selectedBackend, assignment: assignment)
        let shortcuts = DesktopModelSelection.recent(recent, groups: groups).filter { !isCurrent($0) }
        DesktopSettingsSubpage(
            title: presentation.title,
            subtitle: presentation.detail,
            icon: AnyView(Image(systemName: presentation.symbol).font(.system(size: 20, weight: .semibold))
                .foregroundStyle(DesktopTheme.accent).frame(width: 44, height: 44)
                .background(DesktopTheme.accent.opacity(0.12), in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large)))
        ) {
            // While no model reads pictures, the image search state below says so and what a model adds.
            if !(role == DesktopImageSearch.role && model.imageSearch?.status.state == .off) {
                DesktopModelCurrentCard(role: role, model: model, busy: applying != nil)
            }
            if role == DesktopImageSearch.role { DesktopImageSearchSection(model: model) }
            if role == DesktopImageDescriptions.role { DesktopImageDescriptionsSection(model: model) }
            if !DesktopImageDescriptions.readsPictures(role), let pending = model.pending.pending(role) {
                DesktopModelPendingCard(
                    pending: pending, saysItContinues: model.overview?.inference.assignments[role]?.saysWhatToDo == true
                )
            }
            if DesktopImageDescriptions.offersOlderPictures(role, descriptions: model.imageDescriptions) { DesktopOlderPicturesSection(model: model) }
            if let notice, !model.starting(role) { DesktopInlineNotice(tone: .success, text: notice) }
            if let problem { DesktopInlineNotice(tone: .error, text: problem) }
            if !shortcuts.isEmpty {
                DesktopSection(title: "Recently used") {
                    DesktopRowList(items: shortcuts) { choice in row(choice, shortcut: true) }
                }
            }
            DesktopSection(title: "Choose a model", footnote: footnote(groups)) {
                if groups.isEmpty, model.overview?.assignmentDisplays[role]?.configured != true, !settingUp, !hasOverride {
                    Text(services.isEmpty
                        ? "No model can do this yet, and no service Omnesis offers can."
                        : "No model can do this yet. Connect a service below and its models appear here.")
                        .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier("model-choices-empty-" + role)
                }
                if let selected {
                    serviceGroup(selected, groups: groups).id(selected.id)
                }
                DesktopNativeRuntimeNotes(runtimes: nativeRuntimes, selected: selected?.id)
                if !groups.isEmpty || model.overview?.assignmentDisplays[role]?.configured == true || settingUp || hasOverride {
                    DesktopRowGroup { defaultRow }
                }
            }
            if !services.isEmpty {
                DesktopSection(title: "Use another AI service") {
                    DesktopRowGroup {
                        ForEach(Array(services.enumerated()), id: \.element.id) { index, service in
                            if index > 0 { DesktopRowSeparator() }
                            serviceRow(service)
                        }
                    }
                }
            }
        }
        .task(id: RecentRequest(context: model.context?.id, role: role, assignment: assignment)) {
            recent = []
            guard let context = model.context,
                  let response = try? await context.perform({ try await $0.admin.recentModels(capability: role) }),
                  !Task.isCancelled, response.capability == role else { return }
            recent = response.entries
        }
        .desktopKeepsModelPendingCurrent(model)
        .onChange(of: selected?.id) { query = "" }
        .desktopPage(item: $connecting, onDismiss: noteConnection) { DesktopAIProviderPage(provider: $0, model: model) }
        .confirmationDialog("Use the Agent model for this task?", isPresented: $confirmDefault, titleVisibility: .visible) {
            Button("Use Agent Model") { model.context?.run { _ in await apply(nil) } }
        } message: {
            Text("The model you choose for answers will also receive the information needed for this task.")
        }
        .sheet(item: $describer) { choice in
            DesktopDescribePicturesSheet(
                model: choice.model.isEmpty ? choice.title : choice.model,
                recipient: choice.onHost ? nil : recipient(choice),
                existing: model.imageDescriptions?.images ?? 0,
                sources: (model.imageDescriptions?.sources ?? []).map { store.sourceIdentity($0).name },
                describeExisting: model.imageDescriptions?.describeExisting ?? true
            ) { describeExisting in
                model.context?.run { _ in await apply(choice, describeExisting: describeExisting) }
            }
            .omnesisTheme()
        }
        .confirmationDialog(
            pending.map { Self.confirmationTitle($0, role: role, recipient: recipient($0)) } ?? "",
            isPresented: Binding(get: { pending != nil }, set: { if !$0 { pending = nil } }),
            titleVisibility: store.imageUnderstanding ? .visible : .automatic,
            presenting: pending
        ) { choice in
            Button(role == DesktopImageSearch.role ? "Send Copies and Use" : "Use \(choice.model.isEmpty ? choice.title : choice.model)") {
                pending = nil
                model.context?.run { _ in await use(choice) }
            }
            .accessibilityIdentifier(choice.onHost ? "model-reindex" : "model-role-confirm-" + role)
        } message: { choice in
            Text(Self.confirmation(choice, role: role, recipient: recipient(choice)))
        }
        .confirmationDialog(
            "\(refused.map(name) ?? "") didn’t pass the check",
            isPresented: Binding(get: { refused != nil }, set: { if !$0 { refused = nil } }), titleVisibility: .visible, presenting: refused
        ) { choice in
            Button("Use Anyway") { model.context?.run { _ in await apply(choice) } }
                .accessibilityIdentifier("model-use-anyway-" + role)
        } message: { _ in
            Text("It may not be able to do this work.")
        }
        .confirmationDialog(
            "Delete \(deleting.map(name) ?? "")?",
            isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }), titleVisibility: .visible, presenting: deleting
        ) { choice in
            Button("Delete", role: .destructive) { model.context?.run { _ in await delete(choice) } }
                .accessibilityIdentifier("model-delete-confirm")
        } message: { _ in
            Text("This frees the space it uses. You can download it again.")
        }
    }

    private func name(_ choice: DesktopModelChoice) -> String {
        choice.model.isEmpty ? choice.title : choice.model
    }

    /// Who receives it: for the copies of pictures, the computer they go to.
    private func recipient(_ choice: DesktopModelChoice) -> String {
        guard DesktopImageDescriptions.readsPictures(role) else { return choice.provider }
        return PictureCopy.company(running: choice.backend) ?? host(choice.backend) ?? choice.provider
    }

    private func host(_ backend: String?) -> String? {
        backend.flatMap { model.overview?.inference.backends[$0]?.url }.flatMap(URL.init(string:))?.host
    }

    private var nativeRuntimes: [NativeRuntimeStatus] {
        model.overview.map { DesktopModelSelection.nativeRuntimes(for: role, overview: $0) } ?? []
    }

    private func footnote(_ groups: [DesktopModelChoiceGroup]) -> String? {
        groups.contains { !$0.onHost }
            ? "Models from an AI service receive the information each task needs. Private models keep it on your library’s computer."
            : nil
    }

    /// One service's models under its name. A service just connected from this page offers its
    /// recommended model first, ready to use.
    private func serviceGroup(_ service: DesktopModelChoiceGroup, groups: [DesktopModelChoiceGroup]) -> some View {
        let group = service.matching(query)
        let filtering = !query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        return VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.small) {
            HStack(spacing: DesktopDesignTokens.Space.small) {
                DesktopProviderMark(
                    brandId: service.brandId, symbol: service.onHost ? "desktopcomputer" : "sparkles", size: 18, context: model.context
                )
                Picker("AI service", selection: Binding(
                    get: { service.id },
                    set: {
                        selectedBackend = $0
                        connected = nil
                        query = ""
                    }
                )) {
                    ForEach(groups) { option in Text(Self.title(of: option)).tag(option.id) }
                }
                .disabled(applying != nil)
                .accessibilityIdentifier("model-backend-" + role)
            }
            if service.choices.count + service.others.count >= 8 || filtering {
                DesktopSearchField(prompt: "Filter models", text: $query, focused: $searchFocused, identifier: "model-search-" + role) {}
            }
            if !filtering, connected == group.id, let recommended = group.recommended, !isCurrent(recommended) {
                DesktopStatusCard(
                    kind: .ready,
                    title: "\(group.provider) is connected",
                    message: "Omnesis recommends \(recommended.model.isEmpty ? recommended.title : recommended.model) for this."
                ) {
                    Button("Use \(recommended.model.isEmpty ? recommended.title : recommended.model)") { choose(recommended) }
                        .buttonStyle(DesktopButtonStyle(primary: true)).disabled(applying != nil)
                        .accessibilityIdentifier("model-use-recommended-" + role)
                }
            }
            if !service.available {
                Text("\(service.provider) isn’t responding. Check that the service is available, or choose another.")
                    .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("model-group-silent-\(role)-\(service.id)")
            } else if service.unnamed != nil {
                DesktopModelNameField(role: role, applying: applying != nil) { name in
                    if let choice = service.named(name) { choose(choice) }
                }
                    .id(service.id)
            } else if filtering, group.choices.isEmpty, group.others.isEmpty {
                Text("No matching models in \(service.provider).")
                    .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                    .accessibilityIdentifier("model-search-empty-" + role)
            } else if group.choices.isEmpty, !filtering {
                Text("\(group.provider) suggests none of its models for this. Show its other models to use one anyway.")
                    .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("model-group-none-suggested-\(role)-\(group.provider)")
            } else if !group.choices.isEmpty {
                DesktopRowList(items: group.choices) { choice in row(choice) }
            }
            if !group.others.isEmpty {
                DesktopModelOtherChoices(
                    role: role, others: group.others, applying: applying, isCurrent: isCurrent, choose: choose, filtering: filtering
                )
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel(group.provider)
        .accessibilityIdentifier("model-group-\(role)-\(group.provider)")
    }

    @ViewBuilder
    private func row(_ choice: DesktopModelChoice, shortcut: Bool = false) -> some View {
        if choice.onHost, let id = choice.apply.catalogId, let download = model.overview?.activeDownloads.first(where: { $0.modelId == id }) {
            DesktopModelDownloadCard(name: name(choice), download: download, awaited: model.awaits(id, for: role), model: model)
        } else {
            DesktopModelChoiceRow(
                choice: choice, role: role, shortcut: shortcut, selected: isCurrent(choice), applying: applying, model: model,
                choose: { choose(choice) }, delete: { deleting = choice }
            )
        }
    }

    private func serviceRow(_ service: DesktopAIProvider) -> some View {
        HStack(spacing: DesktopDesignTokens.Space.medium) {
            DesktopProviderMark(brandId: service.brandId, symbol: service.symbol, size: 28, context: model.context)
            VStack(alignment: .leading, spacing: 2) {
                Text(service.name).font(DesktopDesignTokens.Typography.body.weight(.medium)).lineLimit(1)
                Text(service.detail).font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary).lineLimit(1)
            }
            Spacer(minLength: DesktopDesignTokens.Space.medium)
            if service.confidential { DesktopPrivateMark() }
            Button("Connect…") {
                opened = service
                before = Set(groups.map(\.id))
                connecting = service
            }
                .accessibilityIdentifier("model-connect-\(role)-\(service.id)")
        }
        .padding(.horizontal, DesktopDesignTokens.Space.medium).padding(.vertical, 8)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("model-service-\(role)-\(service.id)")
    }

    /// After a service's page closes: when the service is now connected, its models are listed and
    /// its recommended one is offered first.
    private func noteConnection() {
        guard let overview = model.overview, let service = opened else { return }
        let name = DesktopAIProviderCatalog.groupName(for: service, overview: overview)
        let added = groups.first { !before.contains($0.id) }
        guard let group = service.isServer ? added : groups.first(where: { $0.provider == name }) else { return }
        connected = group.id
        selectedBackend = group.id
        query = ""
    }

    private func isCurrent(_ choice: DesktopModelChoice) -> Bool {
        guard !followsAgent, let display = model.overview?.assignmentDisplays[role], display.configured else { return false }
        switch choice.apply {
        case .assign(let value):
            let assigned = model.overview?.inference.assignments[role]
            if assigned?.kind == "anthropic" { return choice.backend == "anthropic" && usesModel(named: choice.model, display) }
            if let runtime = assigned?.nativeRuntime { return value == runtime }
            if let key = assigned?.backendKey, let used = assigned?.model { return value == key + "/" + used }
            if let assigned, ["codex", "claude-code"].contains(assigned.kind) {
                return value == assigned.kind + "/" + (assigned.model ?? display.modelName)
            }
            return value == display.providerId + "/" + display.modelName
        case .activate(let id, _):
            return model.overview?.inference.assignments[role]?.model == id || usesModel(named: choice.model, display)
        }
    }

    private func usesModel(named name: String, _ display: ModelDisplay) -> Bool {
        name == display.modelName || display.modelName.hasPrefix(name)
    }

    private var defaultRow: some View {
        let usesAgent = capability?.defaultsToAgent == true
        let selected = usesAgent ? followsAgent : model.overview?.assignmentDisplays[role]?.configured != true && !settingUp && !hasOverride
        let detail = switch role {
        case "agent": "Search keeps working; Omnesis won’t write answers."
        case DesktopImageDescriptions.role: "If you turn this off, new pictures get no description. Descriptions already written stay."
        case DesktopImageSearch.role: "Pictures are found by their text only. The small copies stay until you delete them."
        default: "This work is skipped."
        }
        return DesktopListRow(
            title: usesAgent ? "Use Agent model" : "Don’t use a model for this",
            detail: usesAgent ? "Follows changes to the model you choose for answers." : detail,
            action: selected || applying != nil ? nil : {
                if usesAgent { confirmDefault = true }
                else { model.context?.run { _ in await apply(nil) } }
            }
        ) {
            if applying == "none" { DesktopActivityIndicator().controlSize(.small) }
            else if selected { Image(systemName: "checkmark").font(.system(size: 13, weight: .bold)).foregroundStyle(DesktopTheme.accent) }
        }
        .accessibilityIdentifier("model-choice-\(role)-none")
    }

    private func choose(_ choice: DesktopModelChoice) {
        if role == DesktopImageDescriptions.role, !choice.onHost || (model.imageDescriptions?.images ?? 0) > 0 {
            describer = choice
        } else if Self.needsConfirmation(choice, role: role) { pending = choice } else {
            model.context?.run { _ in await use(choice) }
        }
    }

    /// Uses a model the person agreed to: a private one is downloaded first, and one the library can try is tried.
    private func use(_ choice: DesktopModelChoice) async {
        guard choice.download == nil else { return await download(choice) }
        guard model.canCheck(role, backend: choice.backend) else { return await apply(choice) }
        applying = choice.id
        notice = nil
        problem = nil
        defer { applying = nil }
        do {
            guard try await model.tryOut(choice, for: role).refused else { return await apply(choice) }
            if role == "transcriber" {
                problem = "\(name(choice)) can’t transcribe voice. Choose another model."
            } else {
                refused = choice
            }
        } catch let failure as DesktopAISettingsModel.CheckFailure {
            problem = DesktopSettingsError.sentence(
                failure.underlying, "\(name(choice)) didn’t answer. Try again, or choose another model."
            )
        } catch is CancellationError {} catch {
            problem = DesktopSettingsError.sentence(error, "Omnesis couldn’t change this model. Try again.")
        }
    }

    private func download(_ choice: DesktopModelChoice) async {
        await change(choice.id, failure: "The download didn’t start. Check the free space on your library’s computer and try again.") {
            try await model.download(choice, for: role)
            selectedBackend = choice.backend
        }
    }

    private func delete(_ choice: DesktopModelChoice) async {
        guard let id = choice.apply.catalogId else { return }
        await change(choice.id, failure: "The model wasn’t deleted. Try again.") { try await model.deleteDownload(id) }
    }

    private func change(_ id: String, failure: String, _ action: () async throws -> Void) async {
        applying = id
        notice = nil
        problem = nil
        defer { applying = nil }
        do { try await action() } catch is CancellationError {} catch {
            problem = DesktopSettingsError.sentence(error, failure)
        }
    }

    private func apply(_ choice: DesktopModelChoice?, describeExisting: Bool? = nil) async {
        await change(choice?.id ?? "none", failure: "Omnesis couldn’t change this model. Try again.") {
            do {
                try await model.apply(choice, for: role, describeExisting: describeExisting)
            } catch let DesktopAPIError.refusal(status, _, _) where describeExisting != nil && [400, 422].contains(status) {
                problem = "\(choice.map(name) ?? "This model") can’t describe pictures. Choose another model."
                return
            }
            if let choice {
                selectedBackend = choice.backend
                query = ""
            }
            notice = choice.map { "Now using \(name($0))." } ?? (capability?.defaultsToAgent == true ? "Restored the default." : "Turned off.")
        }
    }
}

// MARK: - Words

extension DesktopModelCapabilityPage {
    /// What the person learns before a model is used: who receives what, and that a new search model
    /// prepares the whole library again.
    static func needsConfirmation(_ choice: DesktopModelChoice, role: String) -> Bool {
        !choice.onHost || role == "embedder"
    }

    static func confirmationTitle(_ choice: DesktopModelChoice, role: String, recipient: String) -> String {
        if choice.onHost { return "Use \(choice.model.isEmpty ? choice.title : choice.model)?" }
        return role == DesktopImageSearch.role ? PictureCopy.sendCopiesQuestion(recipient) : "Send information to \(recipient)?"
    }

    static func confirmation(_ choice: DesktopModelChoice, role: String, recipient: String) -> String {
        let again = "Omnesis prepares everything in your library again for this model. Search keeps working while it does."
        if choice.onHost { return again }
        let received = switch role {
        case "embedder": "receives your documents as Omnesis prepares them for search. \(again)"
        case DesktopImageSearch.role:
            "will receive the small copy of every picture Omnesis keeps, including phone photos, pictures from messages, email and files, "
                + "and web page screenshots, and the words you search for. Originals are not sent. " + PictureCopy.paidPerPicture
        default: "receives what Omnesis needs for this work."
        }
        return "\(recipient) \(received) Other models you chose outside your library’s computer may also receive information."
    }

    /// A service in the picker, with what sets it apart.
    static func title(of service: DesktopModelChoiceGroup) -> String {
        if !service.available { return "\(service.provider) · Not responding" }
        return service.confidential ? "\(service.provider) · Private" : service.provider
    }
}
