// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Omnesis
import SwiftUI

/// One device as the Devices page shows it. Decoded from the device roster, which carries more
/// than the store's summary: when it was last seen and when it joined.
struct DesktopDeviceRow: Decodable, Identifiable, Equatable {
    let id: String
    let name: String
    let kind: String
    let online: Bool?
    let revokedAt: Double?
    let needsPairing: Bool?
    let pairedAt: Double?
    let lastSeenAt: Double?

    /// The gateway validates the trimmed name in JavaScript UTF-16 units and rejects Unicode Cc.
    static func renameValue(_ draft: String) -> String? {
        let name = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard (1...64).contains(name.utf16.count),
              !name.unicodeScalars.contains(where: { $0.properties.generalCategory == .control }) else { return nil }
        return name
    }

    var removed: Bool {
        revokedAt != nil && needsPairing != true
    }

    /// The store's summary of a device, until the full roster arrives.
    init(_ device: DesktopDevice) {
        self.init(
            id: device.id, name: device.name, kind: device.kind, online: device.online, revokedAt: device.revokedAt,
            needsPairing: device.needsPairing, pairedAt: nil, lastSeenAt: nil
        )
    }

    init(
        id: String, name: String, kind: String, online: Bool?, revokedAt: Double?, needsPairing: Bool?, pairedAt: Double?,
        lastSeenAt: Double?
    ) {
        self.id = id
        self.name = name
        self.kind = kind
        self.online = online
        self.revokedAt = revokedAt
        self.needsPairing = needsPairing
        self.pairedAt = pairedAt
        self.lastSeenAt = lastSeenAt
    }

    var status: (DesktopStatusKind, String) {
        if needsPairing == true { return (.attention, "Needs reconnecting") }
        if revokedAt != nil { return (.off, "Removed") }
        if online == true { return (.ready, "Online") }
        return (.off, "Offline")
    }

    var kindName: String {
        DesktopDeviceKind(rawValue: kind)?.title ?? "Device"
    }

    /// Its platform's mark, or a laptop or desktop for a computer (`laptop` is this Mac's own answer).
    @MainActor
    func art(isThisMac: Bool = false, laptop: Bool? = nil) -> DesktopIdentityArt {
        DesktopDeviceIcon.art(kind: isThisMac ? "collector" : kind, name: name, thisMac: isThisMac, laptop: laptop)
    }

    func detail(isThisMac: Bool, now: Date = Date()) -> String {
        if needsPairing == true { return "Reconnect it to keep its sources updating" }
        if online == true { return isThisMac ? "This Mac" : kindName }
        let seen = DesktopFriendlyDate.relative(lastSeenAt.map { Date(timeIntervalSince1970: $0 / 1000) }, now: now)
        return [isThisMac ? "This Mac" : kindName, seen.map { "last seen \($0)" }].compactMap { $0 }.joined(separator: " · ")
    }
}

/// The kinds of device people connect, with their plain names and icons.
enum DesktopDeviceKind: String, CaseIterable, Identifiable {
    case ios, android, collector, browser, portal, cli, integration, agent

    var id: String {
        rawValue
    }

    var title: String {
        switch self {
        case .ios: "iPhone"
        case .android: "Android phone"
        case .collector: "Computer"
        case .browser: "Browser extension"
        case .portal: "Web browser"
        case .cli: "Command line"
        case .integration: "App integration"
        case .agent: "Assistant"
        }
    }

    var symbol: String {
        switch self {
        case .ios: "iphone"
        case .android: "candybarphone"
        case .collector: "desktopcomputer"
        case .browser: "puzzlepiece.extension"
        case .portal: "safari"
        case .cli: "terminal"
        case .integration: "app.connected.to.app.below.fill"
        case .agent: "sparkles"
        }
    }

    var isPhone: Bool {
        self == .ios || self == .android
    }
}

@MainActor @Observable
final class DesktopDevicesModel {
    var devices: [DesktopDeviceRow] = []
    var loaded = false
    var failure: String?
    var actionFailure: String?

    init(devices: [DesktopDeviceRow] = [], loaded: Bool = false) {
        self.devices = devices
        self.loaded = loaded
    }

    var active: [DesktopDeviceRow] {
        devices.filter { !$0.removed }.sorted { lhs, rhs in
            if (lhs.needsPairing == true) != (rhs.needsPairing == true) { return lhs.needsPairing == true }
            if (lhs.online == true) != (rhs.online == true) { return lhs.online == true }
            return lhs.name.localizedCaseInsensitiveCompare(rhs.name) == .orderedAscending
        }
    }

