// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Omnesis
import SwiftUI

/// Opens one source's page with a settings flow bound to the current library connection. The page
/// never waits for a collector to describe the source: a source no collector offers, such as one a
/// phone pushes, opens with the name and icon its device pushed and everything but collector settings.
struct DesktopSourceDetailDestination: View {
    @Environment(DesktopStore.self) private var store
    let source: DesktopSource
    var focusDeviceId: String?
    var health: DesktopSourceHealthMonitor?
    var live: DesktopSourcesLive?

    var body: some View {
        if let api = store.api {
            let descriptor = store.descriptors.first(where: { $0.id == source.type })
            DesktopSourceSettingsView(
                flow: DesktopSourceSettingsFlow(source: source, descriptor: descriptor, api: api, focusDeviceId: focusDeviceId),
                health: health,
                live: live
            )
            // A description that arrives later rebuilds the page with its collector settings.
            .id(DesktopSourceDetailKey(api: ObjectIdentifier(api), described: descriptor != nil))
        } else {
            let identity = store.sourceIdentity(source.id, sourceType: source.type)
            DesktopPage(title: identity.name, icon: AnyView(DesktopIdentityIcon(art: identity.art, size: 40))) {
                DesktopStatusCard(
                    kind: .off,
                    title: "Can’t reach your library right now",
                    message: "Omnesis keeps trying and shows this source when it’s back."
                )
            }
        }
    }
}

private struct DesktopSourceDetailKey: Hashable {
    let api: ObjectIdentifier
    let described: Bool
}

private struct DesktopRecentItemsKey: Equatable {
    let sourceId: String
    let count: Int?
    let activity: Date?
    let away: Bool
    let all: Bool
}

/// One source: what it is, whether it needs the person, what it holds, its settings, the
/// computers collecting it and what can be done with it.
struct DesktopSourceSettingsView: View {
    @Environment(DesktopStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.desktopLibraryNavigator) private var navigator
    @State var flow: DesktopSourceSettingsFlow
    var health: DesktopSourceHealthMonitor?
    var live: DesktopSourcesLive?
    @State private var confirmRemoval = false
    @State private var confirmDetach = false
    @State private var resyncing = false
    /// The one computer to read it again on; nil for all of them.
    @State private var resyncingMember: DesktopSourceResyncMember?
    @State private var contentPasses = DesktopContentPassesModel()
    @State private var movingHost: DesktopDescriptor.Host?
    @State private var repairing: DesktopSourceRepair?
    @State private var reconnecting: DesktopDeviceRow?
    /// A computer that has something to ask before it can collect this source too.
    @State private var joiningHost: DesktopDescriptor.Host?
    @State private var settingUp = false
    @State private var importing = false
    @State private var recent: [RecentDocument] = []
    @State private var allRecent = false
    /// Why the settings did not open. It stays while they are read again.
    @State private var openFailure: String?
    /// Confirmed actions (reading again, stopping on a computer, removing) and their phases.
    @StateObject private var confirmed = DesktopActionRunner()

    private var source: DesktopSource? {
        flow.lifecycle ?? store.sources.first(where: { $0.id == flow.sourceId }) ?? flow.snapshot?.source
    }

    private var identity: DesktopSourceIdentity {
        store.sourceIdentity(flow.sourceId, sourceType: flow.sourceType)
    }

    private var name: String {
        identity.name
    }

    private var offersSettings: Bool {
        flow.snapshot != nil && source?.hasSettings != false
    }

    private var report: DesktopSourceHealth? {
        health?.statuses[flow.sourceId]
    }

    private var status: DesktopSourceStatus? {
        source.flatMap { DesktopSourceStatus.make(source: $0, health: report, devices: devices) }
    }

    private var devices: [DesktopDevice] {
        flow.devices.isEmpty ? store.devices : flow.devices
    }

    private var hosts: [DesktopDescriptor.Host] {
        flow.descriptor?.devices ?? []
    }

    private var localId: String? {
        flow.api.connection.collectorDeviceId
    }

