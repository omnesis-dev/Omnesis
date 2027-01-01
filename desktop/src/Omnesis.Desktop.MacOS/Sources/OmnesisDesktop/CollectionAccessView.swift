// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import DesktopCore
import SwiftUI

/// One status card for one source's access: what Omnesis needs, in one sentence, with the one
/// action that grants it. While it is visible the card checks again every few seconds and when
/// the app comes back to the front, and calls `proceed` once access is confirmed.
struct DesktopCollectionAccessCard: View {
    @Environment(DesktopStore.self) private var store
    @Environment(\.scenePhase) private var scenePhase
    let flow: DesktopCollectionAccessFlow
    let requirements: [DesktopPermissionRequirement]?
    var sourceName = "this source"
    var art: DesktopIdentityArt?
    let computer: String
    let local: Bool
    var proceed: (() async -> Void)?
    var chooseFolder: (() -> Void)?
    var continueUnverified: (() async -> Void)?
    var navigate: (DesktopPermissionSettings.Category) -> DesktopPermissionSettings.NavigationResult = { DesktopPermissionSettings.open($0) }
    var pollInterval: Duration = .seconds(3)
    var sharesAction = false
    @State private var settingsVisit: UUID?
    @State private var proceeded = false

    private var declarations: [DesktopPermissionRequirement] {
        if let observed = flow.observation?.requirements, !observed.isEmpty { return observed }
        return requirements ?? []
    }

    private var actions: [DesktopPermissionAction] {
        declarations.flatMap(\.actions)
    }

    /// A background re-check keeps showing the last answer instead of flickering to "Checking".
    private var shown: DesktopCollectionAccessFlow.State {
        flow.shownState
    }

    private var granted: Bool {
        flow.allowsCollection && !flow.memberAccessProblem
    }

    private var blocked: Bool {
        shown == .denied || flow.unresolvedDenial || flow.memberAccessProblem
    }

