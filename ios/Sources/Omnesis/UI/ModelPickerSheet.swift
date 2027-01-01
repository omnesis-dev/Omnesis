// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// Which model does one thing: the one in use with its settings, the ones used before, and every provider that has
/// one, each on a page of its own.
@available(iOS 17.0, *)
struct ModelPickerSheet: View {
    let cap: CapabilityMeta
    let overview: ModelsOverview
    /// Host capacity, for the cautions beside a local model (nil = none).
    var system: SystemInfo?
    var imageSearch: ImageSearchStatus?
    var imageDescriptions: ImageCaptionsStatus?
    /// The gateway's work on the pictures it keeps, for the roles that use them.
    var pictureWork: PictureWork?
    /// The work waiting for this model (nil from a gateway that does not say).
    var pending: ModelPending?
    /// The model in use was just chosen and is still loading.
    var starting = false
    let currentlyConfigured: Bool
    var busy = false
    /// How the last change asked for on this sheet went.
    var outcome: ActionOutcome?
    var onPick: (ModelManagement.PickerOption) -> Void = { _ in }
    /// Assign a model that describes pictures, and say whether it also
    /// describes the ones already kept.
    var onPickDescriber: (ModelManagement.PickerOption, Bool) -> Void = { _, _ in }
    var onClear: () -> Void = {}
    var onSaveBehavior: (String, ModelBehaviorValues, ModelBehaviorValues) async throws -> String = { _, _, _ in "" }
    var onInstall: (String) -> Void = { _ in }
    var onCancelDownload: (String) -> Void = { _ in }
    var onUninstall: (String) -> Void = { _ in }
    /// Add an HTTP backend; throws on failure.
    var onAddBackend: (NewHttpBackend) async throws -> Void = { _ in }
    /// "Recently used" entries for this capability. Never throws — a failure
    /// (including an older gateway without the route) yields [], hiding the
    /// section while the providers below still work.
    var onLoadRecent: (String) async -> [RecentModelEntry] = { _ in [] }

    @Environment(\.dismiss) private var dismiss
    @State private var recent: [RecentModelEntry] = []
    /// The provider whose page is open, by id.
    @State private var path: [String] = []
    @State private var showAddSheet = false
    @State private var addFailure: ActionOutcome?
    /// A model outside the gateway's machine, waiting for the owner to agree
    /// to send it the small copies.
    @State private var remoteImageOption: ModelManagement.PickerOption?
    /// A search model waiting for the owner to agree to what it brings.
    @State private var searchOption: ModelManagement.PickerOption?
    /// A model waiting for the owner to say which pictures it describes.
    @State private var describerOption: ModelManagement.PickerOption?
    private var initialSearch = ""

    init(
        cap: CapabilityMeta,
        overview: ModelsOverview,
        system: SystemInfo? = nil,
        imageSearch: ImageSearchStatus? = nil,
        imageDescriptions: ImageCaptionsStatus? = nil,
        pictureWork: PictureWork? = nil,
        pending: ModelPending? = nil,
        starting: Bool = false,
        currentlyConfigured: Bool,
        busy: Bool = false,
        outcome: ActionOutcome? = nil,
        onPick: @escaping (ModelManagement.PickerOption) -> Void = { _ in },
        onPickDescriber: @escaping (ModelManagement.PickerOption, Bool) -> Void = { _, _ in },
        onClear: @escaping () -> Void = {},
        onSaveBehavior: @escaping (String, ModelBehaviorValues, ModelBehaviorValues) async throws -> String = { _, _, _ in "" },
        onInstall: @escaping (String) -> Void = { _ in },
        onCancelDownload: @escaping (String) -> Void = { _ in },
        onUninstall: @escaping (String) -> Void = { _ in },
        onAddBackend: @escaping (NewHttpBackend) async throws -> Void = { _ in },
        onLoadRecent: @escaping (String) async -> [RecentModelEntry] = { _ in [] }
    ) {
        self.cap = cap
        self.overview = overview
        self.system = system
        self.imageSearch = imageSearch
        self.imageDescriptions = imageDescriptions
        self.pictureWork = pictureWork
        self.pending = pending
        self.starting = starting
        self.currentlyConfigured = currentlyConfigured
        self.busy = busy
        self.outcome = outcome
        self.onPick = onPick
        self.onPickDescriber = onPickDescriber
        self.onClear = onClear
        self.onSaveBehavior = onSaveBehavior
        self.onInstall = onInstall
        self.onCancelDownload = onCancelDownload
        self.onUninstall = onUninstall
        self.onAddBackend = onAddBackend
        self.onLoadRecent = onLoadRecent
    }