    var body: some View {
        DesktopPage(
            title: name,
            subtitle: source.flatMap { store.sourceAccount($0) } ?? flow.descriptor?.description,
            icon: AnyView(DesktopIdentityIcon(art: identity.art, size: 40)),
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
        .task(id: followsContentPasses) {
            if followsContentPasses { await contentPasses.follow(flow.sourceId, in: store) }
        }
        .task(id: recentItemsKey) {
            if !recentItemsKey.away { await loadRecent() }
        }
        // The section with these settings is empty until they are read, and an empty view starts no task.
        .task(id: offersSettings) {
            if offersSettings { await flow.omnesisSettings.load() }
        }
        .onChange(of: store.api.map(ObjectIdentifier.init)) {
            if store.api !== flow.api { flow.cancelPresentation()
                dismiss()
            }
        }
        .onDisappear { flow.cancelPresentation() }
        .confirmationDialog("Remove \(name)?", isPresented: $confirmRemoval) {
            Button("Remove", role: .destructive) { confirmed.run("remove") { try await flowAction { await flow.removeSource() } } }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text(
                "Omnesis stops collecting it and deletes what it collected, on every computer. Your original accounts and files are not touched."
            )
        }
        .asksToReadAgain(
            Binding(get: { resyncing ? source : nil }, set: { if $0 == nil { resyncing = false } }),
            on: resyncingMember, name: { _ in name }
        ) { source, choice in
            let member = resyncingMember?.id
            confirmed.run("resync") {
                try await library { context in
                    try await context.perform { try await choice.start(sourceId: source.id, on: member, admin: $0.admin) }
                }
            }
        }
        .confirmationDialog(
            "Stop collecting on \(DesktopSourceText.collectorInSentence(deviceName(flow.selectedDeviceId)))?",
            isPresented: $confirmDetach
        ) {
            Button("Stop Collecting", role: .destructive) {
                confirmed.run("detach") { try await flowAction { await flow.detachSelectedDevice() } }
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text(source.map(DesktopSourceText.stopping) ?? "")
        }
        .desktopPage(item: $movingHost, onDismiss: reloadAfterSetup) { host in
            if let source, let descriptor = flow.descriptor {
                SourceSetupView(flow: DesktopSourceFlow(descriptor: descriptor, api: flow.api, hostId: host.id, movingSource: source))
                    .environment(store)
            }
        }
        .desktopPage(item: $joiningHost, onDismiss: reloadAfterSetup) { host in
            if let descriptor = flow.descriptor {
                SourceSetupView(flow: DesktopSourceFlow(descriptor: descriptor, api: flow.api, hostId: host.id)).environment(store)
            }
        }
        .desktopPage(isPresented: $settingUp) {
            if let descriptor = flow.descriptor {
                SourceSetupView(flow: store.sourceDraft(descriptor, api: flow.api)).environment(store)
            }
        }
        .desktopPage(isPresented: $importing) {
            if let source, let descriptor = flow.descriptor, let spec = descriptor.historyImport {
                DesktopHistoryImportPage(source: source, descriptor: descriptor, spec: spec, api: flow.api).environment(store)
            }
        }
        .desktopPage(item: $reconnecting, onDismiss: reloadAfterSetup) { device in
            DesktopReconnectDeviceView(device: device).environment(store)
        }
        .desktopPage(item: $repairing) { repair in
            if let descriptor = flow.descriptor {
                SourceSetupView(flow: DesktopSourceFlow(
                    descriptor: descriptor, api: flow.api, accountId: repair.source.accountId,
                    hostId: repair.deviceId, repairSourceId: repair.source.id
                )).environment(store)
            }
        }
    }

    /// Back can reveal the source before the ownership refresh finishes. Tie the refresh to the
    /// issuing library so switching libraries cancels and joins it.
    private func reloadAfterSetup() {
        guard let context = store.apiContext, context.api === flow.api else { return }
        context.run { _ in await flow.load() }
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
            if store.imageUnderstanding, !contentPasses.open.isEmpty {
                DesktopSourceContentPasses(sourceId: source.id, name: name, model: contentPasses)
            }
            if let error = flow.error, flow.snapshot != nil {
                DesktopStatusCard(kind: .failed, title: "That didn’t work", message: error)
                    .accessibilityIdentifier("source-settings-error")
            }
            if let message = flow.message {
                Label(message, systemImage: "checkmark.circle").font(DesktopDesignTokens.Typography.secondary)
                    .foregroundStyle(DesktopTheme.secondary).accessibilityIdentifier("source-settings-message")
            }
            if showsCollection(source) {
                DesktopSection(title: "Collection") {
                    DesktopSourceHealthView(
                        source: source,
                        status: report,
                        current: health != nil,
                        devices: devices,
                        canSignIn: flow.descriptor != nil,
                        account: store.sourceAccount(source),
                        localId: localId,
                        reviewAccess: { reviewAccess(source, device: $0) },
                        signIn: { repairing = DesktopSourceRepair(source: source, deviceId: $0) }
                    )
                }
            }
            if !policy(source).historical { currency(source) }
            if !recent.isEmpty { recentItems }
            if flow.snapshot == nil, flow.awaitsReconnection {
                // The card above asks to reconnect the computer, and the settings open once it is back.
                computers(source)
            } else if flow.snapshot == nil, let openFailure {
                DesktopStatusCard(kind: .failed, title: "Omnesis couldn’t open these settings", message: openFailure) {
                    DesktopActionButton(title: "Try Again", workingTitle: "Opening…", primary: true) { await load() }
                }.accessibilityIdentifier("source-settings-unavailable")
                if flow.lifecycle != nil { computers(source) }
            } else if flow.snapshot == nil {
                DesktopLoadingRows(count: 2).accessibilityIdentifier("source-settings-loading")
            } else {
                settings(source)
                if offersSettings {
                    DesktopSourceSettingsEditorView(editor: flow.omnesisSettings, disabled: flow.busy) { await flow.reloadKeepingEdits() }
                }
                computers(source)
            }
            manage(source)
        } else if let error = flow.error {
            DesktopStatusCard(kind: .failed, title: "Omnesis couldn’t open this source", message: error) {
                DesktopActionButton(title: "Try Again", workingTitle: "Opening…", primary: true) { await flow.load() }
            }.accessibilityIdentifier("source-settings-error")
        } else {
            DesktopLoadingRows(count: 3).accessibilityIdentifier("source-settings-loading")
        }
    }

    /// The Collection box shows only what the header and the cards above don't already say: collection
    /// under way, each computer when several collect it, or notes about a source with no problem.
    private func showsCollection(_ source: DesktopSource) -> Bool {
        guard health != nil, let report else { return false }
        let reports = report.members?.isEmpty == false ? report.members ?? [] : [report]
        if status?.kind == .working || reports.count > 1 { return true }
        return status?.problem == nil && reports.contains { !$0.collectionNotes.isEmpty }
    }
}

// MARK: - What needs the person and what the source holds

extension DesktopSourceSettingsView {
    /// The one thing the person must do, when there is one, and what failed with its steps.
    @ViewBuilder private func hero(_ source: DesktopSource) -> some View {
        let icon = AnyView(DesktopIdentityIcon(art: identity.art, size: 28))
        let problem = DesktopSourceProblem.of(report, source: source)
        switch status?.problem {
        case .reconnect(let device):
            DesktopSourceReconnectCard(device: deviceName(device), name: name, icon: icon, identifier: "source-settings-fix") {
                store.reconnect(device) { reconnecting = $0 }
            }.accessibilityIdentifier("source-settings-problem")
        case .access(let device) where collects(device):
            DesktopStatusCard(
                kind: .attention,
                title: "Omnesis needs permission to read \(name)",
                message: "Collection is stopped until you allow it. It resumes by itself.",
                icon: icon
            ) {
                Button("Give Access") { reviewAccess(source, device: device) }.buttonStyle(DesktopButtonStyle(primary: true))
                    .accessibilityIdentifier("source-settings-fix")
            }
        case .signIn(let device) where flow.descriptor != nil:
            signInCard(source, on: device, expiring: false)
        case .expiring(let device):
            signInCard(source, on: device, expiring: true)
        case .some:
            // Omnesis retries a background failure itself; Collect now under Manage stays available. A
            // phone, or a computer the Mac can't reach, fixes it there: the steps say how.
            DesktopSourceProblemCard(
                problem: problem, device: problem?.deviceId.map(deviceName), name: name,
                icon: icon, attention: status?.kind == .attention, overview: false
            ) { EmptyView() }
                .accessibilityIdentifier("source-settings-problem")
        case nil:
            if policy(source).historical {
                DesktopStatusCard(
                    kind: .off,
                    title: "History only",
                    message: "No computer collects \(name) any more. What it collected stays searchable. "
                        + "To go on collecting, add it again on a computer that has it.",
                    icon: icon
                )
            } else if !source.enabled {
                DesktopStatusCard(kind: .paused, title: "\(name) is paused", message: pausedMessage(source), icon: icon) {
                    if policy(source).canResume {
                        DesktopActionButton(title: "Resume", workingTitle: "Resuming…", doneTitle: "Resumed", primary: true) {
                            try await flowAction { await flow.setEnabled(true) }
                        }.disabled(flow.busy).accessibilityIdentifier("source-settings-resume")
                    } else if let device = policy(source).disconnectedMembers.first {
                        Button("Reconnect") { store.reconnect(device) { reconnecting = $0 } }
                            .buttonStyle(DesktopButtonStyle(primary: true)).accessibilityIdentifier("source-settings-fix")
                    }
                }
            } else if report?.state == "unavailable" {
                let members = policy(source).members
                let collector = members.count == 1 ? DesktopSourceText.collectorInSentence(deviceName(
                    members[0]
                )) : "the devices collecting it"
                DesktopStatusCard(
                    kind: .off,
                    title: "Omnesis can’t reach \(collector)",
                    message: "Collection resumes by itself, and what it collected stays searchable.",
                    icon: icon
                ).accessibilityIdentifier("source-settings-offline")
            }
        }
    }

