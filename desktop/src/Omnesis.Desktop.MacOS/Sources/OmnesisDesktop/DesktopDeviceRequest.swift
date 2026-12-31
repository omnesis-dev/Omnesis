// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Omnesis
import SwiftUI

/// A page about one device that asked to join, opened over whichever page listed it.
enum DesktopDevicePage: Identifiable {
    /// Its code to compare, and the answer.
    case request(GatewayPairingApprovalRequest)
    /// What to know once it was refused.
    case denied(GatewayPairingApprovalRequest)
    /// A computer on the owner's Tailscale network that asks to collect.
    case join(DesktopTailscaleJoinRequest)

    var id: String {
        switch self {
        case .request(let request): "request:\(request.requestId)"
        case .denied(let request): "denied:\(request.requestId)"
        case .join(let request): "join:\(request.id)"
        }
    }
}

extension View {
    /// Opens the page of a device that asked to join. It belongs on the page that lists the request, which stays when
    /// the request leaves its list.
    func desktopDecidesDevices(_ opened: Binding<DesktopDevicePage?>) -> some View {
        modifier(DesktopDevicePages(opened: opened))
    }
}

private struct DesktopDevicePages: ViewModifier {
    @Environment(DesktopStore.self) private var store
    @Binding var opened: DesktopDevicePage?

    func body(content: Content) -> some View {
        content.desktopPage(item: $opened) { page in
            DesktopDevicePageView(page: page).environment(store)
        }
    }
}

/// The opened page, which turns into the refusal's own once the owner denied the device on it.
private struct DesktopDevicePageView: View {
    @State var page: DesktopDevicePage

    var body: some View {
        switch page {
        case .request(let request): DesktopDeviceRequestView(request: request) { page = $0 }
        case .denied(let request): DesktopDeviceDeniedView(request: request)
        case .join(let request): DesktopTailscaleJoinView(request: request)
        }
    }
}

/// What a device's request says about it, in words.
@MainActor
enum DesktopDeviceRequestCopy {
    static func icon(_ request: GatewayPairingApprovalRequest, size: CGFloat) -> AnyView {
        AnyView(DesktopIdentityIcon(art: DesktopDeviceIcon.art(kind: request.kind, name: request.name), size: size))
    }

    static func card(_ request: GatewayPairingApprovalRequest) -> String {
        [
            "Approve only if you are setting it up now and it shows \(request.verificationCode).",
            request.companion == nil ? nil : PairingApprovalPresentation.alsoCollects,
            request.revokedDevice == true ? "You removed this device before." : nil,
            request.otherGoogleAccount == true ? otherGoogleAccount : nil,
        ].compactMap { $0 }.joined(separator: " ")
    }

    static func subtitle(_ request: GatewayPairingApprovalRequest) -> String {
        [
            kind(request.kind), signIn(request.signIn), request.signIn == "google" ? request.signInEmail : nil,
            request.createdAt.map { Date(timeIntervalSince1970: $0 / 1000).formatted(date: .omitted, time: .shortened) },
        ].compactMap { $0 }.joined(separator: " · ")
    }

    static func denied(_ request: GatewayPairingApprovalRequest) -> String {
        request.signIn == "google" ? "If you didn’t try to connect a device, someone may know your Google password."
            : "If you didn’t try to connect a device, someone may be signed in to your Omnesis account."
    }

    /// What remembering the sign-in means, where it can be remembered.
    static func remember(_ request: GatewayPairingApprovalRequest) -> (title: String, hint: String)? {
        guard request.canTrustSignIn == true, request.otherGoogleAccount != true else { return nil }
        let hint: String
        switch request.signIn {
        case "apple": hint = "Next time you sign in with Apple in the iPhone app, your device connects without asking."
        case "google": hint = "Next time you sign in with it in the Omnesis app, your device connects without asking."
        case "passkey": hint = "Next time you add a device with this passkey, it connects without asking."
        default: return nil
        }
        return (PairingApprovalPresentation.remember(signIn: request.signIn), hint)
    }

    static let otherGoogleAccount = "This isn’t the Google account you connected with."
    static let removedBefore = "You removed this device before. Approve only if it’s back in your hands."

