// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// Settings → Omnesis account: the gateway's account link and remote access,
/// the native counterpart of the portal page with the same name.
///
/// The screen leads with one state and at most one primary action, then says
/// anything wrong in one box and lists the account, remote access and new devices.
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
            ScrollView {
                VStack(alignment: .leading, spacing: Theme.Spacing.lg) {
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
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(Theme.Spacing.lg)
            }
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
            OmnesisAccountNotice(text: failure, symbol: "exclamationmark.triangle.fill", tint: Theme.danger)
                .accessibilityIdentifier("omnesisAccount.failure")
        }
        if let notice = CloudRelayPresentation.notice(status) {
            OmnesisAccountNotice(text: notice, symbol: "info.circle.fill", tint: Theme.accent)
                .accessibilityIdentifier("omnesisAccount.notice")
        }
        if status.connect?.existingAccount == true, status.connect?.state == "done" {
            OmnesisAccountNotice(
                text: CloudRelayPresentation.existingAccount(inviteUnused: status.connect?.inviteUnused == true),
                symbol: "info.circle.fill",
                tint: Theme.accent
            )
            OmnesisAccountSecondaryButton(title: String(localized: "OK")) { perform(.acknowledgeConnect) }
                .disabled(model.busy != nil)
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
            OmnesisAccountLinkSection(
                status: status,
                busy: busy,
                unlinking: model.busy == .accountUnlink || model.busy == .googleUnlink,
                onManage: { model.openAccountPage() },
                confirm: { confirming = $0 }
            )
            OmnesisAccountRemoteAccessSection(status: status, busy: model.busy) { operation in
                if operation == .disable, usesRelay { confirming = .turnOff } else { perform(operation) }
            }
            if status.account?.linked == true, let enrollment = status.deviceEnrollment {
                OmnesisAccountNewDevicesSection(enrollment: enrollment, busy: busy, perform: perform)
                OmnesisAccountSignInsSection(enrollment: enrollment)
            }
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

/// The state headline with its one action.
@available(iOS 17.0, *)
struct OmnesisAccountHero: View {
    let status: CloudRelayStatus
    let signup: CloudRelaySignupAccess
    /// Why the invite was refused, said under it until it is edited.
    var refusal: String?
    let busy: CloudRelayOperation?
    let onConnect: (CloudRelayConnectIntent, _ invite: String?) -> Void
    let onOpenSignIn: () -> Void
    let perform: (CloudRelayOperation) -> Void
    @State private var invite = ""
    @State private var inviteEdited = false
    /// Trying an unfinished connection again brings back the choice of account.
    @State private var retrying = false

    private var phase: CloudRelayPhase {
        status.phase
    }

    var body: some View {
        let copy = CloudRelayPresentation.hero(status, signup: signup)
        OmnesisCard(padding: Theme.Spacing.lg) {
            VStack(alignment: .leading, spacing: Theme.Spacing.md) {
                HStack(alignment: phase.inProgress ? .center : .firstTextBaseline, spacing: Theme.Spacing.sm) {
                    indicator
                    VStack(alignment: .leading, spacing: Theme.Spacing.xs) {
                        Text(copy.title)
                            .font(.title3.bold())
                            .foregroundStyle(Theme.textPrimary)
                            .fixedSize(horizontal: false, vertical: true)
                            .accessibilityAddTraits(.isHeader)
                        if let hostname = copy.hostname {
                            Text(hostname)
                                .font(Theme.monospace(size: 14, weight: .medium))
                                .foregroundStyle(Theme.textPrimary)
                                .textSelection(.enabled)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                }
                Text(copy.lede)
                    .font(.subheadline)
                    .foregroundStyle(Theme.textSecondary)
                    .fixedSize(horizontal: false, vertical: true)
                actions
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .accessibilityIdentifier("omnesisAccount.hero.\(phase.rawValue)")
    }

    @ViewBuilder
    private var indicator: some View {
        switch phase {
        case .notConnected:
            EmptyView()
        case .failed where status.choosingConnect:
            EmptyView()
        case .waiting, .registering, .linking:
            ProgressView().controlSize(.small)
        case .unfinished:
            dot(Theme.warning)
        case .failed:
            dot(Theme.danger)
        case .connected:
            dot(Theme.success)
        case .reconnecting, .disconnected:
            dot(Theme.warning)
        case .off, .unavailable:
            dot(Theme.textMuted)
        }
    }

    private func dot(_ color: Color) -> some View {
        Circle()
            .fill(color)
            .frame(width: 10, height: 10)
            .accessibilityHidden(true)
    }

    @ViewBuilder
    private var actions: some View {
        switch phase {
        case .notConnected:
            connectChoices
        case .failed where status.choosingConnect:
            // The relay refused to create the account: the ways to connect that are left.
            connectChoices
        case .waiting:
            OmnesisAccountWaiting(connect: status.connect, busy: busy, onOpenSignIn: onOpenSignIn, perform: perform)
        case .unfinished where retrying:
            connectChoices
        case .unfinished:
            primary("Try again", working: "Connecting…", action: .connect(.existing)) { retrying = true }
            Button { perform(.startOver) } label: {
                Text(isBusy(.startOver) ? String(localized: "Starting over…") : String(localized: "Start over")).frame(maxWidth: .infinity)
            }
            .buttonStyle(.bordered)
            .controlSize(.large)
            .disabled(busy != nil || status.can?.startOver != true)
            .accessibilityIdentifier("omnesisAccount.startOver")
        case .failed:
            // The gateway does not say which of the two ways the failed attempt began with.
            primary("Try again", working: "Connecting…", action: .connect(.existing)) { onConnect(.existing, nil) }
        case .disconnected:
            primary("Reconnect", working: "Reconnecting…", action: .reconnect, enabled: status.can?.reconnect == true) {
                perform(.reconnect)
            }
        case .off:
            primary("Turn on", working: "Turning on…", action: .enable, enabled: status.can?.enable == true) {
                perform(.enable)
            }
            .accessibilityIdentifier("omnesisAccount.turnOn")
            OmnesisAccountFootnote(text: CloudRelayPresentation.turnOnFootnote)
        case .connected, .reconnecting, .registering, .linking, .unavailable:
            EmptyView()
        }
    }

    /// Both ways start the same sign-in; the relay's page opens on the matching form. Where the relay
    /// creates no account, only signing in is offered, with the reason; where it needs an invite, that is pasted first.
    @ViewBuilder
    private var connectChoices: some View {
        let token = signup == .inviteOnly ? CloudRelaySignup.invite(in: invite) : nil
        if signup.offersCreate {
            if signup == .inviteOnly { inviteField(complete: token != nil) }
            primary(
                "Create an Omnesis account",
                working: "Connecting…",
                action: .connect(.create, invite: token),
                enabled: signup == .open || token != nil
            ) {
                inviteEdited = false
                onConnect(.create, token)
            }
            .accessibilityIdentifier("omnesisAccount.create")
            Button { onConnect(.existing, nil) } label: {
                Text(isBusy(.connect(.existing)) ? "Connecting…" : "I already have one").frame(maxWidth: .infinity)
            }
            .buttonStyle(.bordered)
            .controlSize(.large)
            .disabled(busy != nil)
            .accessibilityIdentifier("omnesisAccount.existing")
        } else {
            if let note = CloudRelaySignup.note(signup) {
                Text(note)
                    .font(.subheadline)
                    .foregroundStyle(Theme.textPrimary)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("omnesisAccount.signupNote")
            }
            primary("I already have one", working: "Connecting…", action: .connect(.existing)) { onConnect(.existing, nil) }
                .accessibilityIdentifier("omnesisAccount.existing")
        }
    }

    @ViewBuilder
    private func inviteField(complete: Bool) -> some View {
        let problem = refusal.flatMap { inviteEdited ? nil : $0 }
            ?? (!complete && !invite.isEmpty
                ? String(localized: "That isn't a whole invite link. Copy all of it, including the part after #.") : nil)
        VStack(alignment: .leading, spacing: Theme.Spacing.xs) {
            Text(CloudRelaySignup.note(.inviteOnly) ?? "")
                .font(.subheadline)
                .foregroundStyle(Theme.textPrimary)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("omnesisAccount.signupNote")
            TextField("Paste the invite link you were sent", text: Binding(get: { invite }, set: {
                invite = $0
                inviteEdited = true
            }))
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
            .textFieldStyle(.roundedBorder)
            .disabled(busy != nil)
            .accessibilityLabel("Invite link")
            .accessibilityIdentifier("omnesisAccount.invite")
            if let problem {
                Text(problem).font(.footnote).foregroundStyle(Theme.danger).fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    private func isBusy(_ operation: CloudRelayOperation) -> Bool {
        busy == operation
    }

    private func primary(
        _ title: LocalizedStringKey,
        working: LocalizedStringKey,
        action: CloudRelayOperation,
        enabled: Bool = true,
        run: @escaping () -> Void
    )
        -> some View {
        Button(action: run) {
            Text(isBusy(action) ? working : title).frame(maxWidth: .infinity)
        }
        .buttonStyle(.borderedProminent)
        .controlSize(.large)
        .tint(Theme.accent)
        .disabled(busy != nil || !enabled)
    }
}

/// The sign-in under way: reopen it, cancel it, or finish it on another device with a code.
@available(iOS 17.0, *)
struct OmnesisAccountWaiting: View {
    let connect: CloudRelayStatus.Connect?
    let busy: CloudRelayOperation?
    let onOpenSignIn: () -> Void
    let perform: (CloudRelayOperation) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.md) {
            if CloudRelayPresentation.connectBrowserURL(connect) != nil {
                Button(action: onOpenSignIn) {
                    Text(connect?.verification == nil ? "Open sign-in" : "Open security check").frame(maxWidth: .infinity)
                }
                .buttonStyle(.borderedProminent)
                .controlSize(.large)
                .tint(Theme.accent)
                .disabled(busy != nil)
                .accessibilityIdentifier("omnesisAccount.openSignIn")
            }
            Button { perform(.cancelConnect) } label: {
                Text(busy == .cancelConnect ? "Cancelling…" : "Cancel").frame(maxWidth: .infinity)
            }
            .buttonStyle(.bordered)
            .controlSize(.large)
            .disabled(busy != nil)
            .accessibilityIdentifier("omnesisAccount.cancel")
            elsewhere
        }
    }

    /// The relay's short address is only shown; the code is what the other device needs.
    @ViewBuilder
    private var elsewhere: some View {
        let address = CloudRelayPresentation.httpsURL(connect?.connectShortUrl) ?? CloudRelayPresentation.httpsURL(connect?.connectUrl)
        if CloudRelayPresentation.httpsURL(connect?.connectUrl) != nil, let address,
           let code = CloudRelayPresentation.connectCode(connect?.code) {
            let shown = Text(CloudRelayPresentation.displayAddress(address)).bold()
            VStack(alignment: .leading, spacing: Theme.Spacing.sm) {
                Divider()
                Text("Or on another device, visit \(shown) and enter")
                    .font(.subheadline)
                    .foregroundStyle(Theme.textSecondary)
                    .fixedSize(horizontal: false, vertical: true)
                HStack(spacing: Theme.Spacing.md) {
                    Text(code)
                        .font(Theme.monospace(size: 24, weight: .semibold))
                        .foregroundStyle(Theme.textPrimary)
                        .textSelection(.enabled)
                        .accessibilityIdentifier("omnesisAccount.code")
                    OmnesisAccountCopyButton(text: code, label: "Copy code")
                }
                if let expires = CloudRelayPresentation.clock(connect?.expiresAt) {
                    Text("The code works until \(expires).")
                        .font(.footnote)
                        .foregroundStyle(Theme.textMuted)
                }
            }
        }
    }
}

/// A problem or limit, set apart from the sections it concerns.
@available(iOS 17.0, *)
struct OmnesisAccountNotice: View {
    let text: String
    let symbol: String
    let tint: Color

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            Image(systemName: symbol)
                .foregroundStyle(tint)
                .accessibilityHidden(true)
            Text(text)
                .font(.subheadline)
                .foregroundStyle(Theme.textPrimary)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(Theme.Spacing.md)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.bgSecondary, in: RoundedRectangle(cornerRadius: Theme.Radius.large, style: .continuous))
    }
}

/// Copies a short value and says so for a moment.
@available(iOS 17.0, *)
struct OmnesisAccountCopyButton: View {
    let text: String
    let label: String
    @State private var copied = false

    var body: some View {
        Button {
            UIPasteboard.general.string = text
            copied = true
        } label: {
            Image(systemName: copied ? "checkmark" : "doc.on.doc")
                .font(.body)
                .foregroundStyle(copied ? Theme.success : Theme.accent)
                .frame(width: Theme.tapTarget, height: Theme.tapTarget)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(copied ? "Copied" : label)
        .task(id: copied) {
            guard copied else { return }
            try? await Task.sleep(for: .seconds(2))
            copied = false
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
