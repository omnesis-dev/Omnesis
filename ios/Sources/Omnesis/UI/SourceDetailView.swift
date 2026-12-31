// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// The rows of a source's page that act on it, each with its own progress and its own result.
enum SourceDetailAction {
    case sync, pause, resync, contentPass, hosts, remove
}

@available(iOS 17.0, *)
extension AppStore {
    var historyImports: HistoryImports {
        adminCoord.historyImports
    }
}

/// One source: how it is doing and what needs fixing, its items, then what can be done to it. Removing it is alone at
/// the end.
@available(iOS 17.0, *)
struct SourceDetailView: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss

    let sourceId: String
    @State private var showRemoveConfirm = false
    @State private var showResyncConfirm = false
    @State private var hostChange: HostChange?
    @State private var importing = false
    @State private var signingIn: SignInAgainGroup?
    @State private var reconnecting: DeviceRecord?
    @State private var admin: SourceAdminModel
    @State private var running: SourceDetailAction?
    @State private var outcomes: [SourceDetailAction: ActionOutcome]
    /// How the source was called when the person removed it here. Its page then confirms the removal.
    @State private var removedName: String?

    /// `admin` fills what the devices and the source's type declare without a request, and `outcomes` what actions
    /// left behind; previews and snapshots pass them, and `removedName` for a source removed from its page.
    init(
        sourceId: String,
        admin: SourceAdminModel? = nil,
        outcomes: [SourceDetailAction: ActionOutcome] = [:],
        removedName: String? = nil
    ) {
        self.sourceId = sourceId
        _admin = State(initialValue: admin ?? SourceAdminModel())
        _outcomes = State(initialValue: outcomes)
        _removedName = State(initialValue: removedName)
    }

    var body: some View {
        content
            .navigationTitle(sourceTitle)
            .navigationBarTitleDisplayMode(.inline)
            .sheet(isPresented: $showRemoveConfirm) {
                SourceDepartureConfirmation(sourceName: sourceTitle, wholeSource: true) {
                    // Taken now: the source leaves the store before the request returns.
                    removedName = sourceTitle
                    Task {
                        await run(.remove) {
                            try await store.removeSource(sourceId: sourceId)
                            return nil
                        }
                        if outcomes[.remove]?.failed == true, source != nil { removedName = nil }
                    }
                }
            }
            .sourceResyncConfirmation(isPresented: $showResyncConfirm, prompt: resyncPrompt) { request in
                Task {
                    await run(.resync) {
                        let answer = try await store.resync(sourceId: sourceId, request)
                        // The pass over what was asked for is under way.
                        if store.imageUnderstandingEnabled { await store.refreshSources() }
                        return answer.map { ActionOutcome(text: sourceActionNote($0, names: deviceNames)) }
                    }
                }
            }
            .sheet(item: $hostChange) { change in
                if let adminOptions {
                    HostChangeSheet(change: change, sourceName: sourceTitle, options: adminOptions) { device in
                        Task { await run(.hosts) { try await changeHost(change, to: device) } }
                    }
                }
            }
            .sheet(isPresented: $importing) {
                if let spec = adminOptions?.historyImport { importSheet(spec) }
            }
            .signInAgainSheet($signingIn)
            .reconnectSheet($reconnecting)
            .task(id: sourceId) { await loadAdmin() }
            .onChange(of: reconnecting) { _, now in
                if now == nil { Task { await loadAdmin() } }
            }
            // Nothing announces how far a pass gets.
            .task(id: source?.contentPasses.contains { $0.state.underway }) {
                while source?.contentPasses.contains(where: \.state.underway) == true {
                    try? await Task.sleep(for: .seconds(5))
                    guard !Task.isCancelled else { return }
                    await store.refreshSources()
                }
            }
            .omnesisColorScheme()
    }

    @ViewBuilder
    private var content: some View {
        if let source {
            Form {
                SourceDetailHeader(source: source)
                SourceProblemSection(
                    source: source,
                    onSignIn: problemSignIn(source).map { group in { signingIn = group } },
                    onReconnect: { reconnecting = $0 }
                )
                .groupedRows()
                if !source.archived {
                    SourceContentPassSection(
                        source: source,
                        name: sourceTitle,
                        busy: running != nil,
                        outcome: outcomes[.contentPass],
                        onStop: { content in contentPass { try await $0.stopContentPass(sourceId: sourceId, content: content) } },
                        onRetry: { content in contentPass { try await $0.resyncSource(sourceId: sourceId, content: content) } }
                    )
                }
                everyday(source)
                if !store.isInternalSource(source.id) {
                    // Data nothing reads any more has nothing to change, and an empty section still takes its space.
                    if !source.archived { occasional(source) }
                    devices(source)
                }
                Section {
                    if setup.next == .account { setupLink(NextSetup.account.label, symbol: "plus") }
                    NavigationLink { SourceAboutView(source: source) } label: {
                        GroupedRow(title: SourceDetailCopy.about, symbol: "info.circle")
                    }
                }
                .groupedRows()
                if !store.isInternalSource(source.id) { removal }
            }
            .groupedPage()
            .disabled(running == .remove)
        } else if let removedName {
            ContentUnavailableView {
                Label {
                    Text(SourceDetailCopy.removed(removedName))
                } icon: {
                    Image(systemName: "checkmark.circle").foregroundStyle(Theme.success)
                }
            } description: {
                Text(SourceDetailCopy.removedBody)
            } actions: {
                Button(SourceDetailCopy.backToSources) { dismiss() }
                    .tint(Theme.accent)
                    .accessibilityIdentifier("source.removed.back")
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Theme.bgPrimary.ignoresSafeArea())
        } else {
            ContentUnavailableView(SourceDetailCopy.gone, systemImage: "square.grid.2x2")
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(Theme.bgPrimary.ignoresSafeArea())
        }
    }

    private func everyday(_ source: SourceRecord) -> some View {
        Section {
            if !store.isInternalSource(source.id), !source.archived, adminOptions?.canSync != false {
                GroupedActionRow(
                    title: SourceDetailCopy.syncNow, symbol: "arrow.triangle.2.circlepath", running: running == .sync
                ) {
                    Task {
                        await run(.sync) {
                            let answer = try await SourceActionAnswer.sync(store.triggerSync(sourceId: source.id))
                            return ActionOutcome(
                                text: sourceActionNote(answer, names: deviceNames), failed: answer.failedSomewhere
                            )
                        }
                    }
                }
                .disabled(!source.enabled || isBusy(but: .sync))
            }
            NavigationLink { SourceRecentDocumentsView(sourceId: source.id) } label: {
                GroupedRow(title: SourceDetailCopy.recentItems, symbol: "doc.text")
            }
        } footer: {
            outcome(.sync)
        }
        .groupedRows()
    }

    private func occasional(_ source: SourceRecord) -> some View {
        Section {
            if let adminOptions, adminOptions.capturesPages {
                NavigationLink { WebCaptureSettingsScreen(sourceId: sourceId) } label: {
                    GroupedRow(title: SourceAdminCopy.captureMenu, symbol: "globe")
                }
            }
            SourceSettingsLink(source: source)
            if setup.coversSettings { setupLink(SourceDetailCopy.settings, symbol: "slider.horizontal.3") }
            pauseRow(source)
            if problemSignIn(source) == nil, admin.hasSignIn(source.type), let group = store.signInBehind(source) {
                GroupedActionRow(title: AddSourceCopy.signInAgain, symbol: "person.badge.key") { signingIn = group }
                    .disabled(isBusy())
            }
            if resyncOffer != .unavailable {
                GroupedActionRow(
                    title: SourceDetailCopy.resync, symbol: "arrow.counterclockwise", running: running == .resync
                ) { showResyncConfirm = true }
                    .disabled(isBusy(but: .resync))
            }
            if adminOptions?.historyImport != nil {
                let model = store.historyImports.model(for: sourceId)
                GroupedActionRow(
                    title: SourceAdminCopy.importMenu,
                    symbol: "clock.arrow.circlepath",
                    value: model.phase.isRunning ? SourceDetailCopy.importing : nil
                ) {
                    model.reset()
                    importing = true
                }
            }
        } footer: {
            outcome(.pause)
            outcome(.resync)
        }
        .groupedRows()
    }

    private func pauseRow(_ source: SourceRecord) -> some View {
        GroupedActionRow(
            title: source.enabled ? SourceDetailCopy.pause : SourceDetailCopy.resume,
            caption: source.enabled ? SourceDetailCopy.pauseCaption : nil,
            symbol: source.enabled ? "pause.circle" : "play.circle",
            running: running == .pause
        ) {
            Task {
                await run(.pause) {
                    try await store.setEnabled(sourceId: source.id, enabled: !source.enabled)
                    return nil
                }
            }
        }
        .disabled(isBusy(but: .pause))
    }

    /// The devices that read the source and what each is doing, with what changes them.
    @ViewBuilder
    private func devices(_ source: SourceRecord) -> some View {
        let entries = store.hostNoticeEntries(for: source)
        let changes = (adminOptions?.hostChanges ?? []).filter { $0 != .join || !setup.coversJoin }
        let addsDevice = setup.next == .device
        if !changes.isEmpty || addsDevice || entries.count > 1 {
            Section {
                ForEach(entries) { entry in
                    SourceHostRow(source: source, entry: entry, device: admin.devices.first { $0.id == entry.id })
                }
                if addsDevice { setupLink(NextSetup.device.label) }
                ForEach(changes) { change in
                    GroupedActionRow(title: change.menuTitle) { hostChange = change }.disabled(isBusy())
                }
            } header: {
                HStack {
                    Text(source.archived ? SourceDetailCopy.dataFrom : SourceDetailCopy.devices)
                    if running == .hosts { ProgressView().controlSize(.small) }
                }
            } footer: {
                outcome(.hosts)
            }
            .textCase(nil)
            .groupedRows()
        }
    }

    /// Opens the setup of this source's type.
    @ViewBuilder
    private func setupLink(_ title: String, symbol: String? = nil) -> some View {
        if let catalogue = admin.catalogue {
            NavigationLink { SourceSetupView(type: sourceType, catalogue: catalogue) } label: {
                GroupedRow(title: title, symbol: symbol)
            }
        }
    }

    private var removal: some View {
        Section {
            GroupedActionRow(
                title: SourceDetailCopy.remove, symbol: "trash", destructive: true, running: running == .remove
            ) { showRemoveConfirm = true }
                .disabled(isBusy(but: .remove))
        } footer: {
            if outcomes[.remove] != nil { outcome(.remove) } else { Text(SourceDetailCopy.removeFooter) }
        }
        .groupedRows()
    }

    @ViewBuilder
    private func outcome(_ action: SourceDetailAction) -> some View {
        if let outcome = outcomes[action] { GroupedOutcome(outcome) }
    }

    private func importSheet(_ spec: HistoryImportSpec) -> some View {
        let model = store.historyImports.model(for: sourceId)
        return HistoryImportSheet(
            spec: spec,
            device: adminOptions?.members.first?.name ?? SourceAdminCopy.theDevice,
            phase: model.phase,
            onStart: { values in
                guard let client = store.admin else { return }
                model.start(values, gateway: .init(sourceId: sourceId, client: client))
            },
            onCancelImport: {
                guard let client = store.admin else { return }
                Task { await model.cancel(gateway: .init(sourceId: sourceId, client: client)) }
            }
        )
    }
}