    var removed: [DesktopDeviceRow] {
        devices.filter(\.removed)
    }

    /// Show this Mac once, through its collector once paired or through the app on a library-only Mac.
    func people(appDeviceId: String?, thisMac: String?) -> [DesktopDeviceRow] {
        active.filter { device in
            if device.kind == "cli", device.name == "bootstrap" { return false }
            return device.id != appDeviceId || device.id == thisMac
        }
    }

    func load(context: DesktopAPIContext) async {
        do {
            let page: DesktopAPI.Rows<DesktopDeviceRow> = try await context.request("GET", "admin/devices")
            guard !Task.isCancelled else { return }
            devices = page.items
            failure = nil
        } catch {
            guard !DesktopPlainFailure.isCancellation(error) else { return }
            if devices.isEmpty { failure = DesktopPlainFailure.message(error, fallback: "Your devices could not be loaded.") }
        }
        loaded = true
    }

    func rename(_ device: DesktopDeviceRow, to name: String, context: DesktopAPIContext) async {
        do {
            try await context.mutate("PATCH", "admin/devices/\(pathPart(device.id))", body: ["name": name])
            actionFailure = nil
            await load(context: context)
        } catch {
            actionFailure = Self.failure(error, fallback: "This device could not be renamed. Try another name.")
        }
    }

    func remove(_ device: DesktopDeviceRow, context: DesktopAPIContext) async {
        do {
            try await context.perform { try await $0.admin.revokeDevice(id: device.id) }
            actionFailure = nil
            await load(context: context)
        } catch {
            actionFailure = Self.failure(error, fallback: "\(device.name) could not be removed. Try again.")
        }
    }

    /// What forgetting `device` would leave without a computer to collect it. Nil when it collected nothing.
    func leaving(_ device: DesktopDeviceRow, context: DesktopAPIContext) async -> DeviceForgetImpact? {
        do {
            let impact = try await DesktopDeviceLeaving.impact(of: device.id, context: context)
            actionFailure = nil
            return impact?.hasSources == true ? impact : nil
        } catch {
            actionFailure = Self.failure(error, fallback: "Omnesis couldn’t check what \(device.name) collected. Try again.")
            return nil
        }
    }

    func forget(_ device: DesktopDeviceRow, context: DesktopAPIContext) async {
        do {
            let impact = try await DesktopDeviceLeaving.impact(of: device.id, context: context)
            try await DesktopDeviceLeaving.forget(device.id, impact: impact, data: .keep, context: context)
            actionFailure = nil
            await load(context: context)
        } catch {
            actionFailure = Self.failure(error, fallback: "\(device.name) could not be forgotten. Try again.")
        }
    }

    static func failure(_ error: Error, fallback: String) -> String {
        if StepUpRefusal(error) == .required { return "Confirm it’s you on your library’s secure page, then try again." }
        if StepUpRefusal(error) == .unavailable { return "Your library’s security lock is on. Make this change on the computer that keeps your library." }
        if case .refusal(409, _, _)? = error as? DesktopAPIError { return "Another device already has that name." }
        return DesktopPlainFailure.message(error, fallback: fallback)
    }
}

/// A device being forgotten and what it collected.
struct DesktopLeavingDevice: Identifiable {
    let device: DesktopDeviceRow
    let impact: DeviceForgetImpact
    var id: String { device.id }
}

/// Devices: every phone and computer that uses your library, with what to do when one needs you.
struct DesktopDevicesView: View {
    @Environment(DesktopStore.self) private var store
    @Environment(\.scenePhase) private var scenePhase
    @State private var model: DesktopDevicesModel
    @State private var adding = false
    @State private var reconnecting: DesktopDeviceRow?
    @State private var renaming: DesktopDeviceRow?
    @State private var newName = ""
    @State private var removing: DesktopDeviceRow?
    @State private var forgetting: DesktopDeviceRow?
    /// Forgetting a device that collected, once its sources are known.
    @State private var leaving: DesktopLeavingDevice?
    /// One action per device at a time; its row says it is working, then done.
    @StateObject private var running = DesktopActionRunner()
    @State private var runningWords: [String: (working: String, done: String)] = [:]

    @MainActor init(model: DesktopDevicesModel? = nil) {
        _model = State(initialValue: model ?? DesktopDevicesModel())
    }

    private var context: DesktopAPIContext? {
        store.apiContext
    }

    private var thisMac: String? {
        let connection = store.api?.connection
        return store.state.usesLibraryOnly ? connection?.deviceId : connection?.collectorDeviceId
    }

