// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// What is wrong, in one group: a sentence per problem and the details to paste when asking for help.
/// `messages` may be empty when the headline already says what is wrong; the details are still offered.
@available(iOS 17.0, *)
struct OmnesisAccountProblems: View {
    let messages: [String]
    /// Built when copied, so the block carries the time of the tap.
    let details: () -> String
    @State private var copied = false

    var body: some View {
        Section {
            ForEach(messages, id: \.self) { message in
                LeadingRow(symbolOnTop: true) {
                    Image(systemName: "exclamationmark.triangle").foregroundStyle(Theme.warning)
                } content: {
                    Text(message).font(.subheadline).foregroundStyle(Theme.textPrimary)
                }
                .hairlineFromEdge()
            }
            GroupedActionRow(title: copied ? String(localized: "Copied") : String(localized: "Copy details")) {
                UIPasteboard.general.string = details()
                copied = true
            }
            .accessibilityIdentifier("omnesisAccount.copyDetails")
            .task(id: copied) {
                guard copied else { return }
                try? await Task.sleep(for: .seconds(2))
                copied = false
            }
        } header: {
            if !messages.isEmpty {
                GroupHeading(CloudRelayPresentation.problemsTitle(count: messages.count))
                    .accessibilityIdentifier("omnesisAccount.problems")
            }
        } footer: {
            Text(CloudRelayPresentation.problemsHelp)
        }
        .groupedRows()
    }
}

/// Whether this gateway is on the person's Omnesis account, with the way to manage the account.
@available(iOS 17.0, *)
struct OmnesisAccountLinkSection: View {
    let status: CloudRelayStatus
    let onManage: () -> Void

    var body: some View {
        if CloudRelayPresentation.accountShown(status) {
            Section {
                GroupedRow(title: CloudRelayPresentation.accountLine(status), caption: hints)
                if CloudRelayPresentation.accountLinked(status),
                   CloudRelayPresentation.accountPageURL(relayUrl: status.config?.relayUrl) != nil {
                    GroupedActionRow(title: CloudRelayPresentation.manageAccount, action: onManage)
                        .accessibilityIdentifier("omnesisAccount.manage")
                }
            } header: {
                GroupHeading(String(localized: "Account"))
            }
            .groupedRows()
        }
    }

    private var hints: String? {
        let hints = CloudRelayPresentation.accountHints(status)
        return hints.isEmpty ? nil : hints.joined(separator: "\n")
    }
}

/// Leaving the account, alone at the end of the page.
@available(iOS 17.0, *)
struct OmnesisAccountUnlinkSection: View {
    let status: CloudRelayStatus
    let busy: Bool
    let unlinking: Bool
    let confirm: (OmnesisAccountConfirmation) -> Void

    private var offered: Bool {
        guard CloudRelayPresentation.accountShown(status), CloudRelayPresentation.accountLinked(status) else { return false }
        return omnesis ? status.account?.canUnlink == true : status.google?.canUnlink == true
    }

    private var omnesis: Bool {
        CloudRelayPresentation.usesOmnesisAccount(status)
    }

    var body: some View {
        if offered {
            Section {
                GroupedActionRow(
                    title: unlinking ? CloudRelayPresentation.unlinking : CloudRelayPresentation.unlink,
                    destructive: true,
                    running: unlinking
                ) { confirm(omnesis ? .unlinkAccount : .unlinkGoogle) }
                    .disabled(busy)
                    .accessibilityIdentifier("omnesisAccount.unlink")
            }
            .groupedRows()
        }
    }
}

/// The public address, whether it answers, and the switch that stops access from outside.
/// While remote access is off the headline's own button turns it back on.
@available(iOS 17.0, *)
struct OmnesisAccountRemoteAccessSection: View {
    let status: CloudRelayStatus
    let busy: CloudRelayOperation?
    let perform: (CloudRelayOperation) -> Void

    var body: some View {
        let address = status.publicMcp?.url
        if address != nil || status.enabled {
            Section {
                if let address { addressRows(address) }
                if status.enabled {
                    GroupedActionRow(
                        title: busy == .disable ? String(localized: "Turning off…") : String(localized: "Turn off"),
                        running: busy == .disable
                    ) { perform(.disable) }
                        .disabled(busy != nil || status.can?.disable != true)
                        .accessibilityIdentifier("omnesisAccount.turnOff")
                }
            } header: {
                GroupHeading(String(localized: "Remote access"))
            } footer: {
                if status.enabled { Text(CloudRelayPresentation.turnOffFootnote) }
            }
            .groupedRows()
        }
    }

    @ViewBuilder
    private func addressRows(_ address: String) -> some View {
        let state = CloudRelayPresentation.addressState(status)
        GatewaySettingsCopyRow(text: address).joinedBelow(state != nil)
        if let state { GatewaySettingsNote(text: state).joinedAbove() }
    }
}

/// What happens when a new device signs in.
@available(iOS 17.0, *)
struct OmnesisAccountNewDevicesSection: View {
    let enrollment: CloudRelayStatus.DeviceEnrollment
    let busy: Bool
    let perform: (CloudRelayOperation) -> Void

    var body: some View {
        Section {
            ForEach(CloudRelayPresentation.policyChoices) { choice in
                let selected = enrollment.policy == choice.id
                GroupedChoiceRow(title: choice.title, caption: choice.text, selected: selected) {
                    if !selected { perform(.setEnrollmentPolicy(choice.id)) }
                }
                .disabled(busy)
                .accessibilityIdentifier("omnesisAccount.policy.\(choice.id)")
            }
        } header: {
            GroupHeading(String(localized: "New devices"))
        } footer: {
            Text(String(localized: "What happens when a new device signs in to your Omnesis account."))
        }
        .groupedRows()
    }
}

/// The sign-ins on the account that this gateway has on record, and what each means for a new device.
@available(iOS 17.0, *)
struct OmnesisAccountSignInsSection: View {
    let enrollment: CloudRelayStatus.DeviceEnrollment

    var body: some View {
        let rows = CloudRelayPresentation.signIns(enrollment)
        let page = CloudRelayPresentation.passkeyPage(enrollment)
        if !rows.isEmpty {
            Section {
                ForEach(rows) { row in
                    GroupedRow(
                        title: row.name,
                        caption: row.detail,
                        captionColor: row.confirmed ? Theme.textSecondary : Theme.warning
                    )
                }
                if let page { Link(String(localized: "Open the gateway's page"), destination: page) }
            } header: {
                GroupHeading(String(localized: "Sign-ins on your account"))
            } footer: {
                if page != nil {
                    Text(String(localized:
                        "A passkey is confirmed once on this gateway's own page. Open it in a browser signed in to the gateway."))
                }
            }
            .groupedRows()
        }
    }
}
#endif
