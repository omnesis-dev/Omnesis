// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Omnesis
import SwiftUI

/// Opens one source's page with a settings flow bound to the current library connection.
struct DesktopSourceDetailDestination: View {
    @Environment(DesktopStore.self) private var store
    let source: DesktopSource
    var focusDeviceId: String?
    var health: DesktopSourceHealthMonitor?
    var live: DesktopSourcesLive?

    var body: some View {
        if let api = store.api, let descriptor = store.descriptors.first(where: { $0.id == source.type }) {
            DesktopSourceSettingsView(
                flow: DesktopSourceSettingsFlow(source: source, descriptor: descriptor, api: api, focusDeviceId: focusDeviceId),
                health: health,
                live: live
            ).id(ObjectIdentifier(api))
        } else {
            DesktopPage(title: "Source") { DesktopLoadingRows(count: 3) }
        }
    }
}

/// One source: what it is, whether it needs the person, what it holds, its settings, the
/// computers collecting it and what can be done with it.
struct DesktopSourceSettingsView: View {
    @Environment(DesktopStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @Environment(\.desktopLibraryNavigator) private var navigator
    @State var flow: DesktopSourceSettingsFlow
    var health: DesktopSourceHealthMonitor?
    var live: DesktopSourcesLive?
    @State private var confirmRemoval = false
    @State private var confirmDetach = false
    @State private var resyncing = false
    @State private var movingHost: DesktopDescriptor.Host?
    @State private var repairing: DesktopSourceRepair?
    @State private var recent: [RecentDocument] = []
    @State private var actionError: String?

    private var source: DesktopSource? {
        flow.lifecycle ?? store.sources.first(where: { $0.id == flow.sourceId }) ?? flow.snapshot?.source
    }

    private var name: String {
        flow.descriptor.name
    }

    private var status: DesktopSourceStatus? {
        source.flatMap { DesktopSourceStatus.make(source: $0, health: health?.statuses[$0.id], devices: devices) }
    }

    private var devices: [DesktopDevice] {
        flow.devices.isEmpty ? store.devices : flow.devices
    }

    private var localId: String? {
        flow.api.connection.collectorDeviceId
    }

    var body: some View {
        DesktopPage(
            title: name,
            subtitle: source.flatMap { DesktopSourceText.account($0, descriptor: flow.descriptor) } ?? flow.descriptor.description,
            icon: AnyView(DesktopIdentityIcon(art: flow.descriptor.art, size: 40)),
            width: DesktopDesignTokens.Layout.formWidth + 120
        ) {
            if let status, !flow.removalRequested { DesktopStatusBadge(kind: status.kind, label: status.label) }
        } content: {
            content
        }
        .disabled(store.api !== flow.api)
        .task {
            let context = store.apiContext
            flow.isCurrentAPI = { [weak owner = store, weak api = flow.api, weak context] in
                api != nil && owner?.api === api && context?.isCurrent == true
            }
            await keepLoaded()
        }
        .task(id: flow.sourceId) { await loadRecent() }
        .onChange(of: store.api.map(ObjectIdentifier.init)) {
            if store.api !== flow.api { flow.cancelPresentation()
                dismiss()
            }
        }
        .onDisappear { flow.cancelPresentation() }
        .confirmationDialog("Remove \(name)?", isPresented: $confirmRemoval) {
            Button("Remove", role: .destructive) { Task { await flow.removeSource()
                await store.refresh(reportFailure: false)
            } }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Omnesis stops collecting it and deletes what it collected, on every computer. Your original accounts and files are not touched.")
        }
        .confirmationDialog("Read \(name) again?", isPresented: $resyncing, presenting: source) { source in
            DesktopSourceResyncButtons(source: source, name: name) { mode in run { scope in try await scope.perform { try await $0.admin.resyncSource(sourceId: source.id, mode: mode) } } }
        } message: { source in
            Text(DesktopSourceResyncButtons.message(source: source, name: name))
        }
        .confirmationDialog("Stop collecting on \(deviceName(flow.selectedDeviceId))?", isPresented: $confirmDetach) {
            Button("Disconnect", role: .destructive) { Task { await flow.detachSelectedDevice()
                await store.refresh(reportFailure: false)
            } }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text(source?.multiDeviceMode == "partitioned"
                ? "What this computer contributed is deleted. The other computers keep collecting. Your originals are not touched."
                : "What it already collected stays in your library. The other computers keep collecting.")
        }
        .desktopPage(item: $movingHost, onDismiss: { Task { await flow.load() } }) { host in
            if let source = flow.snapshot?.source {
                SourceSetupView(flow: DesktopSourceFlow(descriptor: flow.descriptor, api: flow.api, hostId: host.id, movingSource: source))
                    .environment(store)
            }
        }
        .desktopPage(item: $repairing) { repair in
            SourceSetupView(flow: DesktopSourceFlow(
                descriptor: flow.descriptor, api: flow.api, accountId: repair.source.accountId,
                hostId: repair.deviceId, repairSourceId: repair.source.id
            )).environment(store)
        }
    }

    // MARK: - Content

    @ViewBuilder private var content: some View {
        if flow.removalComplete {
            DesktopStatusCard(
                kind: .ready,
                title: "\(name) is removed",
                message: "What Omnesis collected is deleted. Your originals are where they were."
            ) {
                Button("Done") { dismiss() }.buttonStyle(DesktopButtonStyle(primary: true)).keyboardShortcut(.defaultAction)
            }.accessibilityIdentifier("source-settings-removed")
        } else if flow.removalRequested {
            DesktopStatusCard(
                kind: .working,
                title: "Removing \(name)…",
                message: flow.removalStatus ?? "Omnesis is deleting what it collected. You can leave this page; removal continues."
            ).accessibilityIdentifier("source-settings-removing")
        } else if let source {
            hero(source)
            stats(source)
            if let actionError {
                DesktopStatusCard(kind: .failed, title: "That didn’t work", message: actionError)
                    .accessibilityIdentifier("source-settings-error")
            } else if let error = flow.error, flow.snapshot != nil {
                DesktopStatusCard(kind: .failed, title: "That didn’t work", message: error)
                    .accessibilityIdentifier("source-settings-error")
            }
            if let message = flow.message {
                Label(message, systemImage: "checkmark.circle").font(DesktopDesignTokens.Typography.secondary)
                    .foregroundStyle(DesktopTheme.secondary).accessibilityIdentifier("source-settings-message")
            }
            DesktopSection(title: "Collection") {
                DesktopSourceHealthView(
                    source: source,
                    status: health?.statuses[source.id],
                    current: health != nil,
                    devices: devices,
                    canSignIn: true,
                    localId: localId,
                    reviewAccess: { reviewAccess(source, device: $0) },
                    signIn: { repairing = DesktopSourceRepair(source: source, deviceId: $0) }
                )
            }
            if !recent.isEmpty { recentItems }
            if flow.snapshot == nil {
                DesktopLoadingRows(count: 2).accessibilityIdentifier("source-settings-loading")
            } else {
                settings(source)
                if source.hasSettings != false {
                    DesktopSourceSettingsEditorView(editor: flow.omnesisSettings, disabled: flow.busy) { await flow.reloadKeepingEdits() }
                        .task(id: flow.sourceId) { await flow.omnesisSettings.load() }
                }
                computers(source)
            }
            manage(source)
        } else {
            DesktopLoadingRows(count: 3).accessibilityIdentifier("source-settings-loading")
        }
    }

    /// The one thing the person must do, when there is one.
    @ViewBuilder private func hero(_ source: DesktopSource) -> some View {
        let icon = AnyView(DesktopIdentityIcon(art: flow.descriptor.art, size: 28))
        switch status?.problem {
        case .access(let device):
            DesktopStatusCard(
                kind: .attention,
                title: "Omnesis needs permission to read \(name)",
                message: "Collection is stopped until you allow it. It resumes by itself.",
                icon: icon
            ) {
                Button("Give access") { reviewAccess(source, device: device) }.buttonStyle(DesktopButtonStyle(primary: true))
                    .accessibilityIdentifier("source-settings-fix")
            }
        case .signIn(let device):
            DesktopStatusCard(kind: .attention, title: "Sign in to \(name) again", message: "Omnesis can’t collect until you do.", icon: icon) {
                Button("Sign in again") { repairing = DesktopSourceRepair(source: source, deviceId: device) }
                    .buttonStyle(DesktopButtonStyle(primary: true)).accessibilityIdentifier("source-settings-fix")
            }
        case .failed:
            // Omnesis retries a background failure itself; Collect now under Manage stays available.
            DesktopStatusCard(
                kind: .failed,
                title: "\(name) stopped collecting",
                message: health?.statuses[source.id]?.displayNotices.first?.title ?? "Omnesis keeps trying on its own.",
                icon: icon
            )
        case nil:
            if policy(source).historical {
                DesktopStatusCard(
                    kind: .off,
                    title: "History only",
                    message: "No computer collects \(name) any more. What it collected stays searchable.",
                    icon: icon
                )
            } else if !source.enabled {
                DesktopStatusCard(kind: .paused, title: "\(name) is paused", message: "What it collected stays searchable.", icon: icon) {
                    Button("Resume") { Task { await setEnabled(true) } }.buttonStyle(DesktopButtonStyle(primary: true))
                        .disabled(flow.busy || !policy(source).canResume).accessibilityIdentifier("source-settings-resume")
                }
            }
        }
    }

    private func stats(_ source: DesktopSource) -> some View {
        let count = live?.counts.items[source.id]
        let last = health?.statuses[source.id]?.lastSyncDate ?? live?.counts.latestActivity[source.id]
        let members = policy(source).members
        let computer = members.count > 1 ? "\(members.count) computers"
            : members.first.map { DesktopSourceText.computer($0, devices: devices, localId: localId, hosts: flow.descriptor.devices ?? []) }
            ?? "None"
        return HStack(spacing: DesktopDesignTokens.Space.medium) {
            stat(Self.capitalized(flow.descriptor.unitName ?? "items"), count.map { $0.formatted() } ?? "—")
            stat("Last collected", last.map { Self.capitalized(DesktopSourceText.relative($0)) } ?? "—")
            stat("Collected on", computer)
        }.accessibilityIdentifier("source-settings-stats")
    }

    static func capitalized(_ text: String) -> String {
        text.prefix(1).uppercased() + text.dropFirst()
    }

    private func stat(_ label: String, _ value: String) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(label).font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary)
            Text(value).font(DesktopDesignTokens.Typography.section).lineLimit(1).minimumScaleFactor(0.8)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(DesktopDesignTokens.Space.regular)
        .background(DesktopTheme.elevated, in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large))
        .overlay(RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large).strokeBorder(DesktopTheme.border))
        .accessibilityElement(children: .combine)
    }

    private var recentItems: some View {
        DesktopSection(title: "Recently collected") {
            DesktopRowList(items: recent) { document in
                DesktopListRow(
                    title: document.title.isEmpty ? "Untitled" : document.title,
                    detail: DesktopSourceText.date(document.sourceUpdatedAt ?? document.sourceCreatedAt).map { DesktopSourceText.relative($0) },
                    action: { navigator?.open(.document(DesktopDocumentSelection(id: document.id, title: document.title, originalURL: nil))) }
                ).accessibilityIdentifier("source-recent-\(document.id)")
            }
        }
    }

    // MARK: - Settings and computers

    @ViewBuilder private func settings(_ source: DesktopSource) -> some View {
        if !flow.sharedParams.isEmpty {
            DesktopSection(title: "What to collect") {
                SourceFieldGroup {
                    ForEach(flow.sharedParams) { param in
                        SourceParameterField(param: param, value: sharedBinding(param.name), allowsFilePicker: isLocalSelectedDevice && flow.canEditSelectedHost)
                            .disabled(flow.busy || !flow.canEditSelectedHost)
                    }
                    HStack {
                        Spacer()
                        Button("Save") { Task { await flow.saveShared()
                            await reloadOmnesisSettings()
                        } }.buttonStyle(DesktopButtonStyle(primary: true))
                            .disabled(flow.busy || !flow.canEditSelectedHost).accessibilityIdentifier("source-settings-save-shared")
                    }
                }
            }
        }
    }

    @ViewBuilder private func computers(_ source: DesktopSource) -> some View {
        let moveTargets = source.multiDeviceMode == "exclusive" ? (flow.descriptor.devices ?? []).filter { $0.id != source.deviceId } : []
        // One computer with nothing to set or move is already named in the stats row.
        if flow.memberIds.count != 1 || !flow.localParams.isEmpty || !moveTargets.isEmpty {
            DesktopSection(title: flow.memberIds.count > 1 ? "Computers" : "Computer") {
                SourceFieldGroup {
                    if flow.memberIds.count > 1 {
                        Picker("Settings on", selection: Binding(get: { flow.selectedDeviceId }, set: { id in
                            Task { await flow.selectDevice(id) }
                        })) {
                            ForEach(flow.memberIds, id: \.self) { id in Text(deviceName(id)).tag(id) }
                        }
                        .fixedSize().accessibilityIdentifier("source-settings-computer").disabled(flow.busy)
                    } else if let only = flow.memberIds.first {
                        Label(deviceName(only), systemImage: "desktopcomputer").font(DesktopDesignTokens.Typography.body.weight(.medium))
                            .accessibilityIdentifier("source-settings-computer")
                    } else {
                        Text("No computer is collecting this source.").foregroundStyle(DesktopTheme.secondary)
                            .accessibilityIdentifier("source-settings-no-computers")
                    }
                    ForEach(flow.localParams) { param in
                        SourceParameterField(param: param, value: localBinding(param.name), allowsFilePicker: isLocalSelectedDevice && flow.canEditSelectedHost)
                            .disabled(flow.busy || !flow.canEditSelectedHost)
                    }
                    HStack(spacing: DesktopDesignTokens.Space.small) {
                        ForEach(moveTargets) { host in
                            Button("Move to \(host.name ?? "another computer")…") { movingHost = host }.disabled(flow.busy)
                                .accessibilityIdentifier("source-settings-move-\(host.id)")
                        }
                        if ["replicated", "partitioned", "handoff"].contains(source.multiDeviceMode ?? ""), flow.memberIds.count > 1 {
                            Button("Stop collecting on \(deviceName(flow.selectedDeviceId))…", role: .destructive) { confirmDetach = true }
                                .disabled(flow.busy)
                        }
                        Spacer()
                        if !flow.localParams.isEmpty {
                            Button("Save") { Task { await flow.saveLocal()
                                await reloadOmnesisSettings()
                            } }.buttonStyle(DesktopButtonStyle(primary: true))
                                .disabled(flow.busy || !flow.canEditSelectedHost).accessibilityIdentifier("source-settings-save-local")
                        }
                    }
                }
            }
        }
    }

    private func manage(_ source: DesktopSource) -> some View {
        let policy = policy(source)
        return DesktopSection(title: "Manage") {
            HStack(spacing: DesktopDesignTokens.Space.small) {
                Button("Collect now", systemImage: "arrow.clockwise") { collect(source) }
                    .disabled(flow.busy || !policy.canSync).accessibilityIdentifier("source-settings-collect")
                if source.enabled {
                    Button("Pause", systemImage: "pause") { Task { await setEnabled(false) } }
                        .disabled(flow.busy || flow.snapshot == nil).accessibilityIdentifier("source-settings-pause")
                }
                if !DesktopSourceResyncButtons.modes(source).isEmpty {
                    Button("Read everything again…", systemImage: "arrow.triangle.2.circlepath") { resyncing = true }
                        .disabled(flow.busy || policy.historical)
                }
                Spacer()
                Button("Remove…", systemImage: "trash", role: .destructive) { confirmRemoval = true }
                    .disabled(flow.busy || flow.snapshot == nil).accessibilityIdentifier("source-settings-remove")
            }
        }
    }

    // MARK: - Behaviour

    private func policy(_ source: DesktopSource) -> DesktopSourceActionPolicy {
        DesktopSourceActionPolicy(source: source, devices: devices)
    }

    /// Loads the source's settings, and keeps trying while they can't be read yet.
    private func keepLoaded() async {
        while !Task.isCancelled, flow.snapshot == nil, !flow.removalRequested {
            if !flow.busy { await flow.load() }
            if flow.snapshot != nil { return }
            do { try await Task.sleep(for: .seconds(5)) } catch { return }
        }
    }

    private func loadRecent() async {
        let api = flow.api
        let client = SearchClient(baseURL: api.connection.url, token: api.connection.token, session: api.session)
        guard let page = try? await client.recentItems(sourceId: flow.sourceId, limit: 5), !Task.isCancelled else { return }
        if case .documents(let documents) = page.content { recent = Array(documents.prefix(5)) }
    }

    private func setEnabled(_ enabled: Bool) async {
        actionError = nil
        await flow.setEnabled(enabled)
        await store.refresh(reportFailure: false)
    }

    private func collect(_ source: DesktopSource) {
        run { try await $0.mutateSourceCollection(source.id, sync: true) }
    }

    private func run(_ operation: @escaping @MainActor (DesktopAPIContext) async throws -> Void) {
        actionError = nil
        store.apiContext?.run { scope in
            do {
                try await operation(scope)
                await store.refresh(reportFailure: false)
            } catch {
                guard scope.isCurrent, !(error is CancellationError) else { return }
                actionError = DesktopSourceText.plain(error, fallback: DesktopSourceSettingsFlow.fallback)
            }
        }
    }

    private func reviewAccess(_ source: DesktopSource, device: String?) {
        let policy = policy(source)
        guard let target = device ?? (policy.members.count == 1 ? policy.members.first : nil), policy.canRepair(target) else { return }
        store.accessFocus = DesktopAccessTarget(
            descriptorId: source.type, deviceId: target, sourceId: source.id, accountId: source.accountId, params: [:]
        )
        store.presentAccess = true
    }

    /// The Omnesis settings share the source's stored values, so a save of its own settings moves their
    /// revision too.
    private func reloadOmnesisSettings() async {
        if flow.error == nil, source?.hasSettings != false { await flow.omnesisSettings.load() }
    }

    private var isLocalSelectedDevice: Bool {
        flow.selectedDeviceId == localId
    }

    private func deviceName(_ id: String) -> String {
        DesktopSourceText.computer(id, devices: devices, localId: localId, hosts: flow.descriptor.devices ?? [])
    }

    private func sharedBinding(_ name: String) -> Binding<String> {
        Binding(get: { flow.sharedValues[name] ?? "" }, set: { flow.sharedValues[name] = $0 })
    }

    private func localBinding(_ name: String) -> Binding<String> {
        Binding(get: { flow.localValues[name] ?? "" }, set: { flow.localValues[name] = $0 })
    }
}

