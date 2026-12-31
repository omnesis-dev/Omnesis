// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Omnesis
import SwiftUI

// MARK: - Choose a device

/// Each pairing destination has one card.
struct DesktopAddDeviceView: View {
    @Environment(DesktopStore.self) private var store
    /// Only the phones, when that is what the owner asked to connect.
    var phones = false
    @State private var chosen: DesktopDeviceKind?
    @State private var columns = 2

    /// What a person can connect from here. A browser that only opens the library is not offered: it
    /// sits beside the extension and issues a code the extension refuses, and the Mac app already is
    /// the library's full window. A browser that was connected before still reconnects from its row.
    static let offered: [DesktopDeviceKind] = [.ios, .android, .collector, .browser, .cli]

    static func detail(_ kind: DesktopDeviceKind) -> String {
        switch kind {
        case .ios: "Scan a code with the Omnesis app"
        case .android: "Scan a code with the Omnesis app"
        case .collector: "Another Mac, or a computer without the app"
        case .browser: "Save the pages you read"
        case .portal: "Use your library in any browser"
        case .cli: "For scripts and terminals"
        case .integration, .agent: ""
        }
    }

    var body: some View {
        DesktopPage(
            title: phones ? "Connect your phone" : "Connect a device",
            subtitle: phones ? "Which phone do you use?" : "Choose what you want to connect.",
            width: phones ? DesktopDesignTokens.Layout.readingWidth : DesktopDesignTokens.Layout.generalWidth
        ) {
            DesktopTileGrid(uniformText: true, columnCount: phones ? min(2, columns) : columns) {
                ForEach(Self.offered.filter { !phones || $0.isPhone }) { kind in
                    DesktopIconTile(title: kind.title, detail: Self.detail(kind), art: DesktopDeviceIcon.art(kind: kind.rawValue)) {
                        chosen = kind
                    }.accessibilityIdentifier("connect-device-\(kind.rawValue)")
                }
            }
            .onGeometryChange(for: Int.self) { geometry in
                // Avoid a lone fifth tile at intermediate widths.
                let gap = DesktopDesignTokens.Space.medium
                let capacity = Int((geometry.size.width + gap) / (168 + gap))
                return capacity >= 5 ? 5 : min(3, max(1, capacity))
            } action: { columns = $0 }
        }
        .task(id: store.apiContextEpoch) {
            if let context = store.apiContext { await DesktopPlatformMarks.shared.load(context) }
        }
        .desktopPage(item: $chosen) { kind in
            if kind.isPhone {
                DesktopPhonePairingView(context: store.apiContext, kind: kind.rawValue).environment(store)
            } else {
                DesktopCodePairingView(kind: kind).environment(store)
            }
        }
    }
}

// MARK: - Reconnect

/// Reconnect a device that lost its connection, keeping its sources and history.
struct DesktopReconnectDeviceView: View {
    @Environment(DesktopStore.self) private var store
    let device: DesktopDeviceRow

    var body: some View {
        if let kind = DesktopDeviceKind(rawValue: device.kind), kind.isPhone {
            DesktopPhonePairingView(context: store.apiContext, kind: kind.rawValue, repairing: device).environment(store)
        } else {
            DesktopCodePairingView(kind: DesktopDeviceKind(rawValue: device.kind) ?? .collector, repairing: device).environment(store)
        }
    }
}

// MARK: - One-time code (computers, browsers, command line)

/// The devices as they were when a code was made, revoked ones included, which tells the one that used it.
struct DesktopDeviceBaseline {
    private struct Pairing: Equatable {
        let pairedAt: Double?
        let revokedAt: Double?

        init(_ device: DesktopDevice) {
            pairedAt = device.pairedAt
            revokedAt = device.revokedAt
        }
    }

    private let pairings: [String: Pairing]

    init(_ devices: [DesktopDevice]) {
        pairings = Dictionary(devices.map { ($0.id, Pairing($0)) }) { first, _ in first }
    }

    /// The device that joined since: one that was not there or, for a repair, that one once it is paired again.
    func joined(_ devices: [DesktopDevice], repairing id: String?) -> DesktopDevice? {
        devices.first { device in
            guard device.revokedAt == nil else { return false }
            if let id { return device.id == id && pairings[id] != Pairing(device) }
            return pairings[device.id] == nil
        }
    }
}

