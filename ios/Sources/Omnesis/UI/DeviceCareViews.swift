// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

// The parts of a device's card that look after it, and the sheet that reviews
// a revoke.

/// What a device's card can show and do beyond its identity and credentials.
struct DeviceCardCare {
    /// The latest health check; nil when the gateway has none to give.
    var health: DeviceDoctorEntry?
    /// A health check is being asked for, so no other can be.
    var asking = false
    /// Why the device must stay paired, when another program depends on it.
    var managedReason: String?
    /// The gateway would command this device to update.
    var canUpdate = false
    var onUpdate: () -> Void = {}
    var onRunHealth: () -> Void = {}
    var onWithdrawRelay: () -> Void = {}
}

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

/// What needs knowing about a device; the explanations and the remedy only
/// once its card is open.
@available(iOS 17.0, *)
struct DeviceNoticesView: View {
    let notices: [DeviceNotice]
    let expanded: Bool
    let care: DeviceCardCare

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            ForEach(notices) { notice in
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Circle().fill(tint(notice.tone)).frame(width: 6, height: 6).alignmentGuide(.firstTextBaseline) { $0[.bottom] + 2 }
                    VStack(alignment: .leading, spacing: 2) {
                        Text(notice.title)
                            .scaledFont(size: 12, weight: .medium)
                            .foregroundStyle(tint(notice.tone))
                        if expanded {
                            ForEach(notice.detail, id: \.self) { line in
                                Text(withCode(line)).scaledFont(size: 12).foregroundStyle(Theme.textSecondary)
                            }
                            if notice.updateResolves, care.canUpdate {
                                DeviceCardButton(title: DeviceCareCopy.updateNow, action: care.onUpdate)
                            }
                        }
                    }
                    .fixedSize(horizontal: false, vertical: true)
                }
            }
        }
    }

    private func tint(_ tone: DeviceNotice.Tone) -> Color {
        switch tone {
        case .muted: Theme.textMuted
        case .active: Theme.accent
        case .warning: Theme.warning
        case .danger: Theme.danger
        }
    }
}

@available(iOS 17.0, *)
struct DeviceCardButton: View {
    let title: String
    var destructive = false
    let action: () -> Void
    @Environment(\.isEnabled) private var isEnabled

    var body: some View {
        Button(action: action) {
            Text(title)
                .scaledFont(size: 13, weight: .semibold)
                .foregroundStyle(!isEnabled ? Theme.textMuted : destructive ? Theme.danger : Theme.accent)
                .frame(minHeight: 32)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}

@available(iOS 17.0, *)
private struct DeviceSectionTitle: View {
    let text: String

    var body: some View {
        Text(text)
            .scaledFont(size: 10, weight: .semibold)
            .tracking(0.6)
            .textCase(.uppercase)
            .foregroundStyle(Theme.textMuted)
    }
}

/// The latest health check of one device, and the button that asks for
/// another.
@available(iOS 17.0, *)
struct DeviceHealthSection: View {
    let entry: DeviceDoctorEntry
    let asking: Bool
    let onRun: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack {
                DeviceSectionTitle(text: DeviceCareCopy.healthHeading)
                Spacer(minLength: 0)
                if entry.canRun {
                    DeviceCardButton(title: action, action: onRun).disabled(asking)
                }
            }
            if let line = entry.line {
                Text(withCode(line))
                    .scaledFont(size: 12)
                    .foregroundStyle(entry.state == .failed || entry.state == .complete ? Theme.danger : Theme.textSecondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if entry.state == .complete, let report = entry.report {
                if let done = isoDate(entry.completedAt) {
                    Text(DeviceCareCopy.healthCompleted(done.formatted(.relative(presentation: .named))))
                        .scaledFont(size: 11)
                        .foregroundStyle(Theme.textMuted)
                }
                DeviceHealthReport(report: report)
            }
        }
    }

    private var action: String {
        switch entry.state {
        case .notRun: DeviceCareCopy.healthRun
        case .complete: DeviceCareCopy.healthRunAgain
        default: DeviceCareCopy.healthRetry
        }
    }
}

@available(iOS 17.0, *)
private struct DeviceHealthReport: View {
    let report: DoctorReport

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(verdict)
                .scaledFont(size: 13, weight: .semibold)
                .foregroundStyle(!report.ok ? Theme.danger : healthy ? Theme.success : Theme.warning)
            ForEach(report.sections, id: \.section) { section in
                Text(section.section)
                    .scaledFont(size: 11, weight: .semibold)
                    .foregroundStyle(Theme.textMuted)
                ForEach(section.checks, content: row)
            }
        }
    }

