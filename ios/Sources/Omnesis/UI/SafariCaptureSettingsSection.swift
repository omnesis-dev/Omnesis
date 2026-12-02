// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// Settings for the Safari extension: whether it can reach the gateway, how
/// to turn it on in Safari, and what it reads. Absent from a build that
/// carries no Safari extension.
struct SafariCaptureSettingsSection: View {
    typealias Confirm = @MainActor () async -> SafariCaptureConfirmation

    let pairing: Pairing?
    private let fixed: SafariCaptureStatus?
    private let confirm: Confirm
    @State private var status: SafariCaptureStatus
    @State private var showsWhatsSent: Bool
    @State private var confirming = false
    /// How the last confirmation the person started ended, until they start another.
    @State private var outcome: SafariCaptureConfirmation?

    /// `status` and `outcome` pin the section for previews. The app starts
    /// from what it knows without the Keychain and reads the credential once
    /// on screen; `confirm` runs the passkey step-up on the gateway's page.
    init(
        pairing: Pairing?,
        status: SafariCaptureStatus? = nil,
        showsWhatsSent: Bool = false,
        outcome: SafariCaptureConfirmation? = nil,
        confirm: @escaping Confirm = { await SafariCaptureAppBridge.confirmWithPasskey() }
    ) {
        self.pairing = pairing
        fixed = status
        self.confirm = confirm
        let initial: SafariCaptureStatus = if !SafariCaptureCredentials.isAvailable {
            .unavailable
        } else {
            pairing == nil ? .unpaired : .preparing
        }
        _status = State(initialValue: status ?? initial)
        _showsWhatsSent = State(initialValue: showsWhatsSent)
        _outcome = State(initialValue: outcome)
    }