@MainActor @Observable
final class DesktopCodePairing {
    private(set) var code: PendingPairing?
    private(set) var failure: String?
    /// The device that joined with this page's code. Nil until that happens.
    private(set) var joined: DesktopDevice?
    /// How often the library is asked whether the code was used.
    var readInterval: Duration = .seconds(2)
    private var observation: Task<Void, Never>?
    /// The attempt issuing a code now; a newer attempt, a closed page or another connection orphans it,
    /// and an orphaned attempt withdraws whatever code it receives.
    private var creating: UUID?
    private var generation = UUID()
    private var presentationClosed = false
    private var issued: (code: String, api: DesktopAPI)?
    private var shownContext: DesktopAPIContext?

    init(code: PendingPairing? = nil) {
        self.code = code
    }

    var working: Bool {
        creating != nil
    }

    /// Issues a fresh code through `context` in place of the current one. Does nothing while a code
    /// is being issued or once the page has closed.
    /// `renewal` replaces a code that ran out by itself and never opens a passkey confirmation.
    func create(kind: String, repairDeviceId: String?, context: DesktopAPIContext, renewal: Bool = false) async {
        guard creating == nil, !presentationClosed else { return }
        let attempt = UUID()
        generation = attempt
        creating = attempt
        defer { if creating == attempt { creating = nil } }
        await withdraw()
        shownContext = context
        failure = nil
        joined = nil
        do {
            let before = await Self.devices(kind: kind, context: context)
            guard generation == attempt, !presentationClosed else { return }
            let pending = try await context.perform(discard: { code, api in await Self.revoke(code.pairingCode, api: api) }) {
                try await (renewal ? $0.admin : $0.stepUpAdmin).createPairing(kind: kind, repairDeviceId: repairDeviceId)
            }
            guard generation == attempt, !presentationClosed else {
                await Self.revoke(pending.pairingCode, api: context.api)
                return
            }
            code = pending
            issued = (pending.pairingCode, context.api)
            observe(pending, kind: kind, repairDeviceId: repairDeviceId, before: before, attempt: attempt, context: context)
        } catch {
            guard generation == attempt, !DesktopPlainFailure.isCancellation(error) else { return }
            failure = DesktopStepUpMessage.pairing(error, device: "device", renewal: renewal)
                ?? DesktopPlainFailure.message(error, fallback: "A code could not be created. Try again.")
        }
    }

    /// Asks the library until the code runs out which device used it. The list does not say which code a device
    /// used, so one counts as joined only when it differs from what was there before.
    private func observe(
        _ code: PendingPairing, kind: String, repairDeviceId: String?, before: [DesktopDevice]?, attempt: UUID, context: DesktopAPIContext
    ) {
        observation = context.run { [weak self, readInterval] scope in
            var baseline = before.map(DesktopDeviceBaseline.init)
            while Date().timeIntervalSince1970 * 1000 < Double(code.expiresAt) {
                do { try await Task.sleep(for: readInterval) } catch { return }
                let devices = await Self.devices(kind: kind, context: scope)
                guard let self, self.generation == attempt, !Task.isCancelled else { return }
                guard let devices else { continue }
                guard let known = baseline else {
                    baseline = DesktopDeviceBaseline(devices)
                    continue
                }
                guard let device = known.joined(devices, repairing: repairDeviceId) else { continue }
                // The code did its job: there is nothing left to withdraw.
                self.issued = nil
                self.code = nil
                self.joined = device
                return
            }
        }
    }

    /// The devices of `kind`, or nil when they could not be read.
    private static func devices(kind: String, context: DesktopAPIContext) async -> [DesktopDevice]? {
        try? await context.perform { try await $0.devices() }.filter { $0.kind == kind }
    }

    /// Drops what an earlier connection issued when the app's connection changes; its code is withdrawn.
    func follow(_ context: DesktopAPIContext?) async {
        guard let shownContext, shownContext !== context else { return }
        self.shownContext = nil
        generation = UUID()
        creating = nil
        failure = nil
        joined = nil
        await withdraw()
    }

    /// Closes the page for good: its code is withdrawn, and so is one that arrives later.
    func close() async {
        presentationClosed = true
        generation = UUID()
        creating = nil
        await withdraw()
    }

    private func withdraw() async {
        observation?.cancel()
        observation = nil
        code = nil
        guard let issued else { return }
        self.issued = nil
        await Self.revoke(issued.code, api: issued.api)
    }

