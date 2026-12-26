// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// Device-management screen — mirrors the portal's Settings → Devices tab
/// (`packages/gateway/portal/js/views/devices.js`).
///
/// Lists every paired device with how it is doing; a device opens its own page (`DevicePage`). Pairing a
/// new one is in the toolbar. All transport rides the admin-scoped `/admin/*` surface the portal consumes,
/// and each change reads the list again.
@available(iOS 17.0, *)
struct DevicesView: View {
    @Environment(AppStore.self) private var store

    @State private var devices: [DeviceRecord] = []
    /// Tokens fetched lazily per device once its row is first expanded.
    @State private var tokensByDevice: [String: [TokenRecord]] = [:]
    @State private var loading = true
    @State private var loadError: Error?
    @State private var showPairSheet = false
    @State private var showPairingRequests = false
    /// A `tailscale-join` notification opened this screen: the gateway serves Tailscale join
    /// requests even if this phone has not read its status yet.
    @State private var tailscaleNotified = false
    @State private var care = DeviceCareModel()

    /// The kinds of waiting device this phone reviews from Waiting for your OK.
    private var approvalKinds: DeviceApprovalKinds {
        DeviceApprovalKinds(
            tailscaleEmbed: store.statusSnapshot?.tailscaleEmbed == true || tailscaleNotified,
            scopes: store.pairing?.scopes
        )
    }

    /// Preview-only flag: when true, `.task` never reaches the gateway, so a
    /// seeded snapshot renders deterministically. Always false in production.
    private let isPreview: Bool

    init() {
        self.isPreview = false
    }

    #if DEBUG
    /// Preview/snapshot seam: seed the device list + per-device tokens so
    /// snapshots render without a gateway.
    init(
        previewDevices: [DeviceRecord],
        previewTokens: [String: [TokenRecord]] = [:],
        previewLoading: Bool = false,
        previewError: Error? = nil
    ) {
        self._devices = State(initialValue: previewDevices)
        self._tokensByDevice = State(initialValue: previewTokens)
        self._loading = State(initialValue: previewLoading)
        self._loadError = State(initialValue: previewError)
        self.isPreview = true
    }
    #endif

