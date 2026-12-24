// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// Device-management screen — mirrors the portal's Settings → Devices tab
/// (`packages/gateway/portal/js/views/devices.js`).
///
/// Lists every paired device with its kind, live-connection state, paired / activity
/// times, and — expanded inline — the credentials (tokens) minted for it,
/// each showing its scopes and created / last-used times. Reached from the
/// Settings Gateway card.
///
/// Beyond listing, this surface mutates: update a device or check its health,
/// take back a phone's relay access, revoke a token or a device, forget a
/// revoked device (each destructive action behind a confirm), and pair a new
/// device (one-time code + generated QR). Extra credentials are
/// issued from the CLI, so the card only points there. All transport rides
/// the admin-scoped `/admin/*` surface the portal consumes; each mutation
/// refreshes the list and the latest action owns the notice banner.
///
/// Reached from Settings → Gateway, so it participates in Settings' navigation
/// stack and uses an explicit Settings back control to return there.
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
    @State private var repairTarget: DeviceRecord?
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
            .navigationBarBackButtonHidden(true)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    SettingsBackButton()
                }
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
            .sheet(item: $repairTarget) { device in
                PairDeviceView(repairTarget: device)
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
                onExpand: { deviceId in await loadTokens(for: deviceId) },
                onRevokeToken: { tokenId, deviceId in try await revokeToken(tokenId, deviceId: deviceId) },
                onRevokeDevice: { device, signIn in try await revokeDevice(device, stopTrusting: signIn) },
                onForgetImpact: { device in
                    guard let client = store.admin else { throw URLError(.cannotConnectToHost) }
                    return try await client.forgetDeviceImpact(id: device.id)
                },
                onForgetDevice: { device, data, fingerprint in
                    try await forgetDevice(device, data: data, fingerprint: fingerprint)
                },
                onRepairDevice: { device in repairTarget = device },
                onAccessLevelChanged: store.takesOwnerActions ? { await load() } : nil,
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
        return "Token revoked."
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
        return "Forgot \(device.name)."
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

// MARK: - List (shared with the preview wrapper)

/// Pure layout over a fixed `devices` array (+ a per-device token map) so
/// the snapshot test exercises the same view tree the live screen renders.
/// `onExpand` is called the first time a device row opens, so the wiring
/// view can lazily fetch that device's tokens. The mutation closures
/// (`onRevokeToken` / `onRevokeDevice` / `onForgetDevice`) are
/// supplied by the wiring view; this view owns the last-action-wins notice
/// banner + confirm state.
@available(iOS 17.0, *)
struct DevicesList: View {
    let devices: [DeviceRecord]
    /// Device backing the current app session — pinned as "This device".
    var thisDeviceId: String?
    let tokensByDevice: [String: [TokenRecord]]
    var onExpand: (String) async -> Void = { _ in }
    /// Revoke a token; returns the banner text or throws.
    var onRevokeToken: (String, String) async throws -> String = { _, _ in "" }
    /// Revoke a device; returns the banner text or throws.
    var onRevokeDevice: (DeviceRecord, TrustedSignIn?) async throws -> DeviceCareAnswer
    var onForgetImpact: (DeviceRecord) async throws -> DeviceForgetImpact
    var onForgetDevice: (DeviceRecord, DeviceForgetData, String) async throws -> String
    var onRepairDevice: (DeviceRecord) -> Void = { _ in }
    /// Set where this phone may choose an integration's access level; called once one changed.
    var onAccessLevelChanged: (() async -> Void)?
    let care: DevicesListCare

    @State private var notice: Notice?
    /// Other paired devices are collapsed by default to keep the list compact.
    @State private var showOther: Bool
    /// Device queued for a revoke confirm.
    @State private var revokeDeviceConfirm: DeviceRecord?
    /// Devices queued for an update confirm.
    @State private var updateConfirm: [DeviceRecord]?
    /// Phone queued for a relay-withdrawal confirm.
    @State private var withdrawConfirm: DeviceRecord?
    /// Revoked device queued for a forget confirm.
    @State private var forgetDeviceConfirm: DeviceRecord?
    @State private var forgetImpact: DeviceForgetImpact?
    /// (tokenId, deviceId) queued for a revoke confirm.
    @State private var revokeTokenConfirm: TokenRef?
    @State private var busy = false

    /// A mutation's result. `deviceId` is the card the message belongs to:
    /// a refusal is rendered inside that device's card, because the only
    /// affordance that can produce one sits in a group the user had to scroll
    /// to and expand, and a banner pinned to the top of the scroll content
    /// would paint off-screen. A message about no single card — a success,
    /// which removes or rewrites the row it concerned — has none and rides
    /// the banner.
    private struct Notice: Equatable {
        let ok: Bool
        let text: String
        var deviceId: String?
    }

    private struct TokenRef: Identifiable, Equatable {
        let tokenId: String
        let deviceId: String
        var id: String {
            tokenId
        }
    }

    /// Preview/snapshot seam: a card-scoped refusal the list starts with, so
    /// the surface a failed mutation produces renders without a gateway.
    struct SeededFailure {
        let deviceId: String
        let text: String
    }

    init(
        devices: [DeviceRecord],
        thisDeviceId: String? = nil,
        tokensByDevice: [String: [TokenRecord]],
        onExpand: @escaping (String) async -> Void = { _ in },
        onRevokeToken: @escaping (String, String) async throws -> String = { _, _ in "" },
        onRevokeDevice: @escaping (DeviceRecord, TrustedSignIn?) async throws -> DeviceCareAnswer = { _, _ in
            throw URLError(.cannotConnectToHost)
        },
        onForgetImpact: @escaping (DeviceRecord) async throws -> DeviceForgetImpact = { _ in
            throw URLError(.cannotConnectToHost)
        },
        onForgetDevice: @escaping (DeviceRecord, DeviceForgetData, String) async throws -> String = { _, _, _ in "" },
        onRepairDevice: @escaping (DeviceRecord) -> Void = { _ in },
        onAccessLevelChanged: (() async -> Void)? = nil,
        care: DevicesListCare? = nil,
        startOtherExpanded: Bool = false,
        seededFailure: SeededFailure? = nil
    ) {
        self.devices = devices
        self.thisDeviceId = thisDeviceId
        self.tokensByDevice = tokensByDevice
        self.onExpand = onExpand
        self.onRevokeToken = onRevokeToken
        self.onRevokeDevice = onRevokeDevice
        self.onForgetImpact = onForgetImpact
        self.onForgetDevice = onForgetDevice
        self.onRepairDevice = onRepairDevice
        self.onAccessLevelChanged = onAccessLevelChanged
        self.care = care ?? DevicesListCare(model: DeviceCareModel())
        self._showOther = State(initialValue: startOtherExpanded)
        self._notice = State(
            initialValue: seededFailure.map { Notice(ok: false, text: $0.text, deviceId: $0.deviceId) }
        )
    }

    var body: some View {
        if devices.isEmpty {
            emptyState
        } else {
            ScrollView {
                LazyVStack(alignment: .leading, spacing: Theme.Spacing.md) {
                    statsBar
                    fleetActions
                    if let notice, notice.deviceId == nil {
                        noticeBanner(notice)
                    }
                    let grouped = DeviceGrouping.group(devices, thisDeviceId: thisDeviceId)
                    if let thisDevice = grouped.thisDevice {
                        groupHeader("This device", count: nil)
                        deviceCard(thisDevice, isThis: true)
                    }
                    groupHeader("Live connections", count: grouped.live.count)
                    if grouped.live.isEmpty {
                        Text("No other live connections right now.")
                            .scaledFont(size: 12)
                            .foregroundStyle(Theme.textMuted)
                    } else {
                        ForEach(grouped.live) { device in
                            deviceCard(device, isThis: false)
                        }
                    }
                    if !grouped.other.isEmpty {
                        otherToggle(count: grouped.other.count)
                        if showOther {
                            ForEach(grouped.other) { device in
                                deviceCard(device, isThis: false)
                            }
                        }
                    }
                    footerNote
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(Theme.Spacing.lg)
            }
            .sheet(item: $revokeDeviceConfirm) { device in
                RevokeDeviceSheet(
                    device: device,
                    signIn: care.ownerActions ? TrustedSignIn(device.enrollment) : nil,
                    onRevoke: { signIn in
                        run("Revoke failed: ", deviceId: device.id) { try await onRevokeDevice(device, signIn) }
                    }
                )
            }
            .modifier(DeviceCareAlerts(
                target: care.model.target,
                update: $updateConfirm,
                withdraw: $withdrawConfirm,
                onUpdate: { devices in
                    run(deviceId: devices.count == 1 ? devices[0].id : nil) { try await care.onUpdate(devices) }
                },
                onWithdraw: { device in run(deviceId: device.id) { try await care.onWithdrawRelay(device) } }
            ))
            .sheet(item: $forgetDeviceConfirm) { device in
                if let forgetImpact {
                    ForgetDeviceConfirmation(
                        device: device,
                        impact: forgetImpact,
                        onRefresh: { try await onForgetImpact(device) },
                        onForget: { data, fingerprint in
                            let text = try await onForgetDevice(device, data, fingerprint)
                            notice = Notice(ok: true, text: text)
                        }
                    )
                    .omnesisColorScheme()
                }
            }
            .alert(
                "Revoke token?",
                isPresented: Binding(
                    get: { revokeTokenConfirm != nil },
                    set: { if !$0 { revokeTokenConfirm = nil } }
                ),
                presenting: revokeTokenConfirm
            ) { ref in
                Button("Revoke", role: .destructive) { runRevokeToken(ref) }
                Button("Cancel", role: .cancel) {}
            } message: { _ in
                Text("Any process still using this token will start getting 401s on its next request.")
            }
        }
    }

    private func deviceCard(_ device: DeviceRecord, isThis: Bool) -> some View {
        DeviceCard(
            device: device,
            isThis: isThis,
            tokens: tokensByDevice[device.id],
            failure: failure(for: device),
            onExpand: { await onExpand(device.id) },
            onRevokeDevice: { revokeDeviceConfirm = device },
            onForgetDevice: { prepareForgetDevice(device) },
            onRepairDevice: { onRepairDevice(device) },
            onRevokeToken: { tokenId in
                revokeTokenConfirm = TokenRef(tokenId: tokenId, deviceId: device.id)
            },
            mutationsDisabled: busy,
            onAccessLevelChanged: onAccessLevelChanged,
            care: DeviceCardCare(
                health: care.model.health?[device.id],
                asking: care.model.asking,
                managedReason: care.managed.flatMap { $0.keepsDevicePaired(device.id) ? $0.reason : nil },
                canUpdate: care.model.target != nil && device.acceptsUpdate,
                onUpdate: { updateConfirm = [device] },
                onRunHealth: { runHealth(device.id) },
                onWithdrawRelay: { withdrawConfirm = device }
            )
        )
    }

    /// The last action's message when it failed on this device — the card is
    /// where it belongs, so it lands where the action was taken.
    private func failure(for device: DeviceRecord) -> String? {
        guard let notice, !notice.ok, notice.deviceId == device.id else { return nil }
        return notice.text
    }

    private func groupHeader(_ title: String, count: Int?) -> some View {
        HStack(spacing: 8) {
            Text(title.uppercased())
                .scaledFont(size: 11, weight: .semibold)
                .tracking(0.5)
                .foregroundStyle(Theme.textMuted)
            if let count {
                countPill(count)
            }
            Spacer(minLength: 0)
        }
        .padding(.top, Theme.Spacing.sm)
    }

    private func countPill(_ n: Int) -> some View {
        Text("\(n)")
            .scaledFont(size: 11, weight: .medium)
            .foregroundStyle(Theme.textSecondary)
            .monospacedDigit()
            .padding(.horizontal, 7)
            .padding(.vertical, 1)
            .background(Theme.bgTertiary)
            .clipShape(Capsule())
    }

    private func otherToggle(count: Int) -> some View {
        Button {
            withAnimation(.easeInOut(duration: 0.15)) { showOther.toggle() }
        } label: {
            HStack(spacing: 8) {
                Image(systemName: showOther ? "chevron.down" : "chevron.right")
                    .font(.system(size: 10, weight: .semibold))
                    .foregroundStyle(Theme.textMuted)
                Text("OTHER DEVICES")
                    .scaledFont(size: 11, weight: .semibold)
                    .tracking(0.5)
                    .foregroundStyle(Theme.textMuted)
                countPill(count)
                Spacer(minLength: 0)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .padding(.top, Theme.Spacing.sm)
    }

    /// The actions that reach several devices at once.
    @ViewBuilder
    private var fleetActions: some View {
        let updatable = care.model.target == nil ? [] : devices.filter(\.acceptsUpdate)
        if care.model.health != nil || !updatable.isEmpty {
            HStack(spacing: Theme.Spacing.lg) {
                if care.model.health != nil {
                    DeviceCardButton(title: DeviceCareCopy.healthRunAll) { runHealth(nil) }
                        .disabled(busy || care.model.asking)
                }
                if !updatable.isEmpty {
                    DeviceCardButton(title: DeviceCareCopy.updateAll(updatable.count)) { updateConfirm = updatable }
                        .disabled(busy)
                }
            }
        }
    }

    /// Runs an action and shows how it ended: a refusal in the card of the
    /// device it concerns, anything else above the list.
    private func run(_ prefix: String = "", deviceId: String?, _ action: @escaping () async throws -> DeviceCareAnswer?) {
        busy = true
        notice = nil
        Task {
            defer { busy = false }
            do {
                guard let answer = try await action() else { return }
                notice = Notice(ok: answer.ok, text: answer.text, deviceId: answer.ok ? nil : deviceId)
            } catch {
                notice = Notice(ok: false, text: prefix + deviceGatewayMessage(error), deviceId: deviceId)
            }
        }
    }

    private func runHealth(_ deviceId: String?) {
        run(deviceId: deviceId) { try await care.onRunHealth(deviceId) }
    }

    private func prepareForgetDevice(_ device: DeviceRecord) {
        guard !busy else { return }
        busy = true
        notice = nil
        Task {
            defer { busy = false }
            do {
                forgetImpact = try await onForgetImpact(device)
                forgetDeviceConfirm = device
            } catch {
                notice = Notice(ok: false, text: "Cannot review device sources: \(deviceGatewayMessage(error))", deviceId: device.id)
            }
        }
    }

    private func runRevokeToken(_ ref: TokenRef) {
        busy = true
        notice = nil
        Task {
            defer { busy = false }
            do {
                notice = try await Notice(ok: true, text: onRevokeToken(ref.tokenId, ref.deviceId))
            } catch {
                notice = Notice(
                    ok: false,
                    text: "Revoke failed: \(deviceGatewayMessage(error))",
                    deviceId: ref.deviceId
                )
            }
        }
    }

    private func noticeBanner(_ notice: Notice) -> some View {
        Text(notice.text)
            .scaledFont(size: 12)
            .foregroundStyle(notice.ok ? Theme.success : Theme.danger)
            .padding(Theme.Spacing.sm)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background((notice.ok ? Theme.success : Theme.danger).opacity(0.10))
            .overlay(
                RoundedRectangle(cornerRadius: Theme.Radius.medium)
                    .stroke((notice.ok ? Theme.success : Theme.danger).opacity(0.4), lineWidth: 1)
            )
            .clipShape(RoundedRectangle(cornerRadius: Theme.Radius.medium))
    }

    private var emptyState: some View {
        VStack(spacing: 10) {
            Image(systemName: "laptopcomputer.and.iphone")
                .font(.system(size: 36))
                .foregroundStyle(Theme.textMuted)
            Text("No devices")
                .font(.headline)
                .foregroundStyle(Theme.textPrimary)
            Text("Paired phones, collectors, and CLI sessions show up here once they connect to the gateway.")
                .font(.footnote)
                .multilineTextAlignment(.center)
                .foregroundStyle(Theme.textSecondary)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .padding()
    }

    private var statsBar: some View {
        let live = DeviceGrouping.liveConnectionCount(devices)
        let revoked = DeviceGrouping.revokedCount(devices)
        return HStack(spacing: Theme.Spacing.md) {
            statChip(value: devices.count, label: devices.count == 1 ? "device" : "devices")
            statChip(value: live, label: live == 1 ? "live connection" : "live connections")
            if revoked > 0 {
                statChip(value: revoked, label: "revoked")
            }
            Spacer(minLength: 0)
        }
    }

    private func statChip(value: Int, label: String) -> some View {
        HStack(spacing: 4) {
            Text("\(value)")
                .scaledFont(size: 13, weight: .semibold)
                .foregroundStyle(Theme.textPrimary)
                .monospacedDigit()
            Text(label)
                .scaledFont(size: 12)
                .foregroundStyle(Theme.textMuted)
        }
    }

    private var footerNote: some View {
        Text("Tap a device to see its credentials.")
            .scaledFont(size: 11)
            .foregroundStyle(Theme.textMuted)
            .padding(.top, Theme.Spacing.sm)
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
