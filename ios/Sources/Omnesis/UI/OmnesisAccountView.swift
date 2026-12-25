// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// Settings → Omnesis account: the gateway's account link and remote access,
/// the native counterpart of the portal page with the same name.
///
/// The page leads with one state and at most one filled button, then says
/// anything wrong in one group and lists the account, remote access and new devices.
/// The gateway's other addresses are under Gateway settings → Connectivity.
@available(iOS 17.0, *)
struct OmnesisAccountView: View {
    let model: OmnesisAccountModel
    let client: (any CloudRelayManaging)?
    /// Where this phone reaches the gateway, to warn before a change that ends it.
    var phoneAddress: URL?
    @Environment(\.scenePhase) private var scenePhase
    @State private var confirming: OmnesisAccountConfirmation?

    private struct Poll: Equatable {
        let active: Bool
        let interval: Duration
    }

    var body: some View {
        content
            .background(Theme.bgPrimary.ignoresSafeArea())
            .navigationTitle("Omnesis account")
            .navigationBarTitleDisplayMode(.inline)
            .navigationBarBackButtonHidden(true)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) { SettingsBackButton() }
            }
            .toolbarBackground(Theme.bgPrimary, for: .navigationBar)
            .refreshable { await model.load(client: client, signup: true) }
            // Restarts when the app returns to the foreground, so the status is fresh
            // after a sign-in finished in the browser.
            .task(id: Poll(active: scenePhase == .active, interval: model.pollInterval)) { await poll() }
            .confirmationDialog(
                confirming == .turnOff ? String(localized: "Turn off the Omnesis relay?") : CloudRelayPresentation.unlinkTitle,
                isPresented: Binding(get: { confirming != nil }, set: { if !$0 { confirming = nil } }),
                titleVisibility: .visible,
                presenting: confirming
            ) { confirmation in
                Button(
                    confirmation == .turnOff ? String(localized: "Turn off") : CloudRelayPresentation.unlinkConfirm,
                    role: .destructive
                ) { perform(confirmation.operation) }
                Button("Cancel", role: .cancel) {}
            } message: { confirmation in
                Text(message(confirmation))
            }
    }

    @ViewBuilder
    private var content: some View {
        if let status = model.status {
            Form {
                OmnesisAccountHero(
                    status: status,
                    signup: model.signupAccess,
                    refusal: CloudRelaySignup.inviteRefusal(model.signupRefusal ?? status.connect?.error),
                    busy: model.busy,
                    onConnect: connect,
                    onOpenSignIn: { model.openSignIn() },
                    perform: perform
                )
                messages(status)
                sections(status)
            }
            .groupedPage()
            .scrollDismissesKeyboard(.interactively)
        } else if let error = model.loadError {
            GatewayErrorView(context: "load your Omnesis account", error: error) {
                Task { await model.load(client: client, signup: true) }
            }
        } else {
            LoadingSkeleton(style: .cards, label: "Loading your Omnesis account").page
        }
    }

    @ViewBuilder
    private func messages(_ status: CloudRelayStatus) -> some View {
        if let failure = model.failure {
            Section {
                GroupedOutcome(text: failure, failed: true).accessibilityIdentifier("omnesisAccount.failure")
            }
            .groupedRows()
        }
        if let notice = CloudRelayPresentation.notice(status) {
            Section {
                GatewaySettingsNote(text: notice, symbol: "info.circle", tint: Theme.accent)
                    .accessibilityIdentifier("omnesisAccount.notice")
            }
            .groupedRows()
        }
        if status.connect?.existingAccount == true, status.connect?.state == "done" {
            Section {
                GatewaySettingsNote(
                    text: CloudRelayPresentation.existingAccount(inviteUnused: status.connect?.inviteUnused == true),
                    symbol: "info.circle",
                    tint: Theme.accent
                )
                GroupedActionRow(title: String(localized: "OK")) { perform(.acknowledgeConnect) }
                    .disabled(model.busy != nil)
            }
            .groupedRows()
        }
        if CloudRelayPresentation.troubled(status) {
            OmnesisAccountProblems(
                messages: CloudRelayPresentation.problems(status),
                details: { CloudRelayPresentation.diagnostics(status) }
            )
        }
    }

    @ViewBuilder
    private func sections(_ status: CloudRelayStatus) -> some View {
        if status.phase.established {
            let busy = model.busy != nil
            OmnesisAccountLinkSection(status: status) { model.openAccountPage() }
            OmnesisAccountRemoteAccessSection(status: status, busy: model.busy) { operation in
                if operation == .disable, usesRelay { confirming = .turnOff } else { perform(operation) }
            }
            if status.account?.linked == true, let enrollment = status.deviceEnrollment {
                OmnesisAccountNewDevicesSection(enrollment: enrollment, busy: busy, perform: perform)
                OmnesisAccountSignInsSection(enrollment: enrollment)
            }
            OmnesisAccountUnlinkSection(
                status: status,
                busy: busy,
                unlinking: model.busy == .accountUnlink || model.busy == .googleUnlink
            ) { confirming = $0 }
        }
    }

    /// Whether this phone reaches the gateway at the relay's address.
    private var usesRelay: Bool {
        PhoneRoute(phoneAddress).uses(model.status?.hostname)
    }

    private func message(_ confirmation: OmnesisAccountConfirmation) -> String {
        let loss = confirmation == .turnOff ? CloudRelayPresentation.turnOffFootnote : CloudRelayPresentation.unlinkMessage
        return usesRelay ? "\(loss) \(PhoneRouteWarning.text)" : loss
    }

    private func poll() async {
        guard scenePhase == .active, client != nil else { return }
        while !Task.isCancelled {
            // This screen offers to create an account, so the gateway may ask its relay whether it can.
            await model.load(client: client, signup: true)
            do {
                try await Task.sleep(for: model.pollInterval)
            } catch {
                return
            }
        }
    }

    private func connect(_ intent: CloudRelayConnectIntent, invite: String?) {
        guard let client else { return }
        Task { await model.connect(intent, invite: invite, client: client) }
    }

    private func perform(_ operation: CloudRelayOperation) {
        guard let client else { return }
        Task { await model.perform(operation, client: client) }
    }
}