    private func signInCard(_ source: DesktopSource, on device: String, expiring: Bool) -> some View {
        DesktopSourceSignInCard(
            name: name, account: store.sourceAccount(source),
            computer: policy(source).members.count > 1 ? DesktopSourceText.inSentence(deviceName(device)) : nil, expiring: expiring,
            icon: AnyView(DesktopIdentityIcon(art: identity.art, size: 28)), identifier: "source-settings-fix",
            signIn: flow.descriptor == nil ? nil : { repairing = DesktopSourceRepair(source: source, deviceId: device) }
        )
    }

    private func pausedMessage(_ source: DesktopSource) -> String {
        let kept = "What it collected stays searchable."
        let policy = policy(source)
        guard !policy.canResume else { return kept }
        let device = (policy.disconnectedMembers.first ?? policy.members.first)
            .map { DesktopSourceText.collectorInSentence(deviceName($0)) } ?? "a computer"
        return "\(kept) Reconnect \(device) to resume it."
    }

    private func stats(_ source: DesktopSource) -> some View {
        let count = live?.counts.items[source.id]
        let last = report?.lastSyncDate ?? live?.counts.latestActivity[source.id]
        let members = policy(source).members
        let computer = members.count > 1 ? "\(members.count) devices"
            : members.first.map { DesktopSourceText.computer($0, devices: devices, localId: localId, hosts: hosts) } ?? "No computer"
        return HStack(spacing: DesktopDesignTokens.Space.medium) {
            stat(Self.capitalized(report?.unitName ?? identity.unitName ?? "items"), count.map { $0.formatted() } ?? "—")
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

    @ViewBuilder private func currency(_ source: DesktopSource) -> some View {
        let parts = DesktopSourceCurrencyView.parts(source: source, status: report, name: deviceName)
        if !parts.isEmpty {
            DesktopSourceCurrencyView(parts: parts) { decision, deviceId in
                try await library(fallback: "Your answer wasn’t saved. Try again.") { context in
                    try await context.decideWaiting(decision, sourceId: source.id, deviceId: deviceId)
                    await health?.refresh(api: flow.api)
                }
            }
        }
    }

    private var recentItems: some View {
        DesktopSection(title: "Recently collected") {
            DesktopRowList(items: allRecent ? recent : Array(recent.prefix(Self.fewRecent))) { document in
                DesktopListRow(
                    title: document.title.isEmpty ? "Untitled" : document.title,
                    detail: DesktopSourceText.date(document.sourceUpdatedAt ?? document.sourceCreatedAt)
                        .map { DesktopSourceText.relative($0) },
                    action: {
                        navigator?.open(.document(DesktopDocumentSelection(id: document.id, title: document.title, originalURL: nil)))
                    }
                ) {
                    DesktopPreviewThumbnail(preview: document.preview, context: store.apiContext) { EmptyView() }
                }.accessibilityIdentifier("source-recent-\(document.id)")
            }
            if !allRecent, recent.count > Self.fewRecent {
                Button("Show More") { allRecent = true }.desktopTextLink().accessibilityIdentifier("source-recent-more")
            }
        }
    }
}

// MARK: - Settings, computers and actions

extension DesktopSourceSettingsView {
    @ViewBuilder private func settings(_ source: DesktopSource) -> some View {
        if !flow.sharedParams.isEmpty {
            DesktopSection(title: "What to collect") {
                SourceFieldGroup {
                    ForEach(flow.sharedParams) { param in
                        SourceParameterField(
                            param: param, value: sharedBinding(param.name),
                            allowsFilePicker: isLocalSelectedDevice && flow.canEditSelectedHost,
                            list: flow.selectedDescriptor?.listSetting(for: param),
                            short: flow.selectedDescriptor?.takesShortValue(param) == true,
                            problem: flow.fieldProblems[param.name]
                        )
                        .disabled(flow.busy || !flow.canEditSelectedHost)
                    }
                    HStack {
                        Spacer()
                        DesktopActionButton(title: "Save", workingTitle: "Saving…", doneTitle: "Saved", primary: true) {
                            try await save { await flow.saveShared() }
                        }
                        .disabled(flow.busy || !flow.canEditSelectedHost).accessibilityIdentifier("source-settings-save-shared")
                    }
                }
            }
        }
    }

    @ViewBuilder private func computers(_ source: DesktopSource) -> some View {
        let moveTargets = source.multiDeviceMode == "exclusive" ? hosts.filter { $0.id != source.deviceId } : []
        let menu = DesktopSourceMenu(source: source, devices: devices, descriptor: flow.descriptor)
        let detachable = menu.detachable
        let joinable = usesLibraryOnly ? [] : menu.joinCandidates
        let selected = flow.selectedDeviceId
        let readsAgain = flow.memberIds.count > 1 && menu.canReadAgain && collects(selected)
            && !DesktopSourceResync.modes(source, on: selected).isEmpty
        let another = nextSetup(menu) == .device
        let offersActions = readsAgain || !moveTargets.isEmpty || detachable.contains(flow.selectedDeviceId) || !joinable.isEmpty || another
        // One computer with nothing to set, share or move is already named in the stats row.
        if flow.memberIds.count != 1 || !flow.localParams.isEmpty || !moveTargets.isEmpty || !joinable.isEmpty || another {
            DesktopSection(title: flow.memberIds.count > 1 ? "Devices" : "Device") {
                SourceFieldGroup {
                    if flow.memberIds.count > 1 {
                        Picker("Settings on", selection: Binding(get: { flow.selectedDeviceId }, set: { id in
                            Task { await flow.selectDevice(id) }
                        })) {
                            ForEach(flow.memberIds, id: \.self) { id in Text(deviceName(id)).tag(id) }
                        }
                        .fixedSize().accessibilityIdentifier("source-settings-computer").disabled(flow.busy)
                    } else if let only = flow.memberIds.first {
                        Label(deviceName(only), systemImage: deviceSymbol(only)).font(DesktopDesignTokens.Typography.body.weight(.medium))
                            .accessibilityIdentifier("source-settings-computer")
                    } else {
                        Text("No device is collecting this source.").foregroundStyle(DesktopTheme.secondary)
                            .accessibilityIdentifier("source-settings-no-computers")
                        if moveTargets.isEmpty, joinable.isEmpty, !policy(source).historical {
                            Text("Turn on a computer that collects it. This Mac can’t.")
                                .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                        }
                    }
                    ForEach(flow.localParams) { param in
                        SourceParameterField(
                            param: param, value: localBinding(param.name),
                            allowsFilePicker: isLocalSelectedDevice && flow.canEditSelectedHost,
                            list: flow.selectedDescriptor?.listSetting(for: param),
                            short: flow.selectedDescriptor?.takesShortValue(param) == true,
                            problem: flow.fieldProblems[param.name]
                        )
                        .disabled(flow.busy || !flow.canEditSelectedHost)
                    }
                    if offersActions || !flow.localParams.isEmpty {
                        HStack(alignment: .top, spacing: DesktopDesignTokens.Space.small) {
                            DesktopFlowLayout(spacing: DesktopDesignTokens.Space.small) {
                                ForEach(moveTargets) { host in
                                    Button("Move to \(host.name ?? "another computer")…") { movingHost = host }.disabled(flow.busy)
                                        .accessibilityIdentifier("source-settings-move-\(host.id)")
                                }
                                if readsAgain {
                                    let place = DesktopSourceText.collectorInSentence(deviceName(selected))
                                    Button(
                                        "Read Again on \(DesktopSourceText.inTitle(deviceName(selected)))…",
                                        systemImage: "arrow.triangle.2.circlepath"
                                    ) {
                                        resyncingMember = DesktopSourceResyncMember(id: selected, name: place)
                                        resyncing = true
                                    }
                                    .disabled(flow.busy || confirmed.isWorking("resync"))
                                    .accessibilityIdentifier("source-settings-read-again-here")
                                }
                                if detachable.contains(flow.selectedDeviceId) {
                                    Button(
                                        confirmed.isWorking("detach")
                                            ? "Stopping…"
                                            : "Stop Collecting on \(DesktopSourceText.inTitle(deviceName(flow.selectedDeviceId)))…",
                                        role: .destructive
                                    ) {
                                        confirmDetach = true
                                    }
                                    .disabled(flow.busy || confirmed.isWorking("detach"))
                                }
                                ForEach(joinable, id: \.self) { id in join(source, on: id) }
                                if another {
                                    Button(DesktopNextSetup.device.title, systemImage: "plus") { settingUp = true }.disabled(flow.busy)
                                        .accessibilityIdentifier("source-settings-another-device")
                                }
                            }
                            if !flow.localParams.isEmpty {
                                DesktopActionButton(title: "Save", workingTitle: "Saving…", doneTitle: "Saved", primary: true) {
                                    try await save { await flow.saveLocal() }
                                }
                                .disabled(flow.busy || !flow.canEditSelectedHost).accessibilityIdentifier("source-settings-save-local")
                            }
                        }
                    }
                }
            }
        }
    }

    /// Collects the source on one more computer, on a page of its own when that computer has something to ask.
    @ViewBuilder private func join(_ source: DesktopSource, on id: String) -> some View {
        let title = "Also Collect on \(DesktopSourceText.inTitle(deviceName(id)))"
        if let descriptor = flow.descriptor, let host = descriptor.devices?.first(where: { $0.id == id }), descriptor.asksToJoin {
            Button("\(title)…", systemImage: "plus") { joiningHost = host }.disabled(flow.busy)
                .accessibilityIdentifier("source-settings-join-\(id)")
        } else {
            DesktopActionButton(title: title, workingTitle: "Adding computer…", doneTitle: "Computer added", systemImage: "plus") {
                try await library { try await DesktopSourcesView.carryOut(.join(id), on: source, in: $0) }
                await flow.reloadKeepingEdits()
            }
            .disabled(flow.busy).accessibilityIdentifier("source-settings-join-\(id)")
        }
    }

    /// This Mac only uses a library kept elsewhere, and adds nothing to it.
    private var usesLibraryOnly: Bool {
        store.state.usesLibraryOnly
    }

    private func nextSetup(_ menu: DesktopSourceMenu) -> DesktopNextSetup? {
        usesLibraryOnly ? nil : menu.nextSetup(among: store.sources)
    }

    /// What can be done with the source now; an action its setup can't carry out is not offered.
    private func manage(_ source: DesktopSource) -> some View {
        let menu = DesktopSourceMenu(source: source, devices: devices, descriptor: flow.descriptor)
        return DesktopSection(title: "Manage") {
            VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.small) {
                HStack(alignment: .top, spacing: DesktopDesignTokens.Space.small) {
                    DesktopFlowLayout(spacing: DesktopDesignTokens.Space.small) {
                        if menu.canCollectNow {
                            DesktopActionButton(
                                title: "Collect Now", workingTitle: "Collecting…", doneTitle: "Collection started",
                                systemImage: "arrow.clockwise"
                            ) {
                                try await library { try await $0.mutateSourceCollection(source.id, sync: true) }
                            }
                            .accessibilityIdentifier("source-settings-collect")
                        }
                        if menu.canPause, flow.snapshot != nil {
                            DesktopActionButton(title: "Pause", workingTitle: "Pausing…", doneTitle: "Paused", systemImage: "pause") {
                                try await flowAction { await flow.setEnabled(false) }
                            }
                            .accessibilityIdentifier("source-settings-pause")
                        }
                        if menu.canReadAgain {
                            Button(
                                confirmed.isWorking("resync") ? "Starting…" : "Read Everything Again…",
                                systemImage: "arrow.triangle.2.circlepath"
                            ) {
                                resyncingMember = nil
                                resyncing = true
                            }
                            .disabled(confirmed.isWorking("resync"))
                            .accessibilityIdentifier("source-settings-read-again")
                        }
                        if let spec = menu.historyImport {
                            Button("\(spec.label)…", systemImage: "square.and.arrow.down") { importing = true }
                                .accessibilityIdentifier("source-settings-history")
                        }
                        if nextSetup(menu) == .account {
                            Button(DesktopNextSetup.account.title, systemImage: "plus") { settingUp = true }
                                .accessibilityIdentifier("source-settings-another-account")
                        }
                    }
                    Button(confirmed.isWorking("remove") ? "Removing…" : "Remove…", systemImage: "trash", role: .destructive) {
                        confirmRemoval = true
                    }
                    .disabled(flow.busy || flow.snapshot == nil || confirmed.isWorking("remove"))
                    .accessibilityIdentifier("source-settings-remove")
                }
                confirmedPhase
            }
        }
    }

    /// The outcome of a confirmed action, said under the actions that started it.
    private var confirmedPhase: some View {
        ForEach(["resync", "detach", "remove"], id: \.self) { key in
            switch confirmed.phase(key) {
            case .done:
                Label(key == "resync" ? "Omnesis is reading \(name) again." : "Done.", systemImage: "checkmark.circle")
                    .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.success)
            case .failed(let message):
                Text(message).font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.danger)
                    .fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("source-settings-action-error")
            case .idle, .working:
                EmptyView()
            }
        }
    }