    private static func kind(_ kind: String) -> String? {
        switch kind {
        case "ios": "iPhone app"
        case "android": "Android app"
        case "collector": "Computer that collects sources"
        case "cli": "Command line"
        case "portal": "Browser"
        default: nil
        }
    }

    private static func signIn(_ signIn: String?) -> String? {
        switch signIn {
        case "apple": "signed in with Apple"
        case "google": "signed in with Google"
        case "passkey": "signed in with a passkey"
        default: nil
        }
    }
}

/// A computer or phone asking to join through your Omnesis account, waiting for your answer.
struct DesktopDeviceJoinCard: View {
    @Environment(DesktopStore.self) private var store
    let request: GatewayPairingApprovalRequest
    @Binding var opened: DesktopDevicePage?

    var body: some View {
        DesktopStatusCard(
            kind: .attention,
            title: "\(request.name) wants to use your library",
            message: DesktopDeviceRequestCopy.card(request),
            icon: DesktopDeviceRequestCopy.icon(request, size: 26)
        ) {
            Button("Details") { opened = .request(request) }
                .buttonStyle(.link).foregroundStyle(DesktopTheme.accent)
                .accessibilityLabel("Details of the request from \(request.name)")
                .accessibilityIdentifier("approval-device-\(request.requestId)")
            DesktopActionButton(title: "Deny", workingTitle: "Denying…", doneTitle: "Denied", showsFailure: false) {
                try await decide(false)
            }
            DesktopActionButton(title: "Approve", workingTitle: "Approving…", doneTitle: "Approved", primary: true, showsFailure: false) {
                try await decide(true)
            }
        }
    }

    /// Sends the answer. A refusal throws so the button shows it failed; the list's notice says why.
    private func decide(_ approve: Bool) async throws {
        guard let context = store.apiContext else {
            throw DesktopAPIError.message("Your library isn’t connected. Try again once it is.")
        }
        switch await store.approvals.decideDevice(request, approve: approve, context: context) {
        case .done: if !approve { opened = .denied(request) }
        // A passkey the library asks for first is confirmed on its secure page.
        case .needsPasskey(let page): store.openBrowser(page)
        case .failed: throw DesktopAPIError.message(store.approvals.failure ?? "\(request.name) could not be answered. Try again.")
        }
    }
}