    private var listed: [DesktopDeviceRow] {
        model.people(appDeviceId: store.api?.connection.deviceId, thisMac: thisMac)
    }

    var body: some View {
        let empty = model.loaded && model.failure == nil && listed.isEmpty
        DesktopPage(title: "Devices", subtitle: "Phones and computers that use your library.") {
            if !empty {
                Button { adding = true } label: { Label("Connect a Device", systemImage: "plus") }
                    .buttonStyle(DesktopButtonStyle(primary: true)).accessibilityIdentifier("devices-connect")
            }
        } content: {
            DesktopWaitingDevices()
            if let failure = model.actionFailure { DesktopInlineFailure(message: failure) }
            if let failure = model.failure {
                DesktopInlineFailure(message: failure)
            } else if !model.loaded {
                DesktopLoadingRows(count: 3)
            } else if listed.isEmpty {
                DesktopEmptyState(
                    symbol: "laptopcomputer.and.iphone",
                    title: "Use your library everywhere",
                    message: "Connect your phone or another computer to ask, search and add notes from there."
                ) {
                    Button("Connect a Device") { adding = true }.buttonStyle(DesktopButtonStyle(primary: true))
                        .accessibilityIdentifier("devices-connect")
                }
            } else {
                DesktopRowList(items: listed) { device in row(device) }
            }
            if !model.removed.isEmpty {
                DesktopSection(title: "Removed", footnote: "Removed devices can no longer reach your library.") {
                    DesktopRowList(items: model.removed) { device in
                        DesktopListRow(title: device.name, detail: device.kindName, art: device.art(), status: actionStatus(device)) {
                            DesktopRowMenu(label: "Actions for \(device.name)") {
                                Button("Forget…", role: .destructive) { reviewForgetting(device) }
                            }.disabled(running.isWorking(device.id))
                        }
                    }
                }
            }
        }
        .desktopPage(isPresented: $adding) { DesktopAddDeviceView().environment(store) }
        .desktopPage(item: $leaving) { leaving in
            DesktopForgetDeviceView(device: leaving.device, impact: leaving.impact) {
                context?.run { scope in await model.load(context: scope) }
            }.environment(store)
        }
        .desktopPage(item: $reconnecting) { device in DesktopReconnectDeviceView(device: device).environment(store) }
        .alert("Rename \(renaming?.name ?? "")", isPresented: Binding(get: { renaming != nil }, set: { if !$0 { renaming = nil } })) {
            TextField("Name", text: $newName)
            Button("Rename") {
                if let device = renaming, let context, let name = DesktopDeviceRow.renameValue(newName) {
                    act(device, working: "Renaming…", done: "Renamed") { await model.rename(device, to: name, context: $0) }
                }
            }.disabled(DesktopDeviceRow.renameValue(newName) == nil)
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Use a unique name up to 64 characters. Some symbols count twice.")
        }
        .confirmationDialog("Remove \(removing?.name ?? "")?", isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } }),
                            titleVisibility: .visible, presenting: removing) { device in
            Button("Remove", role: .destructive) { act(device, working: "Removing…", done: "Removed") { await model.remove(device, context: $0) } }
            Button("Cancel", role: .cancel) {}
        } message: { _ in
            Text("It stops reaching your library right away. What it already added stays in your library.")
        }
        .confirmationDialog("Forget \(forgetting?.name ?? "")?", isPresented: Binding(get: { forgetting != nil }, set: { if !$0 { forgetting = nil } }),
                            titleVisibility: .visible, presenting: forgetting) { device in
            Button("Forget", role: .destructive) { act(device, working: "Forgetting…", done: "Forgotten") { await model.forget(device, context: $0) } }
            Button("Cancel", role: .cancel) {}
        } message: { _ in
            Text("It disappears from this list for good.")
        }
        .task(id: store.apiContextEpoch) {
            if let context { await DesktopPlatformMarks.shared.load(context) }
        }
        .task(id: store.apiContextEpoch) {
            if !model.loaded, !store.devices.isEmpty {
                model.devices = store.devices.map(DesktopDeviceRow.init)
                model.loaded = true
            }
            guard let context else { return }
            while !Task.isCancelled, context.isCurrent {
                await model.load(context: context)
                do { try await Task.sleep(for: .seconds(10)) } catch { break }
            }
        }
        .onChange(of: scenePhase) { if scenePhase == .active { context?.run { scope in await model.load(context: scope) } } }
        .onChange(of: adding) { if !adding { context?.run { scope in await model.load(context: scope) } } }
        // A device's request opened from a notification or the strip: its card is the page's first thing.
        .desktopOpensApprovals([.device, .tailscaleJoin]) { _ in }
    }

    private func row(_ device: DesktopDeviceRow) -> some View {
        let isThisMac = device.id == thisMac
        let appOnly = isThisMac && store.state.usesLibraryOnly && device.needsPairing != true
        return DesktopListRow(
            title: device.name,
            detail: appOnly ? "This Mac" : device.detail(isThisMac: isThisMac),
            art: device.art(isThisMac: isThisMac, laptop: store.serverPower.observation?.laptop),
            status: actionStatus(device) ?? (appOnly ? nil : device.status)
        ) {
            if device.needsPairing == true {
                Button("Reconnect") {
                    // This Mac signs in again by itself; another device needs a code from here.
                    if isThisMac, store.state.mode == "joined" { store.openCollecting() } else { reconnecting = device }
                }.buttonStyle(DesktopButtonStyle(primary: true))
                    .accessibilityLabel("Reconnect \(device.name)")
            }
            DesktopRowMenu(label: "Actions for \(device.name)") {
                Button("Rename…") {
                    newName = device.name
                    renaming = device
                }
                if !isThisMac, device.kind != "portal" { Button("Reconnect…") { reconnecting = device } }
                if !isThisMac {
                    Divider()
                    Button("Remove…", role: .destructive) { removing = device }
                }
            }.disabled(running.isWorking(device.id))
        }
        .accessibilityIdentifier("device-row-\(device.name)")
    }

    /// A device that collected needs a choice about what it collected; any other only a confirmation.
    private func reviewForgetting(_ device: DesktopDeviceRow) {
        act(device, working: "Checking…", done: "") { scope in
            let impact = await model.leaving(device, context: scope)
            guard model.actionFailure == nil else { return }
            if let impact { leaving = DesktopLeavingDevice(device: device, impact: impact) } else { forgetting = device }
        }
    }

    /// Runs a device action once at a time: repeat requests while it runs are ignored.
    private func act(_ device: DesktopDeviceRow, working: String, done: String, _ operation: @escaping @MainActor (DesktopAPIContext) async -> Void) {
        guard let context else { return }
        runningWords[device.id] = (working, done)
        running.run(device.id) {
            await operation(context)
            // The model says what failed above the list; the row only stops saying it is working.
            if model.actionFailure != nil { throw CancellationError() }
        }
    }

    /// What a device's row says while its action runs and just after it finished.
    private func actionStatus(_ device: DesktopDeviceRow) -> (DesktopStatusKind, String)? {
        guard let words = runningWords[device.id] else { return nil }
        switch running.phase(device.id) {
        case .working: return (.working, words.working)
        case .done: return words.done.isEmpty ? nil : (.ready, words.done)
        case .idle, .failed: return nil
        }
    }
}