    // MARK: - Behaviour

    private func policy(_ source: DesktopSource) -> DesktopSourceActionPolicy {
        DesktopSourceActionPolicy(source: source, devices: devices)
    }

    /// Whether the Mac's access flow can fix `device`: a collector, not a phone that fixes its own.
    private func collects(_ device: String?) -> Bool {
        guard let device else { return true }
        return devices.first(where: { $0.id == device })?.collects ?? true
    }

    /// Loads the source's settings, and keeps trying while they can't be read yet.
    private func keepLoaded() async {
        while !Task.isCancelled, flow.snapshot == nil, !flow.removalRequested {
            if !flow.busy { await load() }
            if flow.snapshot != nil { return }
            do { try await Task.sleep(for: .seconds(5)) } catch { return }
        }
    }

    private func load() async {
        await flow.load()
        openFailure = flow.error
    }

    private var followsContentPasses: Bool {
        store.imageUnderstanding && !confirmed.isWorking("resync")
    }

    /// A pushed item may arrive while this page stays open, without a collection pass.
    private var recentItemsKey: DesktopRecentItemsKey {
        let id = flow.sourceId
        return DesktopRecentItemsKey(
            sourceId: id,
            count: live?.counts.items[id],
            activity: live?.counts.latestActivity[id],
            away: source?.pushBased == true && scenePhase != .active,
            all: allRecent
        )
    }