@available(iOS 17.0, *)
extension SourceDetailView {
    private var source: SourceRecord? {
        store.sources.first { $0.id == sourceId }
            ?? (store.isInternalSource(sourceId) ? store.internalSourceRecord(for: sourceId) : nil)
    }

    private var sourceType: String {
        source?.type ?? sourceTypeFromId(sourceId)
    }

    private var sourceTitle: String {
        if source == nil, let removedName { return removedName }
        return store.sourceLabel(forSourceId: sourceId) ?? store.sourceDisplayName(forType: sourceType)
    }

    private var adminOptions: SourceAdminOptions? {
        guard !store.isInternalSource(sourceId), let source else { return nil }
        return SourceAdminOptions(
            source: source,
            descriptor: admin.descriptor,
            devices: admin.devices,
            thisDeviceId: store.pairing?.deviceId
        )
    }

    /// What the setup of its type does for it; nothing until the catalogue is read.
    private var setup: SourcePageSetup {
        guard let source, !store.isInternalSource(sourceId) else { return SourcePageSetup() }
        return admin.catalogue?.pageSetup(
            type: source.type,
            canMove: adminOptions?.hostChanges.contains(.move) == true,
            hasSettings: store.offersSettings(of: source)
        ) ?? SourcePageSetup()
    }