/// One device that signed in with the owner's account: its code, large, to compare with the one it shows.
struct DesktopDeviceRequestView: View {
    @Environment(DesktopStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    /// The request as it is shown, which an answer is bound to.
    @State private var request: GatewayPairingApprovalRequest
    let open: (DesktopDevicePage) -> Void
    /// The owner's choice; nil follows what the library suggests.
    @State private var remembers: Bool?
    @State private var failure: String?
    @State private var deciding = false
    @State private var confirmingInBrowser = false

    @MainActor init(request: GatewayPairingApprovalRequest, open: @escaping (DesktopDevicePage) -> Void) {
        _request = State(initialValue: request)
        self.open = open
    }

    private var listed: GatewayPairingApprovalRequest? {
        store.approvals.deviceRequests.first { $0.requestId == request.requestId }
    }

    var body: some View {
        DesktopPage(
            title: "\(request.name) wants to use your library", subtitle: DesktopDeviceRequestCopy.subtitle(request),
            icon: DesktopDeviceRequestCopy.icon(request, size: 34), width: DesktopDesignTokens.Layout.readingWidth
        ) {
            // Once it no longer waits there is nothing to try again.
            if let failure, listed != nil || deciding {
                DesktopInlineFailure(message: failure).accessibilityIdentifier("device-request-failure")
            }
            if listed == nil, !deciding {
                DesktopRequestGoneCard()
            } else {
                question
            }
        }
        // An approval confirmed in the browser is done once the library stops listing the request.
        .onChange(of: listed == nil) { _, gone in
            if gone, confirmingInBrowser { dismiss() }
        }
    }

    @ViewBuilder
    private var question: some View {
        if request.revokedDevice == true {
            DesktopStatusCard(kind: .attention, title: DesktopDeviceRequestCopy.removedBefore)
                .accessibilityIdentifier("device-removed-before")
        }
        if request.companion != nil {
            Text(PairingApprovalPresentation.alsoCollects).font(DesktopDesignTokens.Typography.body)
                .fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("device-also-collects")
        }
        DesktopSection(title: "Does \(request.name) show this code?") {
            DesktopComparisonCode(code: request.verificationCode, identifier: "device-code")
        }
        TimelineView(.periodic(from: .now, by: 20)) { time in
            Text("Approve only if you are setting it up now and it shows exactly this code. It "
                + DesktopApprovalsSection.expiry(Int64(request.expiresAt), now: time.date) + ".")
                .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
        if request.otherGoogleAccount == true {
            Label(DesktopDeviceRequestCopy.otherGoogleAccount, systemImage: "exclamationmark.triangle.fill")
                .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.warning)
        }
        if let remember = DesktopDeviceRequestCopy.remember(request) {
            Toggle(isOn: Binding(get: { remembersSignIn }, set: { remembers = $0 })) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(remember.title).font(DesktopDesignTokens.Typography.body)
                    Text(remember.hint).font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .toggleStyle(.desktopCheckbox).disabled(deciding)
            .accessibilityIdentifier("device-remember")
        }
        if confirmingInBrowser {
            DesktopInlineNotice(tone: .info, text: "Confirm it’s you on the page that opened in your browser.")
        }
        if listed?.status == "approving" {
            HStack(spacing: DesktopDesignTokens.Space.small) {
                DesktopActivityIndicator().controlSize(.small)
                Text("Being approved").font(DesktopDesignTokens.Typography.body)
            }
        } else {
            HStack(alignment: .top, spacing: DesktopDesignTokens.Space.small) {
                Spacer()
                DesktopActionButton(
                    title: "No, Deny", workingTitle: "Denying…", doneTitle: "Denied", showsFailure: false,
                    identifier: "device-request-deny"
                ) { try await decide(false) }
                DesktopActionButton(
                    title: "Yes, Approve", workingTitle: "Approving…", doneTitle: "Approved", primary: true, showsFailure: false,
                    identifier: "device-request-approve"
                ) { try await decide(true) }
            }
            .disabled(deciding)
        }
    }

    private var remembersSignIn: Bool {
        DesktopDeviceRequestCopy.remember(request) != nil && (remembers ?? (request.rememberByDefault == true))
    }

    /// Sends the answer. A refusal throws so the button shows it failed; the page says why.
    private func decide(_ approve: Bool) async throws {
        do {
            guard let context = store.apiContext else {
                throw DesktopAPIError.message("Your library isn’t connected. Try again once it is.")
            }
            // The code the owner compared is the one on this page, so a newer one is read before it is approved.
            if approve, let listed, listed.verificationCode != request.verificationCode || listed.name != request.name {
                request = listed
                throw DesktopAPIError.message(DesktopRequestCopy.changed)
            }
            deciding = true
            defer { deciding = false }
            failure = nil
            let decision = await store.approvals.decideDevice(
                request, approve: approve, trustSignIn: approve && remembersSignIn, context: context
            )
            switch decision {
            case .done: if approve { dismiss() } else { open(.denied(request)) }
            case .needsPasskey(let page):
                confirmingInBrowser = true
                store.openBrowser(page)
            case .failed:
                throw DesktopAPIError.message(store.approvals.failure ?? "\(request.name) could not be answered. Try again.")
            }
        } catch {
            failure = error.localizedDescription
            throw error
        }
    }
}

/// A refused device may be someone else's, which deserves a word and a way to make every new one ask.
struct DesktopDeviceDeniedView: View {
    @Environment(DesktopStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let request: GatewayPairingApprovalRequest
    @State private var failure: String?
    @State private var asksAlways = false

    var body: some View {
        DesktopPage(
            title: "\(request.name) was not let in", icon: DesktopDeviceRequestCopy.icon(request, size: 34),
            width: DesktopDesignTokens.Layout.readingWidth
        ) {
            DesktopStatusCard(
                kind: .off, title: "It can use nothing from your library.", message: DesktopDeviceRequestCopy.denied(request)
            ).accessibilityIdentifier("device-denied")
            if let failure { DesktopInlineFailure(message: failure).accessibilityIdentifier("ask-always-failure") }
            if asksAlways {
                Text("New devices will now always wait for your OK.").font(DesktopDesignTokens.Typography.body)
                    .accessibilityIdentifier("ask-always-saved")
            }
            HStack(alignment: .top, spacing: DesktopDesignTokens.Space.small) {
                Spacer()
                if !asksAlways {
                    DesktopActionButton(
                        title: "Make New Devices Always Ask Me", workingTitle: "Saving…", doneTitle: "Saved", showsFailure: false,
                        identifier: "ask-always"
                    ) { try await alwaysAsk() }
                }
                Button("Done") { dismiss() }.buttonStyle(DesktopButtonStyle(primary: true))
                    .keyboardShortcut(.defaultAction)
                    .accessibilityIdentifier("device-denied-done")
            }
        }
    }

    private func alwaysAsk() async throws {
        failure = nil
        do {
            guard let context = store.apiContext else {
                throw DesktopAPIError.message("Your library isn’t connected. Try again once it is.")
            }
            _ = try await context.perform { try await $0.admin.cloudRelay(.setEnrollmentPolicy("ask")) }
            asksAlways = true
        } catch {
            guard !DesktopPlainFailure.isCancellation(error) else { throw error }
            failure = DesktopPlainFailure.message(error, fallback: "This could not be changed. Try again in Settings.")
            throw error
        }
    }
}

extension DesktopTailscaleJoinRequest {
    /// The computer it asks from, with its system where that is known.
    var computer: String {
        os.map { "\(machine) (\($0))" } ?? machine
    }
}

/// One computer on the owner's Tailscale network that asks to collect: which one, as whom, and the answer.
struct DesktopTailscaleJoinView: View {
    @Environment(DesktopStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let request: DesktopTailscaleJoinRequest
    @State private var failure: String?
    @State private var deciding = false

    /// It was answered on another device, or its time ran out.
    private var gone: Bool {
        !deciding && !store.approvals.stillWaits(DesktopApprovalTarget(kind: .tailscaleJoin, id: request.id))
    }

    var body: some View {
        DesktopPage(
            title: "\(request.name) wants to collect for your library", subtitle: "Approve only if you are setting it up now.",
            icon: AnyView(DesktopIdentityIcon(art: DesktopIdentityArt(symbol: "desktopcomputer"), size: 34)),
            width: DesktopDesignTokens.Layout.readingWidth
        ) {
            // Once it no longer waits there is nothing to try again.
            if let failure, !gone { DesktopInlineFailure(message: failure).accessibilityIdentifier("decision-failure") }
            DesktopFactsCard(items: [("Computer", request.computer), ("Asks through Tailscale as", request.login)]) { EmptyView() }
            if gone {
                DesktopRequestGoneCard()
            } else {
                if let expiry = request.expiry {
                    TimelineView(.periodic(from: .now, by: 20)) { time in
                        Text(DesktopApprovalsSection.expirySentence(Int64(expiry.timeIntervalSince1970 * 1000), now: time.date) + ".")
                            .font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary)
                    }
                }
                HStack(alignment: .top, spacing: DesktopDesignTokens.Space.small) {
                    Spacer()
                    DesktopActionButton(
                        title: "Deny", workingTitle: "Denying…", doneTitle: "Denied", showsFailure: false,
                        identifier: "tailscale-join-deny"
                    ) { try await decide(false) }
                    DesktopActionButton(
                        title: "Approve", workingTitle: "Approving…", doneTitle: "Approved", primary: true, showsFailure: false,
                        identifier: "tailscale-join-approve"
                    ) { try await decide(true) }
                }
                .disabled(deciding)
            }
        }
    }

    /// Sends the answer. A refusal throws so the button shows it failed; the page says why.
    private func decide(_ approve: Bool) async throws {
        deciding = true
        defer { deciding = false }
        failure = nil
        do {
            try await store.answerJoin(request, approve: approve)
            dismiss()
        } catch {
            failure = error.localizedDescription
            throw error
        }
    }
}

/// A code to compare with the one another screen shows.
struct DesktopComparisonCode: View {
    let code: String
    let identifier: String

    var body: some View {
        Text(code).font(.system(size: 24, design: .monospaced)).textSelection(.enabled)
            .accessibilityIdentifier(identifier)
    }
}
