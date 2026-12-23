// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

// One row of the device list (`DevicesView.swift`): the always-visible header
// with the device's identity and status, the failure notice for whatever action
// last failed on it, and the credentials section it expands into. Credentials
// are listed and revoked here; new ones are issued from the CLI.

@available(iOS 17.0, *)
struct DeviceCard: View {
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    let device: DeviceRecord
    /// Whether this card is the device backing the current app session.
    var isThis = false
    /// `nil` until the row has been expanded once and the fetch resolved.
    let tokens: [TokenRecord]?
    /// Why the last action on this device failed, rendered under the header
    /// so the message lands where the action was taken.
    var failure: String?
    var onExpand: () async -> Void = {}
    var onRevokeDevice: () -> Void = {}
    var onForgetDevice: () -> Void = {}
    var onRepairDevice: () -> Void = {}
    var onRevokeToken: (String) -> Void = { _ in }
    var mutationsDisabled = false
    /// Set where the owner may choose an integration's access level from this phone; called once it changed.
    var onAccessLevelChanged: (() async -> Void)?
    private let previewAccess: AccessOverview?
    var care = DeviceCardCare()

    @State private var expanded: Bool

    init(
        device: DeviceRecord,
        isThis: Bool = false,
        tokens: [TokenRecord]?,
        failure: String? = nil,
        onExpand: @escaping () async -> Void = {},
        onRevokeDevice: @escaping () -> Void = {},
        onForgetDevice: @escaping () -> Void = {},
        onRepairDevice: @escaping () -> Void = {},
        onRevokeToken: @escaping (String) -> Void = { _ in },
        mutationsDisabled: Bool = false,
        onAccessLevelChanged: (() async -> Void)? = nil,
        previewAccess: AccessOverview? = nil,
        care: DeviceCardCare = DeviceCardCare(),
        startExpanded: Bool = false
    ) {
        self.device = device
        self.isThis = isThis
        self.tokens = tokens
        self.failure = failure
        self.onExpand = onExpand
        self.onRevokeDevice = onRevokeDevice
        self.onForgetDevice = onForgetDevice
        self.onRepairDevice = onRepairDevice
        self.onRevokeToken = onRevokeToken
        self.mutationsDisabled = mutationsDisabled
        self.onAccessLevelChanged = onAccessLevelChanged
        self.previewAccess = previewAccess
        self.care = care
        self._expanded = State(initialValue: startExpanded)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            header
            if let enrollment = device.enrollment {
                DeviceJoinRow(enrollment: enrollment)
                    .padding(.top, Theme.Spacing.sm)
            }
            if !device.notices.isEmpty {
                DeviceNoticesView(notices: device.notices, expanded: expanded, care: care)
                    .padding(.top, Theme.Spacing.sm)
            }
            if let failure {
                failureBanner(failure)
                    .padding(.top, Theme.Spacing.sm)
            }
            if expanded {
                Rectangle()
                    .fill(Theme.borderLight)
                    .frame(height: 1)
                    .padding(.top, Theme.Spacing.md)
                tokenSection
                    .padding(.top, Theme.Spacing.md)
            }
        }
        .padding(Theme.Spacing.md)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.bgSecondary)
        .overlay(
            RoundedRectangle(cornerRadius: Theme.Radius.large)
                .stroke(isThis ? Theme.accent : Theme.border, lineWidth: isThis ? 1.5 : 1)
        )
        .clipShape(RoundedRectangle(cornerRadius: Theme.Radius.large))
    }

    /// The refusal, in the card that produced it. Not collapsible with the
    /// row: the message must survive the user tapping the header shut.
    private func failureBanner(_ text: String) -> some View {
        HStack(alignment: .top, spacing: 6) {
            Image(systemName: "exclamationmark.triangle.fill")
                .font(.system(size: 11))
                .foregroundStyle(Theme.danger)
            Text(text)
                .scaledFont(size: 12)
                .foregroundStyle(Theme.danger)
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
        }
        .padding(Theme.Spacing.sm)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.danger.opacity(0.10))
        .overlay(
            RoundedRectangle(cornerRadius: Theme.Radius.medium)
                .stroke(Theme.danger.opacity(0.4), lineWidth: 1)
        )
        .clipShape(RoundedRectangle(cornerRadius: Theme.Radius.medium))
    }

    private var header: some View {
        Button {
            withAnimation(.easeInOut(duration: 0.15)) { expanded.toggle() }
            if expanded {
                Task { await onExpand() }
            }
        } label: {
            HStack(spacing: Theme.Spacing.sm) {
                Image(systemName: DeviceKindMeta.icon(device.kind))
                    .font(.system(size: 16))
                    .foregroundStyle(Theme.textSecondary)
                    .frame(width: 22)
                VStack(alignment: .leading, spacing: 3) {
                    HStack(spacing: 6) {
                        Text(device.name)
                            .scaledFont(size: 15, weight: .semibold)
                            .foregroundStyle(Theme.textPrimary)
                            .lineLimit(1)
                        if isThis {
                            thisDeviceBadge
                        }
                        if device.isRevoked {
                            revokedBadge
                        }
                    }
                    HStack(spacing: 6) {
                        Text(DeviceKindMeta.label(device.kind))
                            .scaledFont(size: 11)
                            .foregroundStyle(Theme.textMuted)
                        if let integration = device.capabilities?.agentIntegration {
                            Text("· \(agentHarnessLabel(integration.harness))")
                                .scaledFont(size: 11)
                                .foregroundStyle(Theme.textMuted)
                                .lineLimit(1)
                        } else if let host = device.capabilities?.hostname, !host.isEmpty {
                            Text("· \(host)")
                                .scaledFont(size: 11, design: .monospaced)
                                .foregroundStyle(Theme.textMuted)
                                .lineLimit(1)
                        }
                        if !device.isRevoked, let version = device.version, !version.isEmpty {
                            Text("· \(version)")
                                .scaledFont(size: 11)
                                .foregroundStyle(Theme.textMuted)
                                .fixedSize()
                        }
                    }
                    statusLabel
                }
                // The identity column takes the width the icon, menu and
                // chevron leave, so the name is never squeezed by the
                // fixed-size status line beneath it.
                .layoutPriority(1)
                Spacer(minLength: 0)
                deviceMenu
                Image(systemName: expanded ? "chevron.up" : "chevron.down")
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundStyle(Theme.textMuted)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    /// Named for VoiceOver, which would otherwise read the ellipsis symbol.
    private var deviceMenu: some View {
        deviceActionsMenu
            .accessibilityLabel("Device actions")
            .accessibilityIdentifier("devices.actions")
    }

    /// Every action on the device, from the one list `DeviceActions.menu` gives.
    private var deviceActionsMenu: some View {
        Menu {
            ForEach(DeviceActions.menu(
                for: device, isThis: isThis, canUpdate: care.canUpdate, keptPaired: care.managedReason != nil
            )) { item in
                Button(role: item.action.destructive ? .destructive : nil) {
                    perform(item.action)
                } label: {
                    Label(item.action.title, systemImage: item.action.symbol)
                }
                .disabled(!item.enabled)
            }
        } label: {
            Image(systemName: "ellipsis")
                .font(.system(size: 14, weight: .semibold))
                .foregroundStyle(Theme.textMuted)
                .frame(width: 28, height: 28)
                .contentShape(Rectangle())
        }
        .disabled(mutationsDisabled)
    }

    private func perform(_ action: DeviceAction) {
        switch action {
        case .update: care.onUpdate()
        case .repair: onRepairDevice()
        case .revoke: onRevokeDevice()
        case .forget: onForgetDevice()
        }
    }

    private var thisDeviceBadge: some View {
        Text("This device")
            .scaledFont(size: 9, weight: .semibold)
            .tracking(0.3)
            .textCase(.uppercase)
            .foregroundStyle(Theme.accent)
            .padding(.horizontal, 6)
            .padding(.vertical, 2)
            .overlay(
                Capsule().stroke(Theme.accent.opacity(0.5), lineWidth: 1)
            )
    }

    private var revokedBadge: some View {
        Text("Revoked")
            .scaledFont(size: 9, weight: .semibold)
            .tracking(0.3)
            .textCase(.uppercase)
            .foregroundStyle(Theme.danger)
            .padding(.horizontal, 6)
            .padding(.vertical, 2)
            .overlay(
                Capsule().stroke(Theme.danger.opacity(0.5), lineWidth: 1)
            )
    }

    /// Revoked first; then activity for the current client, live transport
    /// for others, then last activity.
    private var statusLabel: some View {
        let activeNow = !device.isRevoked && (isThis || device.online == true)
        return HStack(spacing: 5) {
            Circle()
                .fill(activeNow ? Theme.success : Theme.textMuted)
                .frame(width: 6, height: 6)
            if !device.isRevoked, let value = device.connectionPath, let path = GatewayConnectionPath(rawValue: value) {
                GatewayConnectionPill(path: path)
            } else {
                Text(DeviceGrouping.statusLine(device, isCurrent: isThis))
                    .scaledFont(size: 11, weight: .medium)
                    .foregroundStyle(activeNow ? Theme.success : Theme.textMuted)
                    .lineLimit(1)
            }
        }
        .fixedSize()
    }

    private var tokenSection: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.sm) {
            timesRow
            Text(device.id)
                .scaledFont(size: 11, design: .monospaced)
                .foregroundStyle(Theme.textMuted)
                .textSelection(.enabled)
                .lineLimit(1)
                .truncationMode(.middle)
            // A revoked integration keeps its row only to be taken off its level.
            if let onAccessLevelChanged, device.kind == DevicePairingRequest.integrationKind,
               !device.isRevoked || device.accessLevelId != nil {
                IntegrationLevelRow(device: device, previewOverview: previewAccess, changed: onAccessLevelChanged)
            }
            if !device.isRevoked, device.versionState == "behind" {
                note(DeviceCareCopy.versionBehind)
            }
            if let reason = care.managedReason {
                note(reason)
            }
            if let health = care.health {
                DeviceHealthSection(entry: health, asking: care.asking || mutationsDisabled, onRun: care.onRunHealth)
                    .padding(.top, Theme.Spacing.xs)
            }
            if device.isPhone {
                DeviceNotificationsSection(device: device, onWithdraw: care.onWithdrawRelay)
                    .disabled(mutationsDisabled)
                    .padding(.vertical, Theme.Spacing.xs)
            }
            if let tokens {
                if tokens.isEmpty {
                    Text("No tokens")
                        .scaledFont(size: 12)
                        .foregroundStyle(Theme.textMuted)
                } else {
                    Text("CREDENTIALS")
                        .scaledFont(size: 10, weight: .semibold)
                        .tracking(0.6)
                        .foregroundStyle(Theme.textMuted)
                    ForEach(tokens) { token in
                        TokenRow(
                            token: token,
                            onRevoke: mutationsDisabled || care.managedReason != nil ? nil : { onRevokeToken(token.id) }
                        )
                    }
                }
                if !device.isRevoked {
                    cliFootnote
                }
            } else {
                LoadingSkeleton(style: .compact, count: 2, label: "Loading tokens…")
            }
        }
    }

    private func note(_ text: String) -> some View {
        Text(text)
            .scaledFont(size: 12)
            .foregroundStyle(Theme.textSecondary)
            .fixedSize(horizontal: false, vertical: true)
    }

    /// Where a new credential comes from. A revoked device cannot be issued
    /// one, so the note is only shown for a live device.
    private var cliFootnote: some View {
        (Text("Extra credentials are issued from the CLI: ")
            + Text("omnesis tokens create --device <device> --scopes …")
            .font(.scaledSystem(size: 10, design: .monospaced, at: dynamicTypeSize)))
            .font(.scaledSystem(size: 10, at: dynamicTypeSize))
            .foregroundStyle(Theme.textMuted)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.top, Theme.Spacing.xs)
    }

    private var timesRow: some View {
        HStack(spacing: Theme.Spacing.md) {
            metaPair(label: "Paired", value: formatUnixMillisAgo(device.pairedAt))
            metaPair(
                label: "Last activity",
                value: isThis ? "now" : device.lastSeenAt.map(formatUnixMillisAgo) ?? "not recorded"
            )
            Spacer(minLength: 0)
        }
    }

    private func metaPair(label: String, value: String) -> some View {
        VStack(alignment: .leading, spacing: 1) {
            Text(label)
                .scaledFont(size: 10)
                .foregroundStyle(Theme.textMuted)
            Text(value)
                .scaledFont(size: 12)
                .foregroundStyle(Theme.textSecondary)
        }
    }
}

