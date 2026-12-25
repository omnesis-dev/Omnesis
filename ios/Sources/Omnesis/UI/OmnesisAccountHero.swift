// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// The state headline, and what can be done about it.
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
        Section { headline }.listSectionSpacing(.compact)
        actions
    }

    private var headline: some View {
        let copy = CloudRelayPresentation.hero(status, signup: signup)
        return PageHeader(title: "", detail: copy.lede) {
            HStack(alignment: .firstTextBaseline, spacing: Theme.Spacing.sm) {
                indicator
                Text(copy.title)
                    .font(.title2.weight(.semibold))
                    .foregroundStyle(Theme.textPrimary)
                    .accessibilityAddTraits(.isHeader)
            }
            if let hostname = copy.hostname {
                Text(hostname)
                    .font(.body.monospaced())
                    .foregroundStyle(Theme.textPrimary)
                    .textSelection(.enabled)
            }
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
            mark(width: 20) { ProgressView().controlSize(.small) }
        case .failed:
            dot(Theme.danger)
        case .connected:
            dot(Theme.success)
        case .unfinished, .reconnecting, .disconnected:
            dot(Theme.warning)
        case .off, .unavailable:
            dot(Theme.textMuted)
        }
    }

    private func dot(_ color: Color) -> some View {
        mark(width: 9) { Circle().fill(color).frame(width: 9, height: 9) }
    }

    /// As tall as one line of the title, so the mark stands beside its first line at any text size.
    private func mark(width: CGFloat, @ViewBuilder _ content: () -> some View) -> some View {
        Text(verbatim: " ")
            .font(.title2.weight(.semibold))
            .frame(width: width)
            .overlay(content: content)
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
            Section {
                primary(String(localized: "Try again")) { retrying = true }
                secondary(
                    busy == .startOver ? String(localized: "Starting over…") : String(localized: "Start over"),
                    enabled: status.can?.startOver == true
                ) { perform(.startOver) }
                    .accessibilityIdentifier("omnesisAccount.startOver")
            }
        case .failed:
            // The gateway does not say which of the two ways the failed attempt began with.
            Section {
                primary(busy == .connect(.existing) ? String(localized: "Connecting…") : String(localized: "Try again")) {
                    onConnect(.existing, nil)
                }
            }
        case .disconnected:
            Section {
                primary(
                    busy == .reconnect ? String(localized: "Reconnecting…") : String(localized: "Reconnect"),
                    enabled: status.can?.reconnect == true
                ) { perform(.reconnect) }
            }
        case .off:
            Section {
                primary(
                    busy == .enable ? String(localized: "Turning on…") : String(localized: "Turn on"),
                    enabled: status.can?.enable == true
                ) { perform(.enable) }
                    .accessibilityIdentifier("omnesisAccount.turnOn")
            }
        case .connected, .reconnecting, .registering, .linking, .unavailable:
            EmptyView()
        }
    }

    /// Both ways start the same sign-in; the relay's page opens on the matching form. Where the relay
    /// creates no account, only signing in is offered, with the reason; where it needs an invite, that is pasted first.
    @ViewBuilder
    private var connectChoices: some View {
        let token = signup == .inviteOnly ? CloudRelaySignup.invite(in: invite) : nil
        let existing = busy == .connect(.existing) ? String(localized: "Connecting…") : String(localized: "I already have one")
        if signup.offersCreate {
            if signup == .inviteOnly { inviteField(complete: token != nil) }
            Section {
                primary(
                    busy == .connect(.create, invite: token)
                        ? String(localized: "Connecting…") : String(localized: "Create an Omnesis account"),
                    enabled: signup == .open || token != nil
                ) {
                    inviteEdited = false
                    onConnect(.create, token)
                }
                .accessibilityIdentifier("omnesisAccount.create")
                secondary(existing) { onConnect(.existing, nil) }
                    .accessibilityIdentifier("omnesisAccount.existing")
            }
        } else {
            Section {
                if let note = CloudRelaySignup.note(signup) { signupNote(note) }
                primary(existing) { onConnect(.existing, nil) }
                    .accessibilityIdentifier("omnesisAccount.existing")
            }
        }
    }

    private func signupNote(_ text: String) -> some View {
        Text(text)
            .font(.subheadline)
            .foregroundStyle(Theme.textPrimary)
            .pageHeaderRow()
            .accessibilityIdentifier("omnesisAccount.signupNote")
    }

    @ViewBuilder
    private func inviteField(complete: Bool) -> some View {
        let problem = refusal.flatMap { inviteEdited ? nil : $0 }
            ?? (!complete && !invite.isEmpty
                ? String(localized: "That isn't a whole invite link. Copy all of it, including the part after #.") : nil)
        if let note = CloudRelaySignup.note(.inviteOnly) {
            Section { signupNote(note) }.listSectionSpacing(.compact)
        }
        Section {
            GroupedField(
                label: String(localized: "Invite link"),
                text: Binding(get: { invite }, set: {
                    invite = $0
                    inviteEdited = true
                }),
                placeholder: String(localized: "Paste the invite link you were sent"),
                problem: problem
            )
            .keyboardType(.URL)
            .disabled(busy != nil)
            .accessibilityIdentifier("omnesisAccount.invite")
        }
        .groupedRows()
        .listSectionSpacing(.compact)
    }

    private func primary(_ title: String, enabled: Bool = true, action: @escaping () -> Void) -> some View {
        Button(title, action: action)
            .buttonStyle(GroupedConfirmButtonStyle())
            .disabled(busy != nil || !enabled)
            .pageButtonRow()
    }

    private func secondary(_ title: String, enabled: Bool = true, action: @escaping () -> Void) -> some View {
        Button(title, action: action)
            .buttonStyle(GroupedSecondaryButtonStyle())
            .disabled(busy != nil || !enabled)
            .pageButtonRow()
    }
}