    private static func revoke(_ code: String, api: DesktopAPI) async {
        do {
            try await api.mutate("DELETE", "admin/devices/pair", body: ["pairingCode": code])
        } catch {
            desktopLibraryLog.info("An unused pairing code will expire on its own: \(String(describing: error), privacy: .private)")
        }
    }
}

struct DesktopCodePairingView: View {
    @Environment(DesktopStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let kind: DesktopDeviceKind
    var repairing: DesktopDeviceRow?
    @State private var pairing: DesktopCodePairing
    @State private var connections = DesktopConnections()
    @State private var reviewingHold = false
    @State private var openedDevice: DesktopDevicePage?
    /// Signing in on another Mac needs no pairing code. A code is for an explicitly chosen
    /// installation without the app, and that choice belongs to this library connection only.
    @State private var loadedEpoch: UInt64?
    @State private var computerCodeEpoch: UInt64?
    @State private var addressRetry = 0

    private struct Request: Equatable {
        let epoch: UInt64
        let advanced: Bool
        let retry: Int
    }

    private var advanced: Bool {
        kind == .collector && repairing == nil && computerCodeEpoch == store.apiContextEpoch
    }

    /// Whether what is connected needs the library's address beside its code. A computer that reconnects already has it.
    private var needsAddress: Bool {
        kind != .collector || advanced
    }

    private var addressReady: Bool {
        if connections.gatewayOrigin != nil { return connections.readiness == .ready }
        return !advanced && address != nil && !connections.waitingForAddress
    }

    private var addressFailure: String? {
        if connections.waitingForAddress { return nil }
        if connections.readiness == .notConnected { return connections.readiness?.message }
        return connections.failure
    }

    /// Setup on this Mac says what is wrong with the library's address, and repairs it.
    private var repairsHere: Bool {
        store.state.mode == "home" && connections.readiness?.needsRepair == true
    }

    private var offersMacSignIn: Bool {
        kind == .collector && repairing == nil && computerCodeEpoch != store.apiContextEpoch
    }

    @MainActor init(kind: DesktopDeviceKind, repairing: DesktopDeviceRow? = nil, pairing: DesktopCodePairing? = nil) {
        self.kind = kind
        self.repairing = repairing
        _pairing = State(initialValue: pairing ?? DesktopCodePairing())
    }

    /// The address another device uses: the secure Omnesis address when there is one, otherwise
    /// this library's own address when it is reachable from elsewhere.
    private var address: String? {
        if let origin = connections.gatewayOrigin { return origin.absoluteString }
        guard let url = store.api?.connection.url, url.scheme == "https",
              !["localhost", "127.0.0.1", "::1", "[::1]"].contains(url.host ?? "") else { return nil }
        return url.absoluteString
    }

    /// The extension's install link, from the source that declares the browser extension's guide.
    private var extensionInstall: (label: String, url: URL)? {
        guard let capture = DesktopAddSourceCatalog.browserCapture(store.descriptors),
              let link = SourceCompanionGuide.read(capture)?.links.first,
              let url = SourceCompanionGuide.safeURL(link.url) else { return nil }
        return (link.label, url)
    }

    private var title: String {
        if let repairing { return "Reconnect \(repairing.name)" }
        switch kind {
        case .collector: return offersMacSignIn ? "Connect another computer" : "Connect without the app"
        case .browser: return "Connect the browser extension"
        case .portal: return "Use your library in a browser"
        case .cli: return "Connect the command line"
        default: return "Connect \(kind.title)"
        }
    }

    private var steps: [String] {
        let enter = repairing == nil ? "When it asks, enter the code below." : "When it asks to reconnect, enter the code below."
        switch kind {
        case .collector:
            if offersMacSignIn {
                return [
                    "Install and open Omnesis on the other Mac. Choose “Sign In to Omnesis”.",
                    "Use the same Omnesis account and choose whether to collect from that Mac.",
                    "If a request appears here, check that the codes match before you approve it.",
                ]
            }
            if repairing != nil {
                return ["Open Omnesis on the other computer and choose Sign In Again if asked.", "If you use Omnesis without the app, enter the code below when prompted."]
            }
            if pairing.code == nil { return ["Prepare a one-time code for a Mac or Linux computer without the Omnesis app."] }
            return ["Use the command below on a Mac or Linux computer without the Omnesis app.", enter]
        case .browser: return ["Install the Omnesis extension in your browser.", "Open its settings and enter your library’s address.", enter]
        case .portal: return ["On the other computer, open your library’s address in a browser.", enter]
        case .cli: return ["Install the Omnesis command line.", "Copy the command below, paste it into a terminal and press Return."]
        default: return [enter]
        }
    }

    var body: some View {
        DesktopPage(title: title, width: DesktopDesignTokens.Layout.formWidth) {
            if let joined = pairing.joined {
                DesktopStatusCard(kind: .ready, title: "\(joined.name) is connected") {
                    Button("Done") { dismiss() }.buttonStyle(DesktopButtonStyle(primary: true)).keyboardShortcut(.defaultAction)
                        .accessibilityIdentifier("pairing-done")
                }.accessibilityIdentifier("pairing-joined")
            } else {
                waiting
            }
        }
        .onChange(of: pairing.joined?.id) { Task { await store.refresh() } }
        .task(id: Request(epoch: store.apiContextEpoch, advanced: advanced, retry: addressRetry)) {
            await pairing.follow(store.apiContext)
            guard let context = store.apiContext else { return }
            if needsAddress {
                // A code cannot be used without the address. Wait before issuing the credential
                // so its lifetime starts when the person can actually use it.
                await connections.loadReadyAddress(context: context)
                guard addressReady else { return }
            } else {
                await connections.load(context: context)
            }
            guard !Task.isCancelled, context.isCurrent else { return }
            if offersMacSignIn {
                loadedEpoch = context.id
                return
            }
            if pairing.code == nil { await pairing.create(kind: kind.rawValue, repairDeviceId: repairing?.id, context: context) }
        }
        .onDisappear { if !reviewingHold, openedDevice == nil { Task { await pairing.close() } } }
        .desktopDecidesDevices($openedDevice)
        .desktopPage(isPresented: $reviewingHold) {
            if let hold = connections.hold {
                DesktopSecurityHoldPage(hold: hold, evidence: connections.holdEvidence, context: store.apiContext) {
                    if let context = store.apiContext { await connections.load(context: context) }
                }
            }
        }
    }

    /// What to do on the other side, and the code once there is one.
    @ViewBuilder
    private var waiting: some View {
        if let hold = connections.hold { DesktopSecurityHoldBanner(hold: hold) { reviewingHold = true } }
        ForEach(store.approvals.deviceRequests) { request in DesktopDeviceJoinCard(request: request, opened: $openedDevice) }
        DesktopRowGroup {
            ForEach(Array(steps.enumerated()), id: \.offset) { index, step in
                if index > 0 { DesktopRowSeparator() }
                HStack(alignment: .firstTextBaseline, spacing: DesktopDesignTokens.Space.medium) {
                    Text("\(index + 1)").font(DesktopDesignTokens.Typography.secondary.weight(.semibold))
                        .frame(width: 22, height: 22).background(DesktopTheme.accent.opacity(0.14), in: Circle())
                        .foregroundStyle(DesktopTheme.accent)
                    Text(step).font(DesktopDesignTokens.Typography.body).fixedSize(horizontal: false, vertical: true)
                    Spacer(minLength: 0)
                }.padding(DesktopDesignTokens.Space.medium)
            }
        }
        if kind == .cli {
            Link("Get Omnesis", destination: URL(string: "https://omnesis.dev/#install")!).desktopButtonLink()
        } else if kind == .browser, let install = extensionInstall {
            Button(install.label.asButtonTitle) { store.openBrowser(install.url) }.buttonStyle(DesktopButtonStyle())
                .accessibilityIdentifier("pairing-install-extension")
        }
        if offersMacSignIn {
            DesktopSection(title: "Advanced") {
                Button("Connect Without the App…") {
                    guard loadedEpoch == store.apiContextEpoch else { return }
                    computerCodeEpoch = store.apiContextEpoch
                }
                .buttonStyle(DesktopButtonStyle())
                .disabled(loadedEpoch != store.apiContextEpoch)
                .accessibilityIdentifier("pairing-without-app")
            }
        } else if needsAddress, !addressReady, advanced || pairing.code == nil {
            if let failure = addressFailure {
                DesktopStatusCard(kind: .failed, title: failure) {
                    if repairsHere {
                        Button("Open Setup") {
                            pairing.closePresentation()
                            store.destination = .setup
                        }.buttonStyle(DesktopButtonStyle(primary: true)).accessibilityIdentifier("phone-pairing-setup")
                    }
                    Button("Try Again") { addressRetry += 1 }.buttonStyle(DesktopButtonStyle(primary: !repairsHere))
                }
                .accessibilityIdentifier("computer-address-failure")
            } else {
                DesktopStatusCard(
                    kind: .working,
                    title: "Getting your library’s secure address…",
                    message: "The \(kind == .collector ? "command and code" : kind == .cli ? "command" : "code") will appear here when the address is ready."
                )
                .accessibilityIdentifier("computer-address-waiting")
            }
        } else if let failure = pairing.failure {
            DesktopStatusCard(kind: .failed, title: failure) {
                Button("Try Again") { create() }.buttonStyle(DesktopButtonStyle(primary: true))
            }
        } else if let code = pairing.code {
            codeCard(code)
            if kind == .collector, repairing == nil, let address { DesktopCollectorInstallCommand(address: address) }
        } else {
            DesktopLoadingRows(count: 1)
        }
    }

    private func create(renewal: Bool = false) {
        store.apiContext?.run { scope in
            await pairing.create(kind: kind.rawValue, repairDeviceId: repairing?.id, context: scope, renewal: renewal)
        }
    }

    private func codeCard(_ code: PendingPairing) -> some View {
        DesktopPairingCodeCard(code: code, address: address, command: kind == .cli) { create(renewal: true) }
    }
}

/// For a Mac or Linux computer that won't run the app: the one command that installs Omnesis there
/// and makes it collect for this library. The installer asks for the code, so it never lands in the
/// terminal's history.
struct DesktopCollectorInstallCommand: View {
    let address: String