private func agentHarnessLabel(_ harness: String) -> String {
    switch harness.lowercased() {
    case "openclaw": "OpenClaw"
    case "hermes": "Hermes"
    default: harness
    }
}

// MARK: - Previews

#if DEBUG
@available(iOS 17.0, *)
private struct DeviceCardPreview: View {
    let device: DeviceRecord
    let tokens: [TokenRecord]?

    var body: some View {
        ScrollView {
            DeviceCard(device: device, tokens: tokens, startExpanded: true)
                .padding(Theme.Spacing.lg)
        }
        .background(Theme.bgPrimary.ignoresSafeArea())
        .environment(AppStore.preview())
    }
}

@available(iOS 17.0, *)
#Preview("Device card — credentials") {
    DeviceCardPreview(
        device: PreviewMocks.deviceCollector,
        tokens: PreviewMocks.deviceTokens[PreviewMocks.deviceCollector.id]
    )
}

@available(iOS 17.0, *)
#Preview("Device card — no tokens") {
    DeviceCardPreview(device: PreviewMocks.deviceAgent, tokens: [])
}

@available(iOS 17.0, *)
#Preview("Device card — loading tokens") {
    DeviceCardPreview(device: PreviewMocks.devicePhone, tokens: nil)
}

@available(iOS 17.0, *)
#Preview("Device card — revoked") {
    DeviceCardPreview(device: PreviewMocks.deviceRevoked, tokens: [])
}

@available(iOS 17.0, *)
#Preview("Device card — joined with Omnesis account") {
    ScrollView {
        DeviceCard(device: PreviewMocks.deviceJoinedWithGoogle, tokens: [])
            .padding(Theme.Spacing.lg)
    }
    .background(Theme.bgPrimary.ignoresSafeArea())
    .environment(AppStore.preview())
}
#endif
#endif