    /// Everything the library gives at once, when asked for; until then a few.
    private static let fewRecent = 5, manyRecent = 50

    private func loadRecent() async {
        let api = flow.api
        let client = SearchClient(baseURL: api.connection.url, token: api.connection.token, session: api.transport)
        guard let page = try? await client.recentItems(sourceId: flow.sourceId, limit: allRecent ? Self.manyRecent : Self.fewRecent + 1),
              !Task.isCancelled else { return }
        if case .documents(let documents) = page.content {
            recent = documents
        } else {
            recent = []
        }
    }

    /// Runs one of the flow's operations as an action: its error is the action's failure, shown where
    /// the action was started, and the library is read again either way.
    private func flowAction(_ work: @MainActor () async -> Void) async throws {
        flow.message = nil
        await work()
        await store.refresh(reportFailure: false)
        if let error = flow.error {
            flow.error = nil
            throw DesktopAPIError.message(error)
        }
    }

    /// Saves the source's own settings. What is wrong with a value stands beside its field, so the button only stops working.
    private func save(_ work: @MainActor () async -> Void) async throws {
        try await flowAction(work)
        guard flow.fieldProblems.isEmpty else { throw CancellationError() }
        // The Omnesis settings share the source's stored values, so a save moves their revision too.
        if source?.hasSettings != false { await flow.omnesisSettings.load() }
    }