    #if DEBUG
    /// Preview/snapshot seam: seed the provider page on screen, its search text, and the models used before.
    init(
        cap: CapabilityMeta,
        overview: ModelsOverview,
        system: SystemInfo? = nil,
        imageSearch: ImageSearchStatus? = nil,
        imageDescriptions: ImageCaptionsStatus? = nil,
        pictureWork: PictureWork? = nil,
        pending: ModelPending? = nil,
        starting: Bool = false,
        currentlyConfigured: Bool,
        outcome: ActionOutcome? = nil,
        previewSelectedBackend: String?,
        previewSearch: String = "",
        previewRecent: [RecentModelEntry] = [],
        previewSearchOption: ModelManagement.PickerOption? = nil
    ) {
        self.init(
            cap: cap,
            overview: overview,
            system: system,
            imageSearch: imageSearch,
            imageDescriptions: imageDescriptions,
            pictureWork: pictureWork,
            pending: pending,
            starting: starting,
            currentlyConfigured: currentlyConfigured,
            outcome: outcome
        )
        _path = State(initialValue: previewSelectedBackend.map { [$0] } ?? [])
        _recent = State(initialValue: previewRecent)
        initialSearch = previewSearch
        _searchOption = State(initialValue: previewSearchOption)
    }
    #endif

    private var backends: [ModelManagement.PickerBackend] {
        ModelManagement.pickerBackends(capabilityRole: cap.role, overview: overview)
    }

    private var nativeRuntimes: [NativeRuntimeStatus] {
        ModelManagement.nativeRuntimes(capabilityRole: cap.role, overview: overview)
    }

    var body: some View {
        NavigationStack(path: $path) {
            Form {
                Section { Text(cap.localizedDescription).font(.subheadline).foregroundStyle(Theme.textSecondary).pageHeaderRow() }
                if let shown = addFailure ?? outcome { Section { GroupedOutcome(shown) }.groupedRows() }
                inUse
                if PictureModelSections.shows(role: cap.role, imageSearch: searching, descriptions: describing) {
                    PictureModelSections(
                        role: cap.role, imageSearch: searching, descriptions: imageDescriptions, work: pictureWork, pending: pending
                    )
                } else if let pending, pending.headline != nil {
                    let assignment = overview.inference.assignments[cap.role]
                    Section { ModelPendingRows(pending: pending, saysItContinues: assignment?.saysWhatToDo == true) }.groupedRows()
                }
                recentlyUsed
                providers
                clear
                if cap.role == ImageSearchProgressRows.role, let pictureWork { PictureCopiesSection(work: pictureWork) }
                olderPictures
            }
            .groupedPage()
            .navigationTitle(cap.localizedTitle)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { done }
            .navigationDestination(for: String.self) { id in
                page(id).toolbar { done }
            }
            .sheet(isPresented: $showAddSheet) {
                AddBackendSheet(presets: overview.presets, onAdd: add).omnesisColorScheme()
            }
            .sheet(item: $describerOption) { option in
                DescribePicturesSheet(
                    option: option,
                    recipient: ModelManagement.imageCopiesRecipient(option, overview: overview),
                    existing: picturesToDescribe,
                    sources: pictureWork?.descriptions?.sources ?? [],
                    describesExisting: pictureWork?.descriptions?.describeExisting ?? true
                ) { describesExisting in
                    path = []
                    onPickDescriber(option, describesExisting)
                }
            }
            .task { await pictureWork?.follow() }
            .task(id: cap.role) {
                // Previews/snapshots seed `recent` directly; only fetch when empty.
                if recent.isEmpty { recent = await onLoadRecent(cap.role) }
            }
        }
        // On the stack: an alert of its first page never shows while a provider's page covers it.
        .modifier(RemoteImageModelConfirmation(
            option: $remoteImageOption,
            recipient: { ModelManagement.imageCopiesRecipient($0, overview: overview) ?? $0.detail },
            onConfirm: { apply($0) }
        ))
        .modifier(SearchModelConfirmation(option: $searchOption, question: searchQuestion, onConfirm: { apply($0) }))
        .tint(Theme.accent)
        .presentationDragIndicator(.visible)
    }

    private var done: some ToolbarContent {
        ToolbarItem(placement: .confirmationAction) {
            Button(String(localized: "Done")) { dismiss() }
        }
    }