    static func command(address: String) -> String {
        "curl -fsSL https://omnesis.dev/install.sh | sh -s -- --collector --gateway-url \(address)"
    }

    var body: some View {
        DesktopSection(
            title: "On a computer without the app",
            footnote: "Works on a Mac or a Linux computer. Paste the command into a terminal there. When it asks for a code, enter the code above."
        ) {
            HStack(alignment: .center, spacing: DesktopDesignTokens.Space.medium) {
                Text(Self.command(address: address)).font(.system(.callout, design: .monospaced)).textSelection(.enabled)
                    .fixedSize(horizontal: false, vertical: true).foregroundStyle(DesktopTheme.ink)
                    .frame(maxWidth: .infinity, alignment: .leading)
                DesktopCopyButton(title: "Copy", value: Self.command(address: address))
            }
            .padding(DesktopDesignTokens.Space.medium)
            .background(DesktopTheme.elevated, in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large))
            .overlay(RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large).strokeBorder(DesktopTheme.border))
        }
        .accessibilityIdentifier("pairing-install-command")
    }
}

/// A one-time code and the library's address to type beside it, or for the command line the whole
/// command, with how long the code still works.
struct DesktopPairingCodeCard: View {
    let code: PendingPairing
    let address: String?
    var command = false
    let renew: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.regular) {
            if command, let address {
                Label("Your one-time command is ready", systemImage: "terminal").font(DesktopDesignTokens.Typography.body.weight(.medium))
                let instruction = "omnesis pair \(code.pairingCode) --gateway-url \(address)"
                Text(verbatim: instruction)
                    .font(.system(.callout, design: .monospaced))
                    .textSelection(.enabled).privacySensitive()
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("pairing-cli-command")
                DesktopCopyButton(title: "Copy Command", value: instruction)
                    .id(code.pairingCode)
            } else {
                VStack(alignment: .leading, spacing: 6) {
                    Text("Code").font(DesktopDesignTokens.Typography.metadata.weight(.medium)).foregroundStyle(DesktopTheme.secondary)
                    HStack(spacing: DesktopDesignTokens.Space.medium) {
                        Text(code.pairingCode).font(.system(size: 30, design: .monospaced)).textSelection(.enabled)
                            .accessibilityIdentifier("pairing-code")
                        DesktopCopyButton(title: "Copy", value: code.pairingCode)
                    }
                }
                if let address {
                    DesktopRowSeparator()
                    VStack(alignment: .leading, spacing: 6) {
                        Text("Your library’s address").font(DesktopDesignTokens.Typography.metadata.weight(.medium))
                            .foregroundStyle(DesktopTheme.secondary)
                        HStack(spacing: DesktopDesignTokens.Space.medium) {
                            Text(address).font(.system(.body, design: .monospaced)).textSelection(.enabled)
                                .fixedSize(horizontal: false, vertical: true)
                            DesktopCopyButton(title: "Copy", value: address)
                        }
                    }
                }
            }
            DesktopPairingExpiry(expiresAt: code.expiresAt, renew: renew)
        }
        .padding(DesktopDesignTokens.Space.regular)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(DesktopTheme.elevated, in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large))
        .overlay(RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large).strokeBorder(DesktopTheme.border))
    }
}