/// A computer or phone asking to join through your Omnesis account, waiting for your answer.
struct DesktopDeviceJoinCard: View {
    @Environment(DesktopStore.self) private var store
    let request: GatewayPairingApprovalRequest

    var body: some View {
        DesktopStatusCard(
            kind: .attention,
            title: "\(request.name) wants to use your library",
            message: Self.message(request),
            icon: AnyView(DesktopIdentityIcon(art: DesktopDeviceIcon.art(kind: request.kind, name: request.name), size: 26))
        ) {
            DesktopActionButton(title: "Deny", workingTitle: "Denying…", doneTitle: "Denied", showsFailure: false) {
                try await decide(false)
            }
            DesktopActionButton(title: "Approve", workingTitle: "Approving…", doneTitle: "Approved", primary: true, showsFailure: false) {
                try await decide(true)
            }
        }
    }

    static func message(_ request: GatewayPairingApprovalRequest) -> String {
        let compare = "Approve only if you are setting it up now and it shows \(request.verificationCode)."
        return request.companion == nil ? compare : "\(compare) \(PairingApprovalPresentation.alsoCollects)"
    }

    /// Sends the answer. A refusal throws so the button shows it failed; the list's notice says why.
    private func decide(_ approve: Bool) async throws {
        guard let context = store.apiContext else {
            throw DesktopAPIError.message("Your library isn’t connected. Try again once it is.")
        }
        switch await store.approvals.decideDevice(request, approve: approve, context: context) {
        case .done: return
        // A passkey the library asks for first is confirmed on its secure page.
        case .needsPasskey(let page): store.openBrowser(page)
        case .failed: throw DesktopAPIError.message(store.approvals.failure ?? "\(request.name) could not be answered.")
        }
    }
}