    var body: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.medium) {
            if !sharesAction { card }
            if !sharesAction, blocked, !granted {
                HStack(spacing: DesktopDesignTokens.Space.small) {
                    DesktopActivityIndicator().controlSize(.small)
                    Text(flow.restarting ? "Restarting collection to pick up the new permission…" : "Waiting for access…")
                        .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                }
                .accessibilityElement(children: .combine).accessibilityIdentifier("collection-access-waiting")
                .padding(.leading, DesktopDesignTokens.Space.xSmall)
            }
        }
        .onChange(of: granted, initial: true) {
            guard granted, !proceeded, let proceed else { return }
            proceeded = true
            Task { await proceed() }
        }
        .task(id: flow.target?.id) { await watch() }
        .onChange(of: scenePhase) { if scenePhase == .active { Task { await returned() } } }
        .onReceive(NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification, object: NSApp)) { _ in
            Task { await returned() }
        }
    }

    @ViewBuilder private var card: some View {
        let icon = art.map { AnyView(DesktopIdentityIcon(art: $0, size: 28)) }
        if flow.shownAllowsCollection, !flow.memberAccessProblem {
            DesktopStatusCard(kind: .ready, title: "Omnesis can read \(sourceName)", message: proceed == nil ? nil : "Continuing…", icon: icon)
                .accessibilityIdentifier("collection-access-granted")
        } else if blocked {
            blockedCard(icon)
        } else {
            switch shown {
            case .unavailable:
                unavailableCard(icon)
            case .unsupported:
                DesktopStatusCard(
                    kind: .off,
                    title: "Omnesis can’t check this access in advance",
                    message: canTryAnyway
                        ? "Continue, and Omnesis tells you if anything can’t be read."
                        : "Update Omnesis on \(DesktopSourceText.collectorInSentence(computer)) to continue.",
                    icon: icon
                ) { tryAnyway }
            default:
                DesktopStatusCard(kind: .working, title: "Checking access to \(sourceName)…", icon: icon)
                    .accessibilityIdentifier("collection-access-checking")
            }
        }
    }

    @ViewBuilder private func unavailableCard(_ icon: AnyView?) -> some View {
        // A failed probe can omit requirements. The local descriptor can guide navigation,
        // but only a successful check can establish access.
        let settings = actions.first { $0.kind == .settings }
        let title = "Can’t check access to \(sourceName)"
        if local, let settings {
            DesktopStatusCard(
                kind: .attention, title: title,
                message: "Check Omnesis in System Settings › Privacy & Security › \(Self.paneName(settings.category)). "
                    + "Omnesis checks again when you return.",
                icon: icon
            ) {
                settingsButton(settings.category)
                tryAnyway
            }
        } else {
            DesktopStatusCard(
                kind: .off, title: title,
                message: local ? "Omnesis will keep checking access on this Mac."
                    : "Make sure \(DesktopSourceText.collectorInSentence(computer)) is on and awake. Omnesis keeps checking.",
                icon: icon
            ) {
                if local, let api = store.api {
                    Button("Check Again") { Task { await flow.check(api: api) } }
                        .buttonStyle(DesktopButtonStyle(primary: true))
                        .accessibilityIdentifier("collection-access-retry")
                }
                tryAnyway
            }
        }
    }

    private func settingsButton(_ category: DesktopPermissionAction.Category?) -> some View {
        let title = category == .fullDiskAccess ? "Open Full Disk Access" : "Open Privacy & Security"
        return Button(title) { openSettings(category) }
            .buttonStyle(DesktopButtonStyle(primary: true))
            .accessibilityIdentifier("collection-access-settings")
            .accessibilityLabel("\(title) for \(sourceName)")
    }

    @ViewBuilder private func blockedCard(_ icon: AnyView?) -> some View {
        let settings = actions.first(where: { $0.kind == .settings })
        let folder = actions.contains(where: { $0.kind == .folder })
        if !local {
            DesktopStatusCard(
                kind: .attention,
                title: "Allow Omnesis to read \(sourceName) on \(DesktopSourceText.collectorInSentence(computer))",
                message: "Give access on that computer. This page updates by itself.",
                icon: icon
            ).accessibilityIdentifier("collection-access-remote")
        } else if settings == nil, folder, let chooseFolder {
            DesktopStatusCard(
                kind: .attention,
                title: "Omnesis can’t open the folder chosen for \(sourceName)",
                message: "Choose a folder this Mac lets Omnesis read.",
                icon: icon
            ) {
                Button("Choose Another Folder", action: chooseFolder).buttonStyle(DesktopButtonStyle(primary: true))
                    .accessibilityIdentifier("collection-access-folder")
            }
        } else {
            DesktopStatusCard(
                kind: .attention,
                title: "Omnesis needs \(Self.permissionName(settings?.category)) to read \(sourceName)",
                message: "Turn on Omnesis in System Settings › Privacy & Security › \(Self.paneName(settings?.category)). "
                    + "Collection starts again by itself.",
                icon: icon
            ) {
                settingsButton(settings?.category)
            }.accessibilityIdentifier("collection-access-denied")
        }
    }

    private var canTryAnyway: Bool {
        continueUnverified != nil && flow.observation != nil && !flow.unresolvedDenial && !flow.memberAccessProblem
            && local && flow.hasManagedPublicationGuard
            && flow.target?.deviceId != nil && flow.target?.deviceId == store.api?.connection.collectorDeviceId
    }

    @ViewBuilder private var tryAnyway: some View {
        if canTryAnyway, let continueUnverified {
            DesktopActionButton(title: "Continue Anyway", workingTitle: "Continuing…", primary: true, identifier: "collection-access-try") {
                await continueUnverified()
            }
        }
    }

    static func permissionName(_ category: DesktopPermissionAction.Category?) -> String {
        switch category {
        case .fullDiskAccess: "Full Disk Access"
        case .filesAndFolders: "access to your files"
        default: "your permission"
        }
    }

    static func paneName(_ category: DesktopPermissionAction.Category?) -> String {
        switch category {
        case .fullDiskAccess: "Full Disk Access"
        case .filesAndFolders: "Files and Folders"
        default: "the item for Omnesis"
        }
    }

    // MARK: - Watching

    /// Checks once when nothing has been checked yet, then, while access is refused or can't be
    /// checked, asks again every few seconds so the page notices the grant by itself.
    private func watch() async {
        if flow.state == .needed, flow.observation == nil, !flow.restarting, let api = store.api { await flow.check(api: api) }
        while !Task.isCancelled {
            do { try await Task.sleep(for: pollInterval) } catch { return }
            let waiting = blocked || [.unavailable, .unsupported].contains(flow.state)
            if waiting, !granted, !flow.restarting, let api = store.api { await flow.check(api: api) }
        }
    }

    /// Back from System Settings: check at once. If access is still refused or a configured source cannot be probed after the person
    /// visited Settings, collection on this Mac restarts once so it can pick up the new permission.
    private func returned() async {
        guard let api = store.api else { return }
        let visit = settingsVisit
        await flow.foreground(api: api)
        guard let visit, store.accessSettingsVisit.returned(visit), local, store.api === api,
              flow.state == .denied || (flow.state == .unavailable && flow.target?.sourceId != nil),
              actions.contains(where: { $0.kind == .restart }),
              flow.target?.deviceId == api.connection.collectorDeviceId else { return }
        let context = store.apiContext
        await flow.restartCollector(api: api) {
            try context?.check()
            return try await store.request("restartCollector")
        }
    }

    private func openSettings(_ category: DesktopPermissionAction.Category?) {
        guard navigate(category == .fullDiskAccess ? .fullDiskAccess : .privacySecurity) != .unavailable else { return }
        let persist = local && category == .fullDiskAccess && actions.contains { $0.kind == .restart }
        settingsVisit = store.accessSettingsVisit.opened(store: store, fullDiskTarget: persist ? flow.target : nil)
    }
}