/// Asks before moving an account's collection to another computer.
struct DesktopSourceMoveConfirmation: View {
    @Environment(DesktopStore.self) private var store
    let flow: DesktopSourceFlow
    let pending: DesktopSourceSettingsSnapshot

    var body: some View {
        DesktopPage(
            title: "Move \(flow.descriptor.name) to \(targetName)?",
            subtitle: DesktopSourceText.account(pending.source, descriptor: flow.descriptor),
            icon: AnyView(DesktopIdentityIcon(art: flow.descriptor.art, size: 40)),
            width: DesktopDesignTokens.Layout.formWidth
        ) {
            details
            HStack {
                Button("Keep it where it is", role: .cancel) { flow.pendingMove = nil }.disabled(flow.busy)
                    .accessibilityIdentifier("source-move-keep")
                Spacer()
                if flow.busy { ProgressView().controlSize(.small).accessibilityLabel("Moving") }
                Button("Move") { Task { await flow.confirmMove()
                    await store.refresh(reportFailure: false)
                } }
                .accessibilityLabel("Move account to \(targetName)")
                .accessibilityIdentifier("source-move-confirm")
                .buttonStyle(DesktopButtonStyle(primary: true)).disabled(flow.busy)
            }
        }
        .accessibilityIdentifier("source-move-title")
    }

    private var details: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.regular) {
            Text(pending.source.enabled
                ? "\(targetName) collects it from now on. What’s already in your library stays, and nothing changes on the other computer’s files or sign-ins."
                : "When you resume it, \(targetName) collects it. What’s already in your library stays.")
                .font(DesktopDesignTokens.Typography.body).fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("source-move-consequence")
            if !pending.source.enabled {
                DesktopStatusCard(kind: .paused, title: "It stays paused", message: "Moving it doesn’t resume it.")
                    .accessibilityIdentifier("source-move-paused")
            }
            if flow.needsAccess {
                DesktopCollectionAccessCard(
                    flow: flow.access,
                    requirements: flow.descriptor.permissionRequirements,
                    sourceName: flow.descriptor.name,
                    art: flow.descriptor.art,
                    computer: targetName,
                    local: flow.deviceId == flow.api.connection.collectorDeviceId,
                    proceed: { await flow.confirmMove() }
                )
            }
        }
        .accessibilityIdentifier("source-move-details")
    }

    private var targetName: String {
        DesktopSourceText.computer(flow.deviceId, devices: store.devices, localId: flow.api.connection.collectorDeviceId, hosts: flow.descriptor.devices ?? [])
    }
}