    var body: some View {
        content
            .background(Theme.bgPrimary.ignoresSafeArea())
            .navigationTitle("Devices")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if approvalKinds.any {
                    ToolbarItem(placement: .topBarTrailing) {
                        GatewayPairingRequestsButton(
                            kinds: approvalKinds,
                            client: store.admin,
                            tailscale: store.admin,
                            isPresented: $showPairingRequests,
                            // A device approved there is in the list underneath once it closes.
                            onDismiss: { Task { await load() } }
                        )
                    }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button {
                        showPairSheet = true
                    } label: {
                        Label("Pair a device", systemImage: "plus")
                    }
                }
            }
            .toolbarBackground(Theme.bgPrimary, for: .navigationBar)
            .refreshable { await load() }
            .task { await load() }
            .task(id: careOutstanding) { await followCare() }
            .task(id: PendingPairingRequests.shared.openRequests) { await openRequestedPairingRequests() }
            .sheet(isPresented: $showPairSheet) {
                PairDeviceView()
                    .environment(store)
                    .onDisappear { Task { await load() } }
            }
    }

    @ViewBuilder
    private var content: some View {
        if loading, devices.isEmpty, loadError == nil {
            LoadingSkeleton(style: .cards).page
        } else if let loadError, devices.isEmpty {
            GatewayErrorView(
                context: "load devices",
                error: loadError,
                onRetry: { Task { await load() } }
            )
        } else {
            DevicesList(
                devices: devices,
                thisDeviceId: store.pairing?.deviceId,
                tokensByDevice: tokensByDevice,
                actions: DevicePageActions(
                    loadTokens: { deviceId in await loadTokens(for: deviceId) },
                    revokeToken: { tokenId, deviceId in try await revokeToken(tokenId, deviceId: deviceId) },
                    revoke: { device, signIn in try await revokeDevice(device, stopTrusting: signIn) },
                    forgetImpact: { device in
                        guard let client = store.admin else { throw URLError(.cannotConnectToHost) }
                        return try await client.forgetDeviceImpact(id: device.id)
                    },
                    forget: { device, data, fingerprint in
                        try await forgetDevice(device, data: data, fingerprint: fingerprint)
                    },
                    paired: { await load() },
                    accessLevelChanged: store.takesOwnerActions ? { await load() } : nil,
                    follow: { await followCare() }
                ),
                care: DevicesListCare(
                    model: care,
                    managed: store.statusSnapshot?.managed,
                    ownerActions: store.statusSnapshot?.capabilities.supportsOwnerActions == true,
                    onUpdate: { devices in try await act { try await care.update(devices, client: $0) } },
                    onRunHealth: { deviceId in
                        guard let client = store.admin else { throw URLError(.cannotConnectToHost) }
                        return try await care.runHealth(deviceId, client: client)
                    },
                    onWithdrawRelay: { device in try await act { try await care.withdrawRelay(device, client: $0) } }
                )
            )
        }
    }

    /// A notification tap or the home banner asked for Waiting for your OK. The request is used
    /// once, also on a phone that may not open the list, so it never opens on a later visit.
    private func openRequestedPairingRequests() async {
        guard let open = PendingPairingRequests.shared.consumeOpen() else { return }
        if open.tailscale { tailscaleNotified = true }
        guard approvalKinds.any else { return }
        // Devices is itself still arriving; a sheet asked for mid-transition is dropped.
        guard await (try? Task.sleep(for: .milliseconds(450))) != nil else { return }
        showPairingRequests = true
    }

    /// Revoke one token, then refresh that device's token list. Throws so the
    /// list surfaces a failure banner.
    private func revokeToken(_ tokenId: String, deviceId: String) async throws -> String {
        guard let client = store.admin else { throw URLError(.cannotConnectToHost) }
        try await client.revokeToken(id: tokenId)
        await reloadTokens(for: deviceId)
        return String(localized: "Token revoked.")
    }

    /// Revoke a device (and all its tokens), then reload the device list.
    /// The cached credentials go with them: the row survives revocation, so a
    /// stale cache would keep listing tokens the gateway has invalidated.
    private func revokeDevice(_ device: DeviceRecord, stopTrusting signIn: TrustedSignIn?) async throws -> DeviceCareAnswer {
        let answer = try await act { try await care.revoke(device, stopTrusting: signIn, client: $0) }
        tokensByDevice[device.id] = nil
        return answer
    }

    /// Runs an action that changes a device, then reads the list again: what
    /// became of the device is what the gateway says next.
    private func act(_ action: (AdminClient) async throws -> DeviceCareAnswer) async throws -> DeviceCareAnswer {
        guard let client = store.admin else { throw URLError(.cannotConnectToHost) }
        let answer = try await action(client)
        await refreshQuietly(client)
        return answer
    }

    /// Whether an update or a health check is still under way on a device.
    private var careOutstanding: Bool {
        care.checksOutstanding || devices.contains(where: \.updateOutstanding)
    }

    /// An update and a health check finish on the device, so what is
    /// outstanding is read again until it settles, while the screen shows.
    private func followCare() async {
        guard careOutstanding, !isPreview, let client = store.admin else { return }
        while await (try? Task.sleep(for: .seconds(3))) != nil {
            if devices.contains(where: \.updateOutstanding) { await refreshQuietly(client) }
            if care.checksOutstanding { await care.refreshHealth(client) }
        }
    }

    /// Re-reads the list where it stands. A failed read changes nothing.
    private func refreshQuietly(_ client: AdminClient) async {
        guard let latest = try? await client.listDevices() else { return }
        devices = latest.sorted { $0.pairedAt > $1.pairedAt }
    }

    private func forgetDevice(_ device: DeviceRecord, data: DeviceForgetData, fingerprint: String) async throws -> String {
        guard let client = store.admin else { throw URLError(.cannotConnectToHost) }
        try await client.forgetDevice(id: device.id, data: data, impactFingerprint: fingerprint)
        tokensByDevice[device.id] = nil
        await load()
        return String(localized: "Forgot \(device.name).")
    }

    /// Force-refetch one device's tokens after a mutation (bypasses the
    /// expand-once cache so the change is visible immediately).
    private func reloadTokens(for deviceId: String) async {
        guard let client = store.admin else { return }
        do {
            tokensByDevice[deviceId] = try await client.listTokens(deviceId: deviceId)
        } catch {
            // Keep the last-known token list on a transient refetch failure
            // rather than clobbering it with an empty (looks-like "No tokens")
            // list; a list pull-to-refresh retries.
        }
    }

    private func load() async {
        if isPreview { return }
        guard let client = store.admin else {
            loadError = URLError(.cannotConnectToHost)
            loading = false
            return
        }
        loading = true
        defer { loading = false }
        do {
            // Newest-paired first, matching the portal's createdAt-desc order.
            devices = try await client.listDevices()
                .sorted { $0.pairedAt > $1.pairedAt }
            loadError = nil
            await care.refresh(client)
        } catch {
            loadError = error
        }
    }

    /// Fetch a device's tokens the first time its row expands. Cached after,
    /// so collapsing + re-expanding doesn't re-hit the gateway; pull-to-refresh
    /// on the list reloads devices and clears the cache.
    private func loadTokens(for deviceId: String) async {
        if isPreview { return }
        if tokensByDevice[deviceId] != nil { return }
        guard let client = store.admin else { return }
        do {
            tokensByDevice[deviceId] = try await client.listTokens(deviceId: deviceId)
        } catch {
            // Leave the entry absent so the row keeps its loading affordance
            // (not a misleading "No tokens" empty state) and re-expanding the
            // row retries. A per-device error banner would be noise for a
            // read-only inline detail.
        }
    }
}