/// The access page: for one source when a problem sent the person here, else every source this
/// Mac collects that needs a permission. Once access is granted, collection resumes by itself.
struct DesktopAccessCoach: View {
    @Environment(DesktopStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var flows: [String: DesktopCollectionAccessFlow] = [:]
    @State private var ownedFlows: Set<String> = []

    private var targets: [DesktopAccessTarget] {
        if let focus = store.accessFocus { return [focus] }
        return store.requiredAccessTargets
    }

    private var key: String {
        store.permissionContext + targets.map(\.id).joined(separator: "|")
    }

    var body: some View {
        Group {
            if let focus = store.accessFocus, targets.count == 1 {
                focused(focus)
            } else {
                DesktopPage(title: "Access on this Mac", subtitle: "What Omnesis may read on this Mac, source by source.") {
                    if targets.isEmpty, !store.sourcesLoaded {
                        DesktopLoadingRows(count: 2)
                    } else if targets.isEmpty {
                        DesktopEmptyState(
                            symbol: "checkmark.shield",
                            title: "Nothing needs permission",
                            message: "When a source needs access to something on this Mac, it appears here."
                        )
                    } else {
                        let groups = accessGroups
                        VStack(spacing: 0) {
                            ForEach(targets) { target in
                                if let flow = flows[target.id] {
                                    let names = groups[target.id]
                                    card(target, flow: flow, names: names)
                                        .padding(.bottom, names == [] ? 0 : DesktopDesignTokens.Space.medium)
                                }
                            }
                        }
                    }
                }
            }
        }
        .task { if !store.sourcesLoaded { await store.refreshPrerequisiteMetadata() } }
        .task(id: key) { configure() }
        .onDisappear { for id in ownedFlows {
            flows[id]?.cancel()
        } }
    }

    private func focused(_ target: DesktopAccessTarget) -> some View {
        let identity = target.sourceId.map { store.sourceIdentity($0, sourceType: target.descriptorId) } ?? store.sourceIdentity(type: target.descriptorId)
        let source = store.sources.first(where: { $0.id == target.sourceId })
        let account = source.flatMap { store.sourceAccount($0) }
        return DesktopPage(
            title: identity.name,
            subtitle: account,
            icon: AnyView(DesktopIdentityIcon(art: identity.art, size: 40)),
            width: DesktopDesignTokens.Layout.formWidth
        ) {
            if let flow = flows[target.id] {
                accessCard(target, flow: flow, name: identity.name, art: identity.art)
                if flow.shownAllowsCollection, !flow.memberAccessProblem {
                    Button("Done") { dismiss() }.buttonStyle(DesktopButtonStyle(primary: true)).keyboardShortcut(.defaultAction)
                        .accessibilityIdentifier("collection-access-resumed")
                }
            } else {
                DesktopLoadingRows(count: 1)
            }
        }
    }

    // Only share a specific settings pane on this Mac. Every source keeps its own
    // observer, recheck and resume action, even while a sibling draws the button.
    private var accessGroups: [String: [String]] {
        var first: [Bool: String] = [:]
        var groups: [String: [String]] = [:]
        for target in targets {
            guard let flow = flows[target.id],
                  target.deviceId == store.api?.connection.collectorDeviceId else { continue }
            let denied = flow.memberAccessProblem || flow.unresolvedDenial || flow.shownState == .denied
            guard denied || flow.shownState == .unavailable else { continue }
            let observed = flow.observation?.requirements ?? []
            let requirements = observed.isEmpty
                ? store.localDescriptors.first(where: { $0.id == target.descriptorId })?.permissionRequirements ?? [] : observed
            let actions = requirements.flatMap(\.actions)
            guard actions.first(where: { $0.kind == .settings })?.category == .fullDiskAccess else { continue }
            let leader = first[denied] ?? target.id
            first[denied] = leader
            let name = store.sourceIdentity(type: target.descriptorId).name
            groups[leader, default: []].append(name)
            if leader != target.id { groups[target.id] = [] }
        }
        return groups
    }

    private func card(_ target: DesktopAccessTarget, flow: DesktopCollectionAccessFlow, names: [String]?) -> some View {
        let identity = target.sourceId.map { store.sourceIdentity($0, sourceType: target.descriptorId) } ?? store.sourceIdentity(type: target.descriptorId)
        let grouped = (names?.count ?? 0) > 1
        return accessCard(target, flow: flow, name: grouped ? names?.formatted(.list(type: .and)) : identity.name,
                          art: grouped ? nil : identity.art, sharesAction: names == [])
    }

    private func accessCard(
        _ target: DesktopAccessTarget, flow: DesktopCollectionAccessFlow, name: String?, art: DesktopIdentityArt?, sharesAction: Bool = false
    ) -> some View {
        let local = target.deviceId == store.api?.connection.collectorDeviceId
        return VStack(alignment: .leading) {
            DesktopCollectionAccessCard(
                flow: flow,
                requirements: local ? store.localDescriptors.first(where: { $0.id == target.descriptorId })?.permissionRequirements : nil,
                sourceName: name ?? "this source",
                art: art,
                computer: DesktopSourceText.computer(target.deviceId, devices: store.devices, localId: store.api?.connection.collectorDeviceId),
                local: local,
                chooseFolder: {
                    store.sourceSettingsFocus = target
                    store.destination = .sources
                    store.presentAccess = false
                },
                sharesAction: sharesAction
            )
            .onChange(of: flow.allowsCollection, initial: true) {
                guard flow.allowsCollection, flow.recovery == .waiting else { return }
                Task { await resume(flow, retry: false) }
            }
            if flow.shownAllowsCollection, flow.recovery == .failed {
                DesktopStatusCard(
                    kind: .attention,
                    title: "Couldn’t start a sync for \(store.sourceIdentity(type: target.descriptorId).name)",
                    message: "Check that this source is enabled and its computer is connected."
                ) {
                    Button("Retry Sync") { Task { await resume(flow, retry: true) } }
                        .buttonStyle(DesktopButtonStyle(primary: true))
                        .disabled(!flow.allowsCollection)
                }
            }
        }
    }

    private func resume(_ flow: DesktopCollectionAccessFlow, retry: Bool) async {
        guard let context = store.apiContext, let target = flow.target, flows[target.id] === flow else { return }
        await flow.requestRecovery(api: context.api, retry: retry) { target in
            guard let sourceId = target.sourceId else { return }
            try await context.mutateSourceCollection(sourceId, sync: true, repairDeviceId: target.deviceId)
        }
        if context.isCurrent { await store.refresh(reportFailure: false) }
    }

    private func configure() {
        for id in ownedFlows {
            flows[id]?.cancel()
        }
        flows = [:]
        ownedFlows = []
        guard let api = store.api else { return }
        for target in targets {
            if let shared = store.collectionAccess.flows[target.id] { flows[target.id] = shared }
            else {
                let flow = DesktopCollectionAccessFlow()
                flow.configure(target, api: api, startupWindow: DesktopCollectionAccessFlow.startupWindow)
                flows[target.id] = flow
                ownedFlows.insert(target.id)
            }
        }
    }
}
