// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

// The parts of a device's page that look after it, and the sheet that reviews
// a revoke.

/// What the list needs to look after devices, and how it does.
@available(iOS 17.0, *)
struct DevicesListCare {
    let model: DeviceCareModel
    /// The program that depends on parts of this gateway's setup.
    var managed: ManagedInstallation?
    /// The gateway takes the owner's decisions about sign-ins from this phone.
    var ownerActions = false
    var onUpdate: ([DeviceRecord]) async throws -> DeviceCareAnswer = { _ in throw URLError(.cannotConnectToHost) }
    var onRunHealth: (String?) async throws -> DeviceCareAnswer? = { _ in nil }
    var onWithdrawRelay: (DeviceRecord) async throws -> DeviceCareAnswer = { _ in throw URLError(.cannotConnectToHost) }
}

/// The gateway's words, with the commands it wrote between backticks set as
/// code.
func withCode(_ text: String) -> AttributedString {
    let options = AttributedString.MarkdownParsingOptions(interpretedSyntax: .inlineOnlyPreservingWhitespace)
    return (try? AttributedString(markdown: text, options: options)) ?? AttributedString(text)
}

extension DeviceNotice {
    var tint: Color {
        switch tone {
        case .muted: Theme.textSecondary
        case .active: Theme.accent
        case .warning: Theme.warning
        case .danger: Theme.danger
        }
    }
}

/// Something to know about a device, with the explanation and the remedy.
@available(iOS 17.0, *)
struct DeviceNoticeRow: View {
    let notice: DeviceNotice

    var body: some View {
        Label {
            VStack(alignment: .leading, spacing: 2) {
                Text(notice.title).foregroundStyle(Theme.textPrimary)
                ForEach(notice.detail, id: \.self) { line in
                    Text(withCode(line)).font(.footnote).foregroundStyle(Theme.textSecondary)
                }
            }
            .fixedSize(horizontal: false, vertical: true)
        } icon: {
            Image(systemName: symbol).foregroundStyle(notice.tint)
        }
        .accessibilityElement(children: .combine)
    }

    private var symbol: String {
        switch notice.tone {
        case .muted, .active: "arrow.down.circle"
        case .warning, .danger: "exclamationmark.triangle.fill"
        }
    }
}

/// The latest health check of one device: what is wrong first, what passed behind one row, and another check.
@available(iOS 17.0, *)
struct DeviceHealthSection: View {
    let entry: DeviceDoctorEntry
    let asking: Bool
    let onRun: () -> Void

    var body: some View {
        Section {
            if entry.outstanding, let line = entry.line {
                GatewaySettingsWaitingRow(text: line)
            } else if let line = entry.line {
                let went = entry.state != .failed && entry.state != .complete
                Text(withCode(line)).foregroundStyle(went ? Theme.textSecondary : Theme.danger)
            }
            if entry.state == .complete, let report = entry.report { DeviceHealthReport(report: report) }
            if entry.canRun { Button(action, action: onRun).disabled(asking) }
        } header: {
            Text(DeviceCareCopy.healthHeading)
        } footer: {
            if entry.state == .complete, let done = isoDate(entry.completedAt) {
                Text(DeviceCareCopy.healthCompleted(done.formatted(.relative(presentation: .named))))
            }
        }
        .groupedRows()
    }

    private var action: String {
        switch entry.state {
        case .notRun: DeviceCareCopy.healthRunAll
        case .complete: DeviceCareCopy.healthRunAgain
        default: DeviceCareCopy.healthRetry
        }
    }
}

@available(iOS 17.0, *)
private struct DeviceHealthReport: View {
    let report: DoctorReport

    private var checks: [DoctorCheck] {
        report.sections.flatMap(\.checks)
    }

    var body: some View {
        let problems = checks.filter { $0.status == .fail } + checks.filter { $0.status == .warn }
        let others = checks.filter { $0.status != .fail && $0.status != .warn }
        if problems.isEmpty {
            GatewaySettingsNote(text: DeviceCareCopy.healthHealthy, symbol: "checkmark.circle.fill", tint: Theme.success)
        }
        ForEach(problems) { DeviceHealthCheckRow(check: $0) }
        if !others.isEmpty {
            GroupedDisclosure {
                ForEach(others) { DeviceHealthCheckRow(check: $0) }
            } label: {
                Text(DeviceCareCopy.healthOthers(others.count))
            }
        }
    }
}

@available(iOS 17.0, *)
private struct DeviceHealthCheckRow: View {
    let check: DoctorCheck

    var body: some View {
        let (symbol, tint): (String, Color) = switch check.status {
        case .pass: ("checkmark", Theme.success)
        case .warn: ("exclamationmark.triangle.fill", Theme.warning)
        case .fail: ("xmark.circle.fill", Theme.danger)
        case .notApplicable: ("minus", Theme.textMuted)
        case .unknown: ("questionmark", Theme.textMuted)
        }
        Label {
            VStack(alignment: .leading, spacing: 2) {
                Text(withCode(check.message)).foregroundStyle(Theme.textPrimary)
                if let hint = check.hint {
                    Text(withCode(hint)).font(.footnote).foregroundStyle(Theme.textSecondary)
                }
            }
            .fixedSize(horizontal: false, vertical: true)
        } icon: {
            Image(systemName: symbol).foregroundStyle(tint)
        }
        .accessibilityElement(children: .combine)
    }
}