    private var deviceNames: [String: String] {
        store.deviceNamesById.merging(admin.deviceNames) { _, latest in latest }
    }

    /// The sign-in to renew before the source can sync again.
    private func problemSignIn(_ source: SourceRecord) -> SignInAgainGroup? {
        store.sourceAttention.needsSignIn(source.id) ? store.signInBehind(source) : nil
    }

    /// What Resync can do for this source on the paired gateway.
    private var resyncOffer: SourceResyncOffer {
        SourceResyncOffer(resyncModes: source?.resyncModes)
    }

    private var resyncPrompt: SourceResyncPrompt {
        SourceResyncPrompt(
            offer: resyncOffer,
            sourceName: sourceTitle,
            brainNote: sourceResyncBrainNote(status: store.statusSnapshot),
            contents: source?.resyncContents ?? [],
            members: ResyncMembers(devices: adminOptions?.members ?? [], modes: adminOptions?.memberModes ?? [])
        )
    }

    /// One action runs at a time; the row of the running one shows it.
    private func isBusy(but action: SourceDetailAction? = nil) -> Bool {
        running != nil && running != action
    }

    private func contentPass(_ request: @escaping (AdminClient) async throws -> Void) {
        Task {
            await run(.contentPass) {
                guard let client = store.admin else { throw GatewayClient.Error.invalidResponse }
                try await request(client)
                await store.refreshSources()
                return nil
            }
        }
    }