    /// Runs a library request in the current connection's scope, then reads the library again.
    private func library(
        fallback: String = DesktopSourceSettingsFlow.fallback, _ operation: @MainActor (DesktopAPIContext) async throws -> Void
    ) async throws {
        guard let context = store.apiContext, context.api === flow.api else { throw CancellationError() }
        do {
            try await operation(context)
        } catch {
            guard context.isCurrent, !(error is CancellationError) else { throw CancellationError() }
            throw DesktopAPIError.message(DesktopSourceText.plain(error, fallback: fallback))
        }
        await store.refresh(reportFailure: false)
    }

    private func reviewAccess(_ source: DesktopSource, device: String?) {
        let policy = policy(source)
        guard let target = device ?? (policy.members.count == 1 ? policy.members.first : nil), policy.canRepair(target) else { return }
        store.accessFocus = DesktopAccessTarget(
            descriptorId: source.type, deviceId: target, sourceId: source.id, accountId: source.accountId, params: [:]
        )
        store.presentAccess = true
    }

    private var isLocalSelectedDevice: Bool {
        flow.selectedDeviceId == localId
    }

    private func deviceName(_ id: String) -> String {
        DesktopSourceText.computer(id, devices: devices, localId: localId, hosts: hosts)
    }

    private func deviceSymbol(_ id: String) -> String {
        DesktopDeviceIcon.symbol(
            kind: devices.first(where: { $0.id == id })?.kind,
            name: deviceName(id),
            thisMac: id == localId,
            laptop: store.serverPower.observation?.laptop
        )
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
            title: "Move \(flow.descriptor.name) to \(DesktopSourceText.inSentence(targetName))?",
            subtitle: store.sourceAccount(pending.source),
            icon: AnyView(DesktopIdentityIcon(art: flow.descriptor.art, size: 40)),
            width: DesktopDesignTokens.Layout.formWidth
        ) {
            details
            HStack {
                Button("Keep It Where It Is", role: .cancel) { flow.pendingMove = nil }.disabled(flow.busy)
                    .accessibilityIdentifier("source-move-keep")
                Spacer()
                if flow.busy { DesktopActivityIndicator().controlSize(.small).accessibilityLabel("Moving") }
                Button("Move") { Task { await flow.confirmMove()
                    await store.refresh(reportFailure: false)
                } }
                .accessibilityLabel("Move account to \(DesktopSourceText.inSentence(targetName))")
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
                : "When you resume it, \(DesktopSourceText.inSentence(targetName)) collects it. What’s already in your library stays.")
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
        DesktopSourceText.computer(
            flow.deviceId,
            devices: store.devices,
            localId: flow.api.connection.collectorDeviceId,
            hosts: flow.descriptor.devices ?? []
        )
    }
}