    @ViewBuilder
    private func page(_ id: String) -> some View {
        if let runtime = nativeRuntimes.first(where: { $0.id == id }) {
            NativeRuntimePage(runtime: runtime, busy: busy) { pickAndReturn(ModelManagement.nativeOption(runtime)) }
        } else if let backend = backends.first(where: { $0.providerId == id }) {
            ModelProviderPage(
                cap: cap,
                overview: overview,
                system: system,
                backend: backend,
                busy: busy,
                outcome: outcome,
                initialSearch: initialSearch,
                onPick: pickAndReturn,
                onInstall: onInstall,
                onCancelDownload: onCancelDownload,
                onUninstall: onUninstall
            )
        }
    }

    /// A model on the gateway's own machine with nothing to describe yet needs
    /// no answer.
    private func askAboutPictures(_ option: ModelManagement.PickerOption) {
        if picturesToDescribe > 0 || ModelManagement.imageCopiesRecipient(option, overview: overview) != nil {
            describerOption = option
        } else {
            path = []
            onPickDescriber(option, true)
        }
    }

    /// What was read for this page is newer than what the list was given.
    private var searching: ImageSearchStatus? {
        imageSearch.map { pictureWork?.search ?? $0 }
    }

    private var describing: ImageCaptionsStatus? {
        pictureWork?.descriptions ?? imageDescriptions
    }

    private var picturesToDescribe: Int {
        describing?.images ?? 0
    }

    private func pickAndReturn(_ option: ModelManagement.PickerOption) {
        if cap.role == PictureModelSections.describerRole {
            askAboutPictures(option)
            return
        }
        if cap.role == ImageSearchProgressRows.role,
           ModelManagement.imageCopiesRecipient(option, overview: overview) != nil {
            remoteImageOption = option
            return
        }
        if searchQuestion(option) != nil {
            searchOption = option
            return
        }
        apply(option)
    }

    private func searchQuestion(_ option: ModelManagement.PickerOption) -> ModelManagement.SearchModelQuestion? {
        ModelManagement.searchModelQuestion(
            option, capabilityRole: cap.role, currentlyConfigured: currentlyConfigured, overview: overview
        )
    }

    private func apply(_ option: ModelManagement.PickerOption) {
        path = []
        onPick(option)
    }

    private func add(_ backend: NewHttpBackend) {
        showAddSheet = false
        addFailure = nil
        Task {
            do {
                try await onAddBackend(backend)
            } catch {
                addFailure = ActionOutcome(text: "Add failed: \(deviceGatewayMessage(error))", failed: true)
            }
        }
    }
}

// MARK: - The groups

@available(iOS 17.0, *)
extension ModelPickerSheet {
    @ViewBuilder
    private var inUse: some View {
        let assignment = overview.inference.assignments[cap.role]
        let display = overview.assignmentDisplays[cap.role].flatMap { $0.configured ? $0 : nil }
        let behavior = ModelManagement.assignedBehavior(role: cap.role, overview: overview)
        if display != nil || behavior != nil {
            Section {
                AssignedModelRows(
                    behavior: behavior,
                    display: display,
                    source: cap.modelChoiceLabel(in: overview),
                    unavailable: assignment?.available == false || display?.available == false,
                    unavailableReason: assignment?.plainReason,
                    starting: starting && assignment?.kind != "unresolved",
                    onSave: onSaveBehavior
                )
                .id(behavior?.assignment ?? "")
                .disabled(busy)
            } header: {
                GroupHeading(String(localized: "In use"))
            }
            .groupedRows()
        } else if let reason = cap.unresolvedModelReason(in: overview) {
            if let saved = overview.modelSettings[cap.role]?.assignment {
                Section {
                    UnusableModelRow(assignment: saved, reason: reason)
                } header: {
                    GroupHeading(String(localized: "In use"))
                }
                .groupedRows()
            } else {
                Section { GatewaySettingsNote(text: reason, tint: Theme.warning) }.groupedRows()
            }
        }
    }

    /// Recent entries with a usable apply payload (incomplete ones are skipped
    /// rather than offered a dead row).
    private var usableRecent: [ModelManagement.PickerOption] {
        recent.compactMap { ModelManagement.recentPickerOption(capabilityRole: cap.role, entry: $0) }
    }

    @ViewBuilder
    private var recentlyUsed: some View {
        if !usableRecent.isEmpty {
            Section {
                ForEach(usableRecent) { option in
                    GroupedChoiceRow(
                        title: option.label,
                        caption: option.detail.isEmpty ? nil : option.detail,
                        selected: ModelManagement.isPicked(option, capabilityRole: cap.role, overview: overview),
                        shield: option.confidential ? .title : nil
                    ) { pickAndReturn(option) }
                }
                .disabled(busy)
            } header: {
                GroupHeading(String(localized: "Recently used"))
            }
            .groupedRows()
        }
    }