/// How a phone's notifications reach it, and the relay access its owner can
/// take back.
@available(iOS 17.0, *)
struct DeviceNotificationsSection: View {
    let device: DeviceRecord
    let onWithdraw: () -> Void

    var body: some View {
        Section {
            LabeledContent(DeviceCareCopy.transport, value: device.notificationTransport)
            if let consent = device.relayConsent {
                GroupedRow(title: DeviceCareCopy.relayAllowed, caption: approval(consent))
                Button("\(DeviceCareCopy.withdraw)…", role: .destructive, action: onWithdraw)
            }
        } header: {
            Text(DeviceCareCopy.notifications)
        } footer: {
            if device.relayConsent == nil, device.pushPlan?.reasonCode == "relay-disabled" { Text(DeviceCareCopy.relayWaiting) }
        }
        .groupedRows()
    }

    private func approval(_ consent: DeviceRelayConsent) -> String {
        [consent.appId, consent.grantedAt.map { DeviceCareCopy.relayApproved(formatUnixMillisAgo(Int64($0))) }]
            .compactMap(\.self).filter { !$0.isEmpty }.joined(separator: " · ")
    }
}

/// The confirmations of an update and of taking back relay access.
@available(iOS 17.0, *)
struct DeviceCareAlerts: ViewModifier {
    let target: String?
    @Binding var update: [DeviceRecord]?
    @Binding var withdraw: DeviceRecord?
    let onUpdate: ([DeviceRecord]) -> Void
    let onWithdraw: (DeviceRecord) -> Void

    func body(content: Content) -> some View {
        content
            .alert(updateTitle, isPresented: shown($update), presenting: update) { devices in
                Button(devices.count == 1 ? DeviceCareCopy.updateConfirm : DeviceCareCopy.updateAllConfirm) { onUpdate(devices) }
                Button(SourceAdminCopy.cancel, role: .cancel) {}
            } message: { devices in
                Text(DeviceCareCopy.updateDiff(devices, target: target ?? "") + "\n\n" + DeviceCareCopy.updateBody("omnesis update"))
            }
            .alert(withdrawTitle, isPresented: shown($withdraw), presenting: withdraw) { device in
                Button(DeviceCareCopy.withdraw, role: .destructive) { onWithdraw(device) }
                Button(SourceAdminCopy.cancel, role: .cancel) {}
            } message: { _ in
                Text(DeviceCareCopy.withdrawBody)
            }
    }

    private func shown(_ item: Binding<(some Any)?>) -> Binding<Bool> {
        Binding(get: { item.wrappedValue != nil }, set: { if !$0 { item.wrappedValue = nil } })
    }

    private var updateTitle: String {
        guard let update, let target else { return "" }
        return update.count == 1
            ? DeviceCareCopy.updateTitle(name: update[0].name, target: target)
            : DeviceCareCopy.updateManyTitle(count: update.count, target: target)
    }

    private var withdrawTitle: String {
        withdraw.map { DeviceCareCopy.withdrawTitle($0.name) } ?? ""
    }
}

/// Names what revoking the device stops. A device that joined by signing in
/// can also take the trust in that sign-in with it, when the gateway lets
/// this phone decide that.
@available(iOS 17.0, *)
struct RevokeDeviceSheet: View {
    let device: DeviceRecord
    var signIn: TrustedSignIn?
    let onRevoke: (TrustedSignIn?) -> Void
    @State private var stopTrusting = false
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        let review = RevocationReview(device)
        NavigationStack {
            Form {
                Section { PageHeader(title: DeviceCareCopy.revokeTitle(device.name), detail: DeviceCareCopy.revokeBody) }
                if !review.connections.isEmpty { connections(review.connections) }
                if !review.complete {
                    Section {
                        GatewaySettingsNote(
                            text: DeviceCareCopy.revokeIncomplete, symbol: "exclamationmark.triangle.fill", tint: Theme.warning
                        )
                    }
                    .groupedRows()
                }
                if let signIn {
                    Section {
                        Toggle(DeviceCareCopy.stopTrusting(signIn.label), isOn: $stopTrusting).tint(Theme.accent)
                    } footer: {
                        Text(DeviceCareCopy.stopTrustingHint(signIn.label))
                    }
                    .groupedRows()
                }
                Section {
                    Button(DeviceAction.revoke.title, role: .destructive) {
                        dismiss()
                        onRevoke(stopTrusting ? signIn : nil)
                    }
                    .accessibilityIdentifier("devices.revoke.confirm")
                }
                .groupedRows()
            }
            .groupedPage()
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
            }
        }
        .omnesisColorScheme()
        // The button that revokes is in sight from the start.
        .presentationDetents(review.connections.isEmpty && signIn == nil ? [.medium, .large] : [.large])
        .presentationDragIndicator(.visible)
    }

    private func connections(_ names: [String]) -> some View {
        Section {
            ForEach(names, id: \.self) { Text($0) }
        } header: {
            Text(names.count == 1 ? DeviceCareCopy.revokeStopsOne : DeviceCareCopy.revokeStopsMany)
        } footer: {
            Text(DeviceCareCopy.revokeOthers)
        }
        .groupedRows()
    }
}
#endif