// MARK: - List

/// The paired devices: this phone, those connected now, the rest, and those whose access was taken back.
@available(iOS 17.0, *)
struct DevicesList: View {
    let devices: [DeviceRecord]
    /// Device backing the current app session — pinned as "This device".
    var thisDeviceId: String?
    let tokensByDevice: [String: [TokenRecord]]
    var actions = DevicePageActions()
    var care = DevicesListCare(model: DeviceCareModel())

    @State private var opened: String?
    @State private var answer: DeviceCareAnswer?
    @State private var updating: [DeviceRecord]?
    @State private var busy = false

    var body: some View {
        if devices.isEmpty {
            emptyState
        } else {
            list
                .modifier(DeviceCareAlerts(
                    target: care.model.target,
                    update: $updating,
                    withdraw: .constant(nil),
                    onUpdate: { devices in run { try await care.onUpdate(devices) } },
                    onWithdraw: { _ in }
                ))
                .navigationDestination(item: $opened) { id in page(id) }
        }
    }

    private var list: some View {
        let grouped = DeviceGrouping.group(devices, thisDeviceId: thisDeviceId)
        let paired = grouped.other.filter { !$0.isRevoked }
        let revoked = grouped.other.filter(\.isRevoked)
        return Form {
            Section { PageHeader(title: online(grouped)) }
            if let answer {
                Section { DeviceAnswerRow(answer: answer) }.groupedRows()
            }
            if let this = grouped.thisDevice {
                Section("This device") { row(this, isThis: true) }.groupedRows()
            }
            group(String(localized: "Online now"), grouped.live)
            fleet
            group(String(localized: "Other devices"), paired)
            group(String(localized: "Revoked"), revoked)
        }
        .groupedPage()
    }

    private func online(_ grouped: DeviceGrouping.Grouped) -> String {
        let count = grouped.live.count + (grouped.thisDevice?.isRevoked == false ? 1 : 0)
        return switch count {
        case 0: String(localized: "No device online")
        case 1: String(localized: "1 device online")
        default: String(localized: "\(count) devices online")
        }
    }

    @ViewBuilder
    private func group(_ title: String, _ members: [DeviceRecord]) -> some View {
        if !members.isEmpty {
            Section(title) { ForEach(members) { row($0, isThis: false) } }.groupedRows()
        }
    }

    private func row(_ device: DeviceRecord, isThis: Bool) -> some View {
        GroupedOpenRow { opened = device.id } label: {
            DeviceListRow(device: device, isThis: isThis, updates: care.model.target != nil && device.acceptsUpdate)
        }
        .accessibilityIdentifier("devices.row.\(device.id)")
    }

    /// The actions that reach several devices at once.
    @ViewBuilder
    private var fleet: some View {
        let updatable = care.model.target == nil ? [] : devices.filter(\.acceptsUpdate)
        if care.model.health != nil || !updatable.isEmpty {
            Section {
                if !updatable.isEmpty {
                    Button(DeviceCareCopy.updateAll(updatable.count)) { updating = updatable }.disabled(busy)
                }
                if care.model.health != nil {
                    Button(DeviceCareCopy.healthRunAll) { run { try await care.onRunHealth(nil) } }
                        .disabled(busy || care.model.asking)
                }
            }
            .groupedRows()
        }
    }

    @ViewBuilder
    private func page(_ id: String) -> some View {
        if let device = devices.first(where: { $0.id == id }) {
            DevicePage(
                device: device,
                isThis: id == thisDeviceId,
                tokens: tokensByDevice[id],
                actions: actions,
                care: care,
                forgotten: { text in
                    opened = nil
                    answer = DeviceCareAnswer(ok: true, text: text)
                }
            )
        }
    }

    private func run(_ action: @escaping () async throws -> DeviceCareAnswer?) {
        busy = true
        answer = nil
        Task {
            defer { busy = false }
            do {
                answer = try await action()
            } catch {
                answer = DeviceCareAnswer(ok: false, text: deviceGatewayMessage(error))
            }
        }
    }

    private var emptyState: some View {
        ContentUnavailableView(
            "No devices",
            systemImage: "laptopcomputer.and.iphone",
            description: Text("Phones, computers and terminals show up here once they connect to the gateway.")
        )
    }
}

/// How an action on a device ended.
@available(iOS 17.0, *)
struct DeviceAnswerRow: View {
    let answer: DeviceCareAnswer

