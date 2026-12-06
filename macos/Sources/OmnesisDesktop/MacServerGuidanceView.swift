// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import DesktopCore
import Foundation
import SwiftUI

/// Whether the Mac that keeps the library stays awake, as one checklist row. The power watcher reports
/// adapter changes; while the row needs the person it also re-checks every few seconds, so changing the
/// sleep setting updates it without a button.
struct DesktopMacServerPrerequisite: View {
    @Environment(\.scenePhase) private var scenePhase
    let flow: DesktopMacServerPowerFlow
    var primaryAction = true
    /// Accepted for callers that size the row by state; the row is always compact.
    var compactReady = false
    var compactChecking = false
    @State private var showSteps = false

    var body: some View {
        row
            .task { await flow.refresh() }
            .task(id: flow.ready) {
                guard !flow.ready else { return }
                while !Task.isCancelled {
                    do { try await Task.sleep(for: .seconds(5)) } catch { return }
                    await flow.refresh()
                }
            }
            .onChange(of: scenePhase) { if scenePhase == .active { Task { await flow.refresh() } } }
            .desktopPage(isPresented: $showSteps) { DesktopMacServerGuidanceView() }
    }

    @ViewBuilder private var row: some View {
        switch flow.status {
        case .ready:
            DesktopChecklistRow(kind: .ready, title: "Stays awake when plugged in")
        case .needed, .checking:
            DesktopChecklistRow(kind: .working, title: "Checking sleep settings…")
        case .sleepEnabled, .onBattery, .unavailable:
            DesktopChecklistRow(kind: .attention, title: title, detail: detail) {
                Button("Show Steps") { showSteps = true }.buttonStyle(DesktopButtonStyle(primary: primaryAction))
                    .accessibilityIdentifier("mac-server-steps")
            }
            .accessibilityIdentifier("mac-server-power-status")
        }
    }

    private var title: String {
        switch flow.status {
        case .onBattery: "Plug this Mac into power"
        case .unavailable: "Sleep settings couldn’t be checked"
        default: "Keep this Mac awake"
        }
    }

    private var detail: String {
        switch flow.status {
        case .onBattery: "Your library needs this Mac on power to stay available."
        case .unavailable: "Follow the steps to make sure this Mac doesn’t sleep."
        default: "Turn off automatic sleep so your other devices can always reach your library."
        }
    }
}

/// How to keep the library's Mac awake, as a page in the window.
struct DesktopMacServerGuidanceView: View {
    var openSettings: @MainActor () -> Bool = {
        NSWorkspace.shared.open(URL(fileURLWithPath: "/System/Applications/System Settings.app", isDirectory: true))
    }

    @State private var settingsUnavailable = false
    private var energyPane: String {
        DesktopMacServerGuidance.desktopEnergyPane(macOSMajorVersion: ProcessInfo.processInfo.operatingSystemVersion.majorVersion)
    }

    var body: some View {
        DesktopPage(
            title: "Keep this Mac awake",
            subtitle: "Your library is available to your other devices only while this Mac is on. The screen can turn off and stay locked.",
            width: DesktopDesignTokens.Layout.formWidth
        ) {
            Button("Open System Settings") { settingsUnavailable = !openSettings() }
                .buttonStyle(DesktopButtonStyle(primary: true)).accessibilityIdentifier("mac-server-open-settings")
        } content: {
            steps("On a desktop Mac, like a Mac mini", symbol: "macmini", [
                "Open System Settings, then \(energyPane).",
                "Turn on “Prevent automatic sleeping when the display is off”.",
            ])
            steps("On a MacBook", symbol: "laptopcomputer", [
                "Plug in its power adapter and keep the lid open.",
                "Open System Settings, then Battery, then Options.",
                "Turn on “Prevent automatic sleeping on power adapter when the display is off”.",
            ])
            if settingsUnavailable {
                DesktopStatusCard(kind: .attention, title: "Open System Settings from the Apple menu", message: "Then follow the steps above.")
            }
            Text("After a restart, sign in to this Mac so Omnesis can open again.")
                .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
            Link("Apple’s guide to sleep settings", destination: DesktopMacServerGuidance.appleGuide).desktopTextLink()
                .font(DesktopDesignTokens.Typography.secondary)
                .accessibilityIdentifier("mac-server-apple-guide")
        }
    }

    private func steps(_ title: String, symbol: String, _ lines: [String]) -> some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.medium) {
            Label(title, systemImage: symbol).font(DesktopDesignTokens.Typography.body.weight(.semibold))
                .accessibilityAddTraits(.isHeader)
            ForEach(Array(lines.enumerated()), id: \.offset) { index, line in
                HStack(alignment: .firstTextBaseline, spacing: DesktopDesignTokens.Space.medium) {
                    Text("\(index + 1)").font(DesktopDesignTokens.Typography.metadata.weight(.semibold)).monospacedDigit()
                        .foregroundStyle(DesktopTheme.accent)
                        .frame(width: 20, height: 20).background(DesktopTheme.accent.opacity(0.12), in: Circle())
                        .accessibilityHidden(true)
                    Text(line).font(DesktopDesignTokens.Typography.body).fixedSize(horizontal: false, vertical: true)
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(DesktopDesignTokens.Space.regular)
        .background(DesktopTheme.elevated, in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large))
        .overlay(RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large).strokeBorder(DesktopTheme.border))
    }
}

#Preview("Mac library host guidance") { NavigationStack { DesktopMacServerGuidanceView() }.frame(width: 760, height: 620) }