    private var healthy: Bool {
        report.ok && report.summary.warnings == 0
    }

    private var verdict: String {
        healthy
            ? DeviceCareCopy.healthHealthy
            : DeviceCareCopy.healthProblems(errors: report.summary.errors, warnings: report.summary.warnings)
    }

    private func row(_ check: DoctorCheck) -> some View {
        let (symbol, tint): (String, Color) = switch check.status {
        case .pass: ("checkmark", Theme.success)
        case .warn: ("exclamationmark", Theme.warning)
        case .fail: ("xmark", Theme.danger)
        case .notApplicable: ("minus", Theme.textMuted)
        case .unknown: ("questionmark", Theme.textMuted)
        }
        return HStack(alignment: .firstTextBaseline, spacing: 6) {
            Image(systemName: symbol)
                .font(.system(size: 10, weight: .bold))
                .foregroundStyle(tint)
                .frame(width: 14)
            VStack(alignment: .leading, spacing: 1) {
                Text(withCode(check.message)).scaledFont(size: 12).foregroundStyle(Theme.textPrimary)
                if let hint = check.hint {
                    Text(withCode(hint)).scaledFont(size: 11).foregroundStyle(Theme.textMuted)
                }
            }
            .fixedSize(horizontal: false, vertical: true)
        }
    }
}

/// How a phone's notifications reach it, and the relay access its owner can
/// take back.
@available(iOS 17.0, *)
struct DeviceNotificationsSection: View {
    let device: DeviceRecord
    let onWithdraw: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            DeviceSectionTitle(text: DeviceCareCopy.notifications)
            HStack {
                Text(DeviceCareCopy.transport).foregroundStyle(Theme.textSecondary)
                Spacer(minLength: Theme.Spacing.sm)
                Text(device.notificationTransport).foregroundStyle(Theme.textPrimary)
            }
            .scaledFont(size: 12)
            if let consent = device.relayConsent {
                HStack {
                    VStack(alignment: .leading, spacing: 1) {
                        Text(DeviceCareCopy.relayAllowed).scaledFont(size: 12).foregroundStyle(Theme.textPrimary)
                        Text(approval(consent)).scaledFont(size: 11).foregroundStyle(Theme.textMuted)
                    }
                    Spacer(minLength: Theme.Spacing.sm)
                    DeviceCardButton(title: DeviceCareCopy.withdraw, destructive: true, action: onWithdraw)
                }
            } else if device.pushPlan?.reasonCode == "relay-disabled" {
                Text(DeviceCareCopy.relayWaiting)
                    .scaledFont(size: 12)
                    .foregroundStyle(Theme.textMuted)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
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
        SourceSheet(title: DeviceCareCopy.revokeTitle(device.name)) {
            SourceSheetNote(text: DeviceCareCopy.revokeBody)
            if !review.connections.isEmpty {
                SourceSheetNote(text: review.connections.count == 1 ? DeviceCareCopy.revokeStopsOne : DeviceCareCopy.revokeStopsMany)
                ForEach(Array(review.connections.enumerated()), id: \.offset) { _, connection in
                    Text(verbatim: "• " + connection)
                        .scaledFont(size: 13, weight: .medium)
                        .foregroundStyle(Theme.textPrimary)
                }
                SourceSheetNote(text: DeviceCareCopy.revokeOthers)
            }
            if !review.complete {
                Text(DeviceCareCopy.revokeIncomplete)
                    .scaledFont(size: 13)
                    .foregroundStyle(Theme.warning)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let signIn {
                Toggle(isOn: $stopTrusting) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(DeviceCareCopy.stopTrusting(signIn.label))
                            .scaledFont(size: 14, weight: .medium)
                            .foregroundStyle(Theme.textPrimary)
                        Text(DeviceCareCopy.stopTrustingHint(signIn.label))
                            .scaledFont(size: 12)
                            .foregroundStyle(Theme.textSecondary)
                    }
                    .fixedSize(horizontal: false, vertical: true)
                }
                .tint(Theme.accent)
            }
            SourceSheetActions(confirm: DeviceCareCopy.revokeConfirm, destructive: true, onCancel: { dismiss() }, onConfirm: {
                dismiss()
                onRevoke(stopTrusting ? signIn : nil)
            })
        }
    }
}
#endif