/// Pairing in place, on a page about something else: a button that issues a one-time code of one
/// kind, then the code and the address to enter. The code is withdrawn when the page closes.
struct DesktopInlineCodePairing: View {
    /// Optional so the step can be mounted on its own (a preview, a guide shown outside the app
    /// window); without a library the button stays disabled.
    @Environment(DesktopStore.self) private var store: DesktopStore?
    let kind: String
    let buttonTitle: String
    @State private var pairing: DesktopCodePairing
    @State private var connections = DesktopConnections()
    @State private var requested = false

    @MainActor init(kind: String, buttonTitle: String, pairing: DesktopCodePairing? = nil) {
        self.kind = kind
        self.buttonTitle = buttonTitle
        _pairing = State(initialValue: pairing ?? DesktopCodePairing())
        _requested = State(initialValue: pairing?.code != nil)
    }

    private var address: String? {
        if let origin = connections.gatewayOrigin { return origin.absoluteString }
        guard let url = store?.api?.connection.url, url.scheme == "https",
              !["localhost", "127.0.0.1", "::1", "[::1]"].contains(url.host ?? "") else { return nil }
        return url.absoluteString
    }

    var body: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.medium) {
            if let joined = pairing.joined {
                DesktopStatusCard(kind: .ready, title: "\(joined.name) is connected").accessibilityIdentifier("pairing-joined")
            } else if let failure = pairing.failure {
                DesktopStatusCard(kind: .failed, title: failure) {
                    Button("Try Again") { create() }.buttonStyle(DesktopButtonStyle(primary: true))
                }.accessibilityIdentifier("inline-pairing-error")
            } else if let code = pairing.code {
                DesktopPairingCodeCard(code: code, address: address) { create() }
            } else if requested {
                DesktopLoadingRows(count: 1)
            } else {
                Button(buttonTitle) {
                    requested = true
                    create()
                }
                .buttonStyle(DesktopButtonStyle())
                .disabled(store?.apiContext == nil)
                .accessibilityIdentifier("inline-pairing-create")
            }
        }
        .task(id: store?.apiContextEpoch) { await pairing.follow(store?.apiContext) }
        // The address is read only once a code is asked for: showing the step contacts nothing.
        .task(id: requested ? store?.apiContextEpoch : nil) {
            if requested, let context = store?.apiContext { await connections.load(context: context) }
        }
        .onDisappear { Task { await pairing.close() } }
    }

    private func create() {
        store?.apiContext?.run { scope in await pairing.create(kind: kind, repairDeviceId: nil, context: scope) }
    }
}

