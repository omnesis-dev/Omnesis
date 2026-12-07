// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Omnesis
import SwiftUI

// MARK: - Choose a device

/// Connect a device: one tile per kind of device, each opening its own short steps.
struct DesktopAddDeviceView: View {
    @Environment(DesktopStore.self) private var store
    @State private var chosen: DesktopDeviceKind?

    static let offered: [DesktopDeviceKind] = [.ios, .android, .collector, .browser, .portal, .cli]

    static func detail(_ kind: DesktopDeviceKind) -> String {
        switch kind {
        case .ios: "Scan a code with the Omnesis app"
        case .android: "Scan a code with the Omnesis app"
        case .collector: "Another Mac or PC, to add its sources"
        case .browser: "Save the pages you read"
        case .portal: "Use your library in any browser"
        case .cli: "For scripts and terminals"
        case .integration, .agent: ""
        }
    }

    var body: some View {
        DesktopPage(title: "Connect a device", subtitle: "Choose what you want to connect.") {
            DesktopTileGrid(minimum: 200) {
                ForEach(Self.offered) { kind in
                    DesktopIconTile(title: kind.title, detail: Self.detail(kind), art: DesktopIdentityArt(symbol: kind.symbol)) {
                        chosen = kind
                    }.accessibilityIdentifier("connect-device-\(kind.rawValue)")
                }
            }
            DesktopSection(title: "Assistants like ChatGPT or Claude") {
                DesktopListRow(
                    title: "Connect an assistant",
                    detail: "Let an AI assistant ask your library questions",
                    art: DesktopIdentityArt(symbol: "sparkles"),
                    action: { store.destination = .assistants }
                )
            }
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

@MainActor @Observable
final class DesktopCodePairing {
    private(set) var code: PendingPairing?
    private(set) var failure: String?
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
        do {
            let pending = try await context.perform(discard: { code, api in await Self.revoke(code.pairingCode, api: api) }) {
                try await (renewal ? $0.admin : $0.stepUpAdmin).createPairing(kind: kind, repairDeviceId: repairDeviceId)
            }
            guard generation == attempt, !presentationClosed else {
                await Self.revoke(pending.pairingCode, api: context.api)
                return
            }
            code = pending
            issued = (pending.pairingCode, context.api)
        } catch {
            guard generation == attempt, !DesktopPlainFailure.isCancellation(error) else { return }
            failure = DesktopStepUpMessage.pairing(error, device: "device", renewal: renewal)
                ?? DesktopPlainFailure.message(error, fallback: "A code could not be created. Try again.")
        }
    }

    /// Drops what an earlier connection issued when the app's connection changes; its code is withdrawn.
    func follow(_ context: DesktopAPIContext?) async {
        guard let shownContext, shownContext !== context else { return }
        self.shownContext = nil
        generation = UUID()
        creating = nil
        failure = nil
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
    let kind: DesktopDeviceKind
    var repairing: DesktopDeviceRow?
    @State private var pairing: DesktopCodePairing
    @State private var connections = DesktopConnections()
    @State private var reviewingHold = false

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

    private var title: String {
        if let repairing { return "Reconnect \(repairing.name)" }
        switch kind {
        case .collector: return "Connect another computer"
        case .browser: return "Connect the browser extension"
        case .portal: return "Use your library in a browser"
        case .cli: return "Connect the command line"
        default: return "Connect \(kind.title)"
        }
    }

    private var steps: [String] {
        let enter = repairing == nil ? "When it asks, enter the code below." : "When it asks to reconnect, enter the code below."
        switch kind {
        case .collector: return ["Install Omnesis on the other computer.", "Sign in with the same Omnesis account. It appears here for you to approve.", "If it asks for a code instead, enter the code below."]
        case .browser: return ["Install the Omnesis extension in your browser.", "Open its options and enter your library’s address.", enter]
        case .portal: return ["On the other computer, open your library’s address in a browser.", enter]
        case .cli: return ["Install the Omnesis command line.", "Copy the command below, paste it into a terminal and press Return."]
        default: return [enter]
        }
    }

    var body: some View {
        DesktopPage(title: title, width: DesktopDesignTokens.Layout.formWidth) {
            if let hold = connections.hold { DesktopSecurityHoldBanner(hold: hold) { reviewingHold = true } }
            ForEach(store.approvals.deviceRequests) { request in DesktopDeviceJoinCard(request: request) }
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
            if kind == .collector || kind == .cli {
                Link("How to install Omnesis", destination: URL(string: "https://omnesis.dev/docs/install")!).desktopTextLink()
                    .font(DesktopDesignTokens.Typography.secondary)
            }
            if let failure = pairing.failure {
                DesktopStatusCard(kind: .failed, title: failure) {
                    Button("Try again") { create() }.buttonStyle(DesktopButtonStyle(primary: true))
                }
            } else if let code = pairing.code {
                codeCard(code)
            } else {
                DesktopLoadingRows(count: 1)
            }
        }
        .task(id: store.apiContextEpoch) {
            await pairing.follow(store.apiContext)
            guard let context = store.apiContext else { return }
            await connections.load(context: context)
            if pairing.code == nil { await pairing.create(kind: kind.rawValue, repairDeviceId: repairing?.id, context: context) }
        }
        .onDisappear { if !reviewingHold { Task { await pairing.close() } } }
        .desktopPage(isPresented: $reviewingHold) {
            if let hold = connections.hold {
                DesktopSecurityHoldPage(hold: hold, evidence: connections.holdEvidence, context: store.apiContext) {
                    if let context = store.apiContext { await connections.load(context: context) }
                }
            }
        }
    }

    private func create(renewal: Bool = false) {
        store.apiContext?.run { scope in
            await pairing.create(kind: kind.rawValue, repairDeviceId: repairing?.id, context: scope, renewal: renewal)
        }
    }

    private func codeCard(_ code: PendingPairing) -> some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.regular) {
            if kind == .cli, let address {
                Label("Your one-time command is ready", systemImage: "terminal").font(DesktopDesignTokens.Typography.body.weight(.medium))
                DesktopCopyButton(title: "Copy command", value: "omnesis pair \(code.pairingCode) --gateway-url \(address)")
            } else {
                VStack(alignment: .leading, spacing: 6) {
                    Text("Code").font(DesktopDesignTokens.Typography.metadata.weight(.medium)).foregroundStyle(DesktopTheme.secondary)
                    HStack(spacing: DesktopDesignTokens.Space.medium) {
                        Text(code.pairingCode).font(.system(size: 30, weight: .semibold, design: .monospaced)).textSelection(.enabled)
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
                            Text(address).font(.system(.body, design: .monospaced)).textSelection(.enabled).lineLimit(1).truncationMode(.middle)
                            DesktopCopyButton(title: "Copy", value: address)
                        }
                    }
                }
            }
            DesktopPairingExpiry(expiresAt: code.expiresAt) { create(renewal: true) }
        }
        .padding(DesktopDesignTokens.Space.regular)
        .background(DesktopTheme.elevated, in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large))
        .overlay(RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large).strokeBorder(DesktopTheme.border))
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
    @State private var errorHeight: CGFloat = 0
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
            ForEach(store.approvals.deviceRequests) { request in DesktopDeviceJoinCard(request: request) }
            if let joined = pairing.joined {
                DesktopStatusCard(kind: .ready, title: "\(joined.name) is connected",
                                  message: "It can now ask, search and add notes from anywhere.")
            }
            HStack(alignment: .top, spacing: DesktopDesignTokens.Layout.wideMargin) {
                steps.frame(maxWidth: 360, alignment: .leading)
                codeArea.frame(maxWidth: .infinity)
            }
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
        .onDisappear { if !reviewingHold { presentedPairing.closePresentation() } }
        .onChange(of: pairing.joined?.id) { Task { await store.refresh() } }
        .desktopPage(isPresented: $reviewingHold) {
            if let hold = connections.hold {
                DesktopSecurityHoldPage(hold: hold, evidence: connections.holdEvidence, context: context) {
                    if let context { await connections.load(context: context) }
                }
            }
        }
    }

    private var steps: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.regular) {
            step(1, kind == "android" ? "Install Omnesis from Google Play." : "Install Omnesis on your iPhone.") {
                if kind == "android" {
                    Link("Join the Android test group", destination: URL(string: "https://groups.google.com/g/omnesis-alpha-testers")!)
                        .desktopTextLink()
                    Link("Get Omnesis on Google Play", destination: URL(string: "https://play.google.com/apps/testing/dev.omnesis.android")!)
                        .desktopTextLink()
                } else {
                    Link("Get Omnesis for iPhone", destination: URL(string: "https://testflight.apple.com/join/KpMV6HTy")!).desktopTextLink()
                }
            }
            step(2, repairing == nil ? "Open it and choose Scan a code." : "Open it and choose Reconnect.") { EmptyView() }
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
                    Button("Try again") { create(presentedPairing) }
                        .buttonStyle(DesktopButtonStyle(primary: true)).disabled(pairing.preparing || context == nil)
                        .accessibilityIdentifier("phone-pairing-create")
                }.frame(maxWidth: 280)
            } else {
                // The code's own place holds its progress until it appears.
                VStack(spacing: DesktopDesignTokens.Space.medium) {
                    ProgressView().controlSize(.large)
                    Text(waitingMessage).font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                        .multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier("phone-pairing-waiting")
                }
                .frame(width: 248, height: 248)
            }
        }
        .frame(minWidth: 280, minHeight: 280)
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