/// The sign-in under way: reopen it, cancel it, or finish it on another device with a code.
@available(iOS 17.0, *)
private struct OmnesisAccountWaiting: View {
    let connect: CloudRelayStatus.Connect?
    let busy: CloudRelayOperation?
    let onOpenSignIn: () -> Void
    let perform: (CloudRelayOperation) -> Void

    var body: some View {
        Section {
            if CloudRelayPresentation.connectBrowserURL(connect) != nil {
                Button(
                    connect?.verification == nil ? String(localized: "Open sign-in") : String(localized: "Open security check"),
                    action: onOpenSignIn
                )
                .buttonStyle(GroupedConfirmButtonStyle())
                .disabled(busy != nil)
                .pageButtonRow()
                .accessibilityIdentifier("omnesisAccount.openSignIn")
            }
            Button(busy == .cancelConnect ? String(localized: "Cancelling…") : String(localized: "Cancel")) {
                perform(.cancelConnect)
            }
            .buttonStyle(GroupedSecondaryButtonStyle())
            .disabled(busy != nil)
            .pageButtonRow()
            .accessibilityIdentifier("omnesisAccount.cancel")
        }
        elsewhere
    }

    /// The relay's short address is only shown; the code is what the other device needs.
    @ViewBuilder
    private var elsewhere: some View {
        let address = CloudRelayPresentation.httpsURL(connect?.connectShortUrl) ?? CloudRelayPresentation.httpsURL(connect?.connectUrl)
        if CloudRelayPresentation.httpsURL(connect?.connectUrl) != nil, let address,
           let code = CloudRelayPresentation.connectCode(connect?.code) {
            Section {
                GroupedRow(title: String(localized: "Visit"), caption: CloudRelayPresentation.displayAddress(address))
                    .textSelection(.enabled)
                GatewaySettingsCopyRow(text: code, label: String(localized: "Then enter this code"), isCode: true)
                    .accessibilityIdentifier("omnesisAccount.code")
            } header: {
                GroupHeading(String(localized: "On another device"))
            } footer: {
                if let expires = CloudRelayPresentation.clock(connect?.expiresAt) {
                    Text(String(localized: "The code works until \(expires)."))
                }
            }
            .groupedRows()
        }
    }
}
#endif