    var body: some View {
        if status != .unavailable {
            Section {
                Label {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(title)
                        Text(detail)
                            .font(.footnote)
                            .foregroundStyle(Theme.textSecondary)
                    }
                } icon: {
                    Image(systemName: symbol).foregroundStyle(tint)
                }
                .task(id: pairing) { await refresh() }
                if status == .blocked(.confirmWithPasskey) {
                    confirmButton
                }
                if status == .ready {
                    VStack(alignment: .leading, spacing: 6) {
                        Text("Turn it on in Safari").font(.subheadline)
                        Text(
                            "In the Settings app, open Safari's Extensions and choose Omnesis. "
                                + "Allow the extension, then choose the websites it may read."
                        )
                        .font(.footnote)
                        .foregroundStyle(Theme.textSecondary)
                    }
                }
                DisclosureGroup(isExpanded: $showsWhatsSent) {
                    PhoneSetupLedgerView(ledger: SafariCaptureStatus.ledger, style: .plain)
                } label: {
                    Text("What's sent")
                        .font(.subheadline)
                        .foregroundStyle(Theme.textPrimary)
                }
                .tint(Theme.textSecondary)
            } header: {
                Text("Safari")
            } footer: {
                Text("Pause capture or exclude a site from the Omnesis button in Safari's page menu.")
            }
            .listRowBackground(Theme.bgSecondary)
        }
    }

    /// Opens the gateway's page for the passkey; the section says how it ended below the button.
    private var confirmButton: some View {
        VStack(alignment: .leading, spacing: 6) {
            Button {
                Task { await runConfirmation() }
            } label: {
                if confirming {
                    HStack(spacing: 8) {
                        ProgressView()
                        Text("Waiting for your passkey…")
                    }
                } else {
                    Label("Confirm with passkey", systemImage: "person.badge.key")
                }
            }
            .disabled(confirming)
            .accessibilityIdentifier("settings.safari.confirmWithPasskey")
            if let note = outcome.flatMap({ Self.note(for: $0) }) {
                Text(note)
                    .font(.footnote)
                    .foregroundStyle(Theme.textSecondary)
            }
        }
    }

    /// What the section says after a confirmation that did not finish.
    static func note(for outcome: SafariCaptureConfirmation) -> String? {
        switch outcome {
        case .confirmed, .unavailable: nil
        case .cancelled: "Nothing changed. Confirm when you're ready."
        case .notConfirmed: "Your gateway didn't get the confirmation. Try again."
        case .failed: "Couldn't reach your gateway. Try again."
        }
    }

    private func runConfirmation() async {
        confirming = true
        outcome = nil
        let ended = await confirm()
        outcome = ended
        confirming = false
        if fixed == nil { status = await read() }
    }

    private var title: String {
        switch status {
        case .ready: "Ready to save pages you read"
        case .preparing: "Connecting to your gateway"
        case .blocked(.gatewayUpdateNeeded): "Update your gateway"
        case .blocked(.confirmWithPasskey): "Confirm it's you"
        case .blocked(.stepUp(.required)): "Waiting for your passkey"
        case .blocked(.stepUp(.unavailable)): "Security lock is on"
        case .unpaired, .unavailable: "Pair this iPhone first"
        }
    }

    private var detail: String {
        switch status {
        case .ready:
            "Pages you stay on in Safari are saved to your index, like the desktop browser extension."
        case .preparing:
            "Safari capture starts once your gateway has issued its credential."
        case .blocked(.gatewayUpdateNeeded):
            "Safari capture needs a newer version of Omnesis on your gateway. It starts once the "
                + "gateway is updated."
        case .blocked(.confirmWithPasskey):
            "Your gateway asks for your passkey before giving Safari access. You confirm on your "
                + "gateway's own page."
        case .blocked(.stepUp(.required)):
            "Your gateway asks for a passkey confirmation before giving Safari access. Update Omnesis "
                + "on your gateway to confirm it from this iPhone, or finish on your home network if "
                + "this iPhone was paired with a code."
        case .blocked(.stepUp(.unavailable)):
            "Your gateway is holding new access while its security lock is on. Safari capture "
                + "starts once the lock is lifted on the computer running Omnesis."
        case .unpaired, .unavailable:
            "Safari capture uses this iPhone's gateway connection."
        }
    }

    private var symbol: String {
        switch status {
        case .ready: "safari.fill"
        case .preparing: "arrow.triangle.2.circlepath"
        case .blocked: "lock.shield"
        case .unpaired, .unavailable: "safari"
        }
    }

    private var tint: Color {
        switch status {
        case .ready: Theme.success
        case .preparing, .blocked: Theme.warning
        case .unpaired, .unavailable: Theme.textSecondary
        }
    }

    /// The credential is minted after pairing and can be refused later, so
    /// the section keeps reading it while it is on screen: often while it
    /// waits for one, seldom once it has one.
    private func refresh() async {
        guard fixed == nil else { return }
        while !Task.isCancelled {
            let latest = await read()
            if Task.isCancelled { return }
            status = latest
            try? await Task.sleep(for: .seconds(latest == .preparing ? 2 : 20))
        }
    }

    private func read() async -> SafariCaptureStatus {
        let pairing = pairing
        let latest = await Task.detached { SafariCaptureStatus.current(pairing: pairing) }.value
        if latest == .preparing, let block = SafariCaptureAppBridge.block { return .blocked(block) }
        return latest
    }
}

#if DEBUG
#Preview("Safari — ready") {
    Form { SafariCaptureSettingsSection(pairing: nil, status: .ready) }
}

#Preview("Safari — what's sent") {
    Form { SafariCaptureSettingsSection(pairing: nil, status: .ready, showsWhatsSent: true) }
}

#Preview("Safari — connecting") {
    Form { SafariCaptureSettingsSection(pairing: nil, status: .preparing) }
}

#Preview("Safari — confirm with passkey") {
    Form { SafariCaptureSettingsSection(pairing: nil, status: .blocked(.confirmWithPasskey)) }
}

#Preview("Safari — passkey page closed") {
    Form {
        SafariCaptureSettingsSection(pairing: nil, status: .blocked(.confirmWithPasskey), outcome: .cancelled)
    }
}

#Preview("Safari — passkey on an older gateway") {
    Form { SafariCaptureSettingsSection(pairing: nil, status: .blocked(.stepUp(.required))) }
}

#Preview("Safari — security lock") {
    Form { SafariCaptureSettingsSection(pairing: nil, status: .blocked(.stepUp(.unavailable))) }
}

#Preview("Safari — gateway needs an update") {
    Form { SafariCaptureSettingsSection(pairing: nil, status: .blocked(.gatewayUpdateNeeded)) }
}

#Preview("Safari — unpaired") {
    Form { SafariCaptureSettingsSection(pairing: nil, status: .unpaired) }
}
#endif
#endif