    private var providers: some View {
        Section {
            if backends.isEmpty, nativeRuntimes.isEmpty {
                GatewaySettingsNote(text: String(localized: "Nothing can do this yet. Add a backend, or install a local model."))
            }
            ForEach(nativeRuntimes) { runtime in
                NavigationLink(value: runtime.id) {
                    GroupedRow(
                        title: runtime.name,
                        caption: runtime.available
                            ? String(localized: "Built into the gateway's Mac")
                            : String(localized: "Needs setup"),
                        symbol: "laptopcomputer",
                        symbolColor: Theme.textPrimary
                    )
                }
            }
            ForEach(backends) { backend in
                NavigationLink(value: backend.providerId) {
                    GroupedRow(
                        title: backend.title,
                        caption: backend.url.flatMap { $0.isEmpty ? nil : ModelManagement.displayHost($0) }
                            ?? ModelManagement.modelCount(backend.optionCount),
                        logo: ModelManagement.logoProviderId(for: backend.providerId, overview: overview),
                        shield: backend.confidential ? .title : nil
                    )
                }
            }
            GroupedActionRow(title: String(localized: "Add backend"), symbol: "plus") { showAddSheet = true }.disabled(busy)
        } header: {
            GroupHeading(String(localized: "Providers"))
        }
        .groupedRows()
    }

    @ViewBuilder
    private var clear: some View {
        if currentlyConfigured {
            Section {
                GroupedActionRow(
                    title: cap.defaultsToAgent ? String(localized: "Use Agent model") : String(localized: "Clear assignment"),
                    destructive: !cap.defaultsToAgent,
                    action: onClear
                )
                .disabled(busy)
            } footer: {
                if cap.role == PictureModelSections.describerRole {
                    Text(PictureCopy.clearingKeeps).foregroundStyle(Theme.textSecondary)
                }
            }
            .groupedRows()
        }
    }

    @ViewBuilder
    private var olderPictures: some View {
        if let work = pictureWork, let older = work.older,
           PictureModelSections.offersOlderPictures(role: cap.role, descriptions: describing) {
            OlderPicturesSection(older: older, work: work, imageSearch: searching)
        }
    }
}

/// A choice that no longer names a model the gateway can use, as it was saved.
@available(iOS 17.0, *)
struct UnusableModelRow: View {
    let assignment: String
    let reason: String

    var body: some View {
        GroupedRow(
            title: assignment,
            value: String(localized: "Unavailable"),
            valueColor: Theme.warning,
            note: reason
        )
    }
}

#if DEBUG
@available(iOS 17.0, *)
#Preview("ModelPickerSheet — backend grid") {
    ModelPickerSheet(
        cap: ModelsPreviewData.capabilities.first { $0.role == "agent" }!,
        overview: ModelsPreviewData.overview(),
        system: ModelsPreviewData.systemInfo(),
        currentlyConfigured: true
    )
    .preferredColorScheme(.dark)
}

@available(iOS 17.0, *)
#Preview("ModelPickerSheet — model list") {
    ModelPickerSheet(
        cap: ModelsPreviewData.capabilities.first { $0.role == "agent" }!,
        overview: ModelsPreviewData.overview(),
        system: ModelsPreviewData.systemInfo(),
        currentlyConfigured: true,
        previewSelectedBackend: "vllm"
    )
    .preferredColorScheme(.dark)
}

@available(iOS 17.0, *)
#Preview("ModelPickerSheet — recently used") {
    ModelPickerSheet(
        cap: ModelsPreviewData.capabilities.first { $0.role == "agent" }!,
        overview: ModelsPreviewData.overview(),
        system: ModelsPreviewData.systemInfo(),
        currentlyConfigured: true,
        previewSelectedBackend: nil,
        previewRecent: ModelsPreviewData.recentEntries()
    )
    .preferredColorScheme(.dark)
}

@available(iOS 17.0, *)
#Preview("ModelPickerSheet — assigned without controls") {
    ModelPickerSheet(
        cap: ModelsPreviewData.capabilities.first { $0.role == "agent" }!,
        overview: ModelsPreviewData.overviewWithoutControls(),
        system: ModelsPreviewData.systemInfo(),
        currentlyConfigured: true,
        previewSelectedBackend: nil,
        previewRecent: ModelsPreviewData.recentEntries()
    )
    .preferredColorScheme(.dark)
}
#endif
#endif