/// "Works for 9:41 more". When the code runs out, the page gets a new one by itself.
struct DesktopPairingExpiry: View {
    let expiresAt: Int64
    let renew: () -> Void

    var body: some View {
        TimelineView(.periodic(from: .now, by: 1)) { timeline in
            let remaining = Int((Double(expiresAt) / 1000 - timeline.date.timeIntervalSince1970).rounded(.down))
            if remaining > 0 {
                Label("Works for \(remaining / 60):\(String(format: "%02d", remaining % 60)) more, once", systemImage: "clock")
                    .font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary)
            } else {
                Label("Getting a new code…", systemImage: "clock.arrow.circlepath")
                    .font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary)
            }
        }
        .accessibilityIdentifier("pairing-expiry")
        .task(id: expiresAt) {
            let remaining = Double(expiresAt) / 1000 - Date().timeIntervalSince1970
            if remaining > 0 {
                do { try await Task.sleep(for: .seconds(remaining)) } catch { return }
            }
            renew()
        }
    }
}

// MARK: - Phones

/// Connect (or reconnect) a phone: three steps beside a large code to scan. The page turns green
/// by itself when a new phone joins.
struct DesktopPhonePairingView: View {
    @Environment(DesktopStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var connections = DesktopConnections()
    @State private var pairing = DesktopPhonePairing()
    @State private var reviewingHold = false
    @State private var openedDevice: DesktopDevicePage?
    @State private var errorHeight: CGFloat = 0
    @State private var arrangement: Arrangement = .compact

    private enum Arrangement: Sendable {
        case stacked, compact, wide

        init(width: CGFloat) {
            // The compact row needs 264 points for the numbered steps, 16 for the gap
            // and 280 for the full-size scan code and its padding.
            self = width < 560 ? .stacked : width < 640 ? .compact : .wide
        }
    }

    private static let maximumErrorHeight: CGFloat = 160
    var context: DesktopAPIContext?
    var kind = "ios"
    var repairing: DesktopDeviceRow?

    private var phoneName: String {
        kind == "android" ? "Android phone" : "iPhone"
    }

    var body: some View {
        let presentedPairing = pairing
        DesktopPage(title: repairing.map { "Reconnect \($0.name)" } ?? "Connect your \(phoneName)") {
            if let hold = connections.hold { DesktopSecurityHoldBanner(hold: hold) { reviewingHold = true } }
            ForEach(store.approvals.deviceRequests) { request in DesktopDeviceJoinCard(request: request, opened: $openedDevice) }
            if let joined = pairing.joined {
                DesktopStatusCard(kind: .ready, title: "\(joined.name) is connected",
                                  message: "It can now ask, search and add notes from anywhere.")
            }
            // Keep a single code and expiry task alive as the sidebar or window changes size.
            // Give the store link room beside the full-size QR before stacking the two.
            let stacked = arrangement == .stacked
            let gap = compact ? DesktopDesignTokens.Space.regular : DesktopDesignTokens.Layout.wideMargin
            let layout = stacked
                ? AnyLayout(VStackLayout(spacing: DesktopDesignTokens.Space.large))
                : AnyLayout(HStackLayout(alignment: .top, spacing: gap))
            layout {
                steps.frame(minWidth: 0, maxWidth: stacked ? .infinity : 360, alignment: .leading)
                codeArea.frame(width: compact ? 280 : nil).frame(maxWidth: .infinity)
            }
            .frame(minWidth: 0, maxWidth: .infinity)
            .onGeometryChange(for: Arrangement.self) { Arrangement(width: $0.size.width) } action: { arrangement = $0 }
            .accessibilityElement(children: .contain).accessibilityIdentifier("phone-pairing-content")
        }
        // Done stays pinned at the bottom trailing edge, however long the page above it grows,
        // and becomes the primary action once the phone has joined.
        .safeAreaInset(edge: .bottom, spacing: 0) {
            HStack {
                Spacer()
                Button("Done") {
                    presentedPairing.closePresentation()
                    dismiss()
                }
                .buttonStyle(DesktopButtonStyle(primary: pairing.joined != nil))
                .keyboardShortcut(pairing.joined != nil ? .defaultAction : .cancelAction)
                .accessibilityIdentifier("phone-pairing-done")
            }
            .frame(maxWidth: DesktopDesignTokens.Layout.generalWidth)
            .padding(.horizontal, DesktopDesignTokens.Layout.wideMargin)
            .padding(.vertical, DesktopDesignTokens.Space.medium)
            .frame(maxWidth: .infinity)
            .background(DesktopTheme.canvas)
        }
        // The code appears as soon as the page opens; a passkey confirmation, when the library
        // asks for one, opens by itself in the system's sign-in sheet.
        .task(id: context?.id) {
            pairing.kind = kind
            pairing.repairDeviceId = repairing?.id
            if pairing.payload == nil, pairing.failure == nil { create(presentedPairing) }
        }
        .onDisappear { if !reviewingHold, openedDevice == nil { presentedPairing.closePresentation() } }
        .onChange(of: pairing.joined?.id) { Task { await store.refresh() } }
        .desktopDecidesDevices($openedDevice)
        .desktopPage(isPresented: $reviewingHold) {
            if let hold = connections.hold {
                DesktopSecurityHoldPage(hold: hold, evidence: connections.holdEvidence, context: context) {
                    if let context { await connections.load(context: context) }
                }
            }
        }
    }

    private var compact: Bool {
        arrangement != .wide
    }

    private var steps: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.regular) {
            step(1, kind == "android" ? "Install Omnesis from Google Play." : "Install Omnesis on your iPhone.") {
                if kind == "android" {
                    Link("Get Omnesis on Google Play", destination: DesktopStoreLinks.android).desktopButtonLink()
                } else {
                    Link("Get Omnesis on the App Store", destination: DesktopStoreLinks.iPhone).desktopButtonLink()
                }
            }
            step(2, repairing == nil ? "Open it and choose the option to scan a QR code." : "Open it and choose Reconnect.") { EmptyView() }
            step(3, "Point the camera at the code.") { EmptyView() }
            Text("The code works at home and away, once.")
                .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                .accessibilityIdentifier("phone-pairing-completion")
        }
        .accessibilityElement(children: .contain).accessibilityIdentifier("phone-pairing-title")
    }

    private func step(_ number: Int, _ text: String, @ViewBuilder extra: () -> some View) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: DesktopDesignTokens.Space.medium) {
            Text("\(number)").font(DesktopDesignTokens.Typography.secondary.weight(.semibold))
                .frame(width: 24, height: 24).background(DesktopTheme.accent.opacity(0.14), in: Circle())
                .foregroundStyle(DesktopTheme.accent)
            VStack(alignment: .leading, spacing: 6) {
                Text(text).font(DesktopDesignTokens.Typography.body).fixedSize(horizontal: false, vertical: true)
                extra().font(DesktopDesignTokens.Typography.secondary)
            }
        }
    }

    /// Why there is no code yet when the secure address is still being prepared, in plain words.
    private var waitingMessage: String {
        if connections.waitingForAddress, let readiness = connections.readiness { return readiness.message }
        return "Preparing your code…"
    }

    @ViewBuilder
    private var codeArea: some View {
        let presentedPairing = pairing
        VStack(spacing: DesktopDesignTokens.Space.medium) {
            if pairing.joined != nil {
                // The code did its job (the card above says so): no new one is made.
                Image(systemName: DesktopStatusKind.ready.symbol).font(.system(size: 48)).foregroundStyle(DesktopTheme.success)
                    .frame(width: 248, height: 248).accessibilityHidden(true)
            } else if let payload = pairing.payload, let pending = pairing.pending {
                QRCodeView(payload: payload).accessibilityIdentifier("phone-pairing-qr")
                DesktopPairingExpiry(expiresAt: pending.expiresAt) { create(presentedPairing, renewal: true) }
            } else if let failure = pairing.failure ?? (pairing.preparing ? nil : connections.failure) {
                VStack(spacing: DesktopDesignTokens.Space.medium) {
                    Image(systemName: DesktopStatusKind.failed.symbol).font(.system(size: 28)).foregroundStyle(DesktopTheme.danger)
                        .accessibilityHidden(true)
                    // A long explanation scrolls in place so Try again stays beside it.
                    ScrollView {
                        Text(failure).multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
                            .frame(maxWidth: .infinity)
                            .background(GeometryReader { geometry in
                                Color.clear.preference(key: PhonePairingErrorHeight.self, value: geometry.size.height)
                            })
                            .accessibilityIdentifier("phone-pairing-error")
                    }
                    .scrollBounceBehavior(.basedOnSize)
                    .frame(height: errorHeight > 0 ? min(errorHeight, Self.maximumErrorHeight) : Self.maximumErrorHeight)
                    .onPreferenceChange(PhonePairingErrorHeight.self) { height in
                        if height.isFinite, height > 0 { errorHeight = height }
                    }
                    let repairHere = store.state.mode == "home" && connections.readiness?.needsRepair == true
                    HStack {
                        if repairHere {
                            Button("Open Setup") {
                                presentedPairing.closePresentation()
                                store.destination = .setup
                            }.buttonStyle(DesktopButtonStyle(primary: true))
                                .accessibilityIdentifier("phone-pairing-setup")
                        }
                        Button("Try Again") { create(presentedPairing) }
                            .buttonStyle(DesktopButtonStyle(primary: !repairHere)).disabled(pairing.preparing || context == nil)
                            .accessibilityIdentifier("phone-pairing-create")
                    }
                }.frame(maxWidth: 280)
            } else {
                // The code's own place holds its progress until it appears.
                VStack(spacing: DesktopDesignTokens.Space.medium) {
                    DesktopActivityIndicator().controlSize(.large)
                    Text(waitingMessage).font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                        .multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier("phone-pairing-waiting")
                }
                .frame(width: 248, height: 248)
            }
        }
        .frame(minWidth: compact ? 248 : 280, minHeight: 280)
        .padding(DesktopDesignTokens.Space.regular)
        .background(DesktopTheme.elevated, in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large))
        .overlay(RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large).strokeBorder(DesktopTheme.border))
    }

    private func create(_ model: DesktopPhonePairing, renewal: Bool = false) {
        if let context { model.requestCode(context: context, connections: connections, renewal: renewal) }
    }
}

private struct PhonePairingErrorHeight: PreferenceKey {
    static let defaultValue: CGFloat = 0
    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) {
        value = max(value, nextValue())
    }
}