/// The changes asked twice: leaving the account, which a tap does not undo, and turning off the
/// relay while this phone reaches the gateway through it.
enum OmnesisAccountConfirmation: Equatable {
    case unlinkAccount, unlinkGoogle, turnOff

    var operation: CloudRelayOperation {
        switch self {
        case .unlinkAccount: .accountUnlink
        case .unlinkGoogle: .googleUnlink
        case .turnOff: .disable
        }
    }
}

#if DEBUG
@available(iOS 17.0, *)
private func omnesisAccountPreview(_ status: CloudRelayStatus?, failure: String? = nil, loadError: Error? = nil) -> some View {
    NavigationStack {
        OmnesisAccountView(model: OmnesisAccountModel(status: status, failure: failure, loadError: loadError), client: nil)
    }
}

@available(iOS 17.0, *)
#Preview("Omnesis account — not connected") {
    omnesisAccountPreview(PreviewMocks.cloudRelayNotConnected)
}

@available(iOS 17.0, *)
#Preview("Omnesis account — invite-only sign-up") {
    omnesisAccountPreview(PreviewMocks.cloudRelayInviteOnly)
}

@available(iOS 17.0, *)
#Preview("Omnesis account — closed sign-up") {
    omnesisAccountPreview(PreviewMocks.cloudRelayClosed)
}

@available(iOS 17.0, *)
#Preview("Omnesis account — create refused, closed sign-up") {
    omnesisAccountPreview(PreviewMocks.cloudRelayCreateRefused)
}

@available(iOS 17.0, *)
#Preview("Omnesis account — waiting with a code") {
    omnesisAccountPreview(PreviewMocks.cloudRelayWaiting)
}

@available(iOS 17.0, *)
#Preview("Omnesis account — registering") {
    omnesisAccountPreview(PreviewMocks.cloudRelayRegistering)
}

@available(iOS 17.0, *)
#Preview("Omnesis account — failed") {
    omnesisAccountPreview(PreviewMocks.cloudRelayFailed)
}

@available(iOS 17.0, *)
#Preview("Omnesis account — connected") {
    omnesisAccountPreview(PreviewMocks.cloudRelayConnected)
}

@available(iOS 17.0, *)
#Preview("Omnesis account — security check") {
    omnesisAccountPreview(PreviewMocks.cloudRelayVerification)
}

@available(iOS 17.0, *)
#Preview("Omnesis account — connected, checking the address") {
    omnesisAccountPreview(PreviewMocks.cloudRelayChecking)
}

@available(iOS 17.0, *)
#Preview("Omnesis account — problems") {
    omnesisAccountPreview(PreviewMocks.cloudRelayProblems)
}

@available(iOS 17.0, *)
#Preview("Omnesis account — unexpected certificate, large text") {
    omnesisAccountPreview(PreviewMocks.cloudRelayIncident).dynamicTypeSize(.accessibility2)
}

@available(iOS 17.0, *)
#Preview("Omnesis account — connected, not linked, light") {
    omnesisAccountPreview(PreviewMocks.cloudRelayConnectedNotLinked).preferredColorScheme(.light)
}

@available(iOS 17.0, *)
#Preview("Omnesis account — disconnected") {
    omnesisAccountPreview(PreviewMocks.cloudRelayDisconnected)
}

@available(iOS 17.0, *)
#Preview("Omnesis account — off") {
    omnesisAccountPreview(PreviewMocks.cloudRelayOff)
}

@available(iOS 17.0, *)
#Preview("Omnesis account — unavailable") {
    omnesisAccountPreview(PreviewMocks.cloudRelayUnavailable)
}

@available(iOS 17.0, *)
#Preview("Omnesis account — a change failed, large text") {
    omnesisAccountPreview(PreviewMocks.cloudRelayConnected, failure: CloudRelayPresentation.error("operation-in-progress"))
        .dynamicTypeSize(.accessibility2)
}

@available(iOS 17.0, *)
#Preview("Omnesis account — loading") {
    omnesisAccountPreview(nil)
}

@available(iOS 17.0, *)
#Preview("Omnesis account — couldn't load") {
    omnesisAccountPreview(nil, loadError: URLError(.notConnectedToInternet))
}
#endif
#endif