    /// Reads the devices, and what the source's type declares.
    private func loadAdmin() async {
        guard let client = store.admin, !store.isInternalSource(sourceId) else { return }
        await admin.load(sourceType: sourceType, client: client)
    }

    private func changeHost(_ change: HostChange, to device: DeviceChoice) async throws -> ActionOutcome? {
        guard let client = store.admin else { throw GatewayClient.Error.invalidResponse }
        let note = try await admin.change(change, sourceId: sourceId, sourceName: sourceTitle, device: device, client: client)
        await store.refreshSources()
        await admin.load(sourceType: sourceType, client: client)
        return note.map { ActionOutcome(text: $0) }
    }

    /// Runs `body` as `action`, and leaves what it says, or why it failed, beside that action.
    private func run(_ action: SourceDetailAction, _ body: @escaping () async throws -> ActionOutcome?) async {
        running = action
        outcomes = [:]
        defer { running = nil }
        do {
            outcomes[action] = try await body()
        } catch {
            outcomes[action] = ActionOutcome(text: gatewayActionError(error), failed: true)
        }
    }
}

extension HostChange {
    var menuTitle: String {
        switch self {
        case .join: SourceAdminCopy.joinMenu
        case .detach: SourceAdminCopy.detachMenu
        case .move: SourceAdminCopy.moveMenu
        }
    }
}

#if DEBUG
@available(iOS 17.0, *)
@MainActor
private func detailPreview(_ source: SourceRecord) -> some View {
    NavigationStack { SourceDetailView(sourceId: source.id) }
        .environment(AppStore.preview(
            sources: PreviewMocks.sources,
            statusesBySource: PreviewMocks.syncStatuses,
            deviceNames: PreviewMocks.deviceNames,
            indexStats: PreviewMocks.indexStats
        ))
}

@available(iOS 17.0, *)
#Preview("Source detail — synced") { detailPreview(PreviewMocks.sourceAppleNotes) }

@available(iOS 17.0, *)
#Preview("Source detail — several devices") { detailPreview(PreviewMocks.sourceAppleHealth) }

@available(iOS 17.0, *)
#Preview("Source detail — syncing") { detailPreview(PreviewMocks.sourceGmail) }

@available(iOS 17.0, *)
#Preview("Source detail — notices beside each member device") { detailPreview(PreviewMocks.sourceSharedVault) }

@available(iOS 17.0, *)
#Preview("Source detail — error") { detailPreview(PreviewMocks.sourceWhatsApp) }
#endif
#endif