    var body: some View {
        GatewaySettingsNote(
            text: answer.text,
            symbol: answer.ok ? "checkmark.circle.fill" : "exclamationmark.triangle.fill",
            tint: answer.ok ? Theme.success : Theme.danger
        )
    }
}

/// One device of the list: what it is, how it is doing, and the first thing that needs the owner.
@available(iOS 17.0, *)
struct DeviceListRow: View {
    let device: DeviceRecord
    var isThis = false
    /// The gateway would update it now.
    var updates = false

    var body: some View {
        Label {
            VStack(alignment: .leading, spacing: 2) {
                Text(device.name).foregroundStyle(Theme.textPrimary).lineLimit(1)
                Text(caption).font(.footnote).foregroundStyle(Theme.textSecondary)
                if let notice = device.notices.first {
                    Text(notice.title).font(.footnote).foregroundStyle(notice.tint)
                } else if updates {
                    Text(DeviceCareCopy.updateAvailable).font(.footnote).foregroundStyle(Theme.accent)
                }
            }
            .fixedSize(horizontal: false, vertical: true)
        } icon: {
            Image(systemName: DeviceKindMeta.icon(device.kind)).foregroundStyle(Theme.textSecondary)
        }
        .accessibilityElement(children: .combine)
    }

    private var caption: String {
        var parts = [DeviceKindMeta.label(device.kind)]
        if !device.isRevoked, let version = device.version, !version.isEmpty { parts.append(version) }
        if !isThis, device.isRevoked || device.online != true { parts.append(DeviceGrouping.statusLine(device)) }
        return parts.joined(separator: " · ")
    }
}

/// The Waiting for your OK entry and the sheet it opens, for the kinds of waiting device this
/// phone reviews; with none, it is absent. It owns its sheet independently of the device
/// list's refresh lifecycle; the screen that holds it can open the sheet too, through
/// `isPresented`.
@available(iOS 17.0, *)
struct GatewayPairingRequestsButton: View {
    let kinds: DeviceApprovalKinds
    let client: (any GatewayPairingApproving)?
    let tailscale: (any TailscaleJoinDeciding)?
    private let isPresented: Binding<Bool>?
    private let onDismiss: (() -> Void)?
    @State private var ownPresented = false

    init(
        kinds: DeviceApprovalKinds,
        client: (any GatewayPairingApproving)?,
        tailscale: (any TailscaleJoinDeciding)? = nil,
        isPresented: Binding<Bool>? = nil,
        onDismiss: (() -> Void)? = nil
    ) {
        self.kinds = kinds
        self.client = client
        self.tailscale = tailscale
        self.isPresented = isPresented
        self.onDismiss = onDismiss
    }

    var body: some View {
        let presented = isPresented ?? $ownPresented
        if kinds.any {
            Button(PairingApprovalPresentation.title, systemImage: "checkmark.shield") { presented.wrappedValue = true }
                .accessibilityIdentifier("devices.pairingRequests")
                .sheet(
                    isPresented: presented,
                    onDismiss: {
                        // The home banner counts what is still waiting, not what was just decided.
                        PendingPairingRequests.shared.requestRefresh()
                        onDismiss?()
                    },
                    content: {
                        GatewayPairingApprovalView(
                            client: kinds.cloud ? client : nil,
                            tailscale: kinds.tailscale ? tailscale : nil,
                            focus: PendingPairingRequests.shared.focusedRequestId
                        )
                        .omnesisColorScheme()
                    }
                )
        }
    }
}

// MARK: - Previews

#if DEBUG
@available(iOS 17.0, *)
#Preview("Devices — list") {
    NavigationStack {
        DevicesView(
            previewDevices: PreviewMocks.devices,
            previewTokens: PreviewMocks.deviceTokens
        )
    }
    .environment(AppStore.preview())
}

@available(iOS 17.0, *)
#Preview("Devices — signed-in devices") {
    NavigationStack {
        DevicesView(
            previewDevices: PreviewMocks.devicesWithSignInJoins,
            previewTokens: PreviewMocks.deviceTokens
        )
    }
    .environment(AppStore.preview())
}

@available(iOS 17.0, *)
#Preview("Devices — Waiting for your OK entry") {
    NavigationStack {
        Theme.bgPrimary.ignoresSafeArea()
            .navigationTitle("Devices")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    GatewayPairingRequestsButton(
                        kinds: DeviceApprovalKinds(cloud: true, tailscale: true),
                        client: PreviewMocks.pairingRequestsWithTrust,
                        tailscale: PreviewMocks.tailscaleJoinRequestsTwo
                    )
                }
            }
    }
}

@available(iOS 17.0, *)
#Preview("Devices — with a revoked device") {
    NavigationStack {
        DevicesView(
            previewDevices: PreviewMocks.devicesWithRevoked,
            previewTokens: PreviewMocks.deviceTokens
        )
    }
    .environment(AppStore.preview())
}
#endif
#endif
