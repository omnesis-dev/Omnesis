// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import DesktopCore
import Foundation
import SwiftUI

/// Whether the Mac that keeps the library stays available, as checklist rows: staying awake, and on a
/// desktop Mac whether Omnesis starts again by itself after a restart. A laptop that sleeps is a
/// supported library. Power guidance is optional. The power
/// watcher reports adapter changes; while something needs the person the rows also re-check every
/// few seconds, so changing a setting updates them without a button.
struct DesktopMacServerPrerequisite: View {
    @Environment(\.scenePhase) private var scenePhase
    let flow: DesktopMacServerPowerFlow
    var primaryAction = true
    var openUsersAndGroups: @MainActor () -> Void = { NSWorkspace.shared.open(DesktopMacServerGuidance.usersAndGroups) }
    @State private var showSteps = false

    var body: some View {
        VStack(spacing: 0) {
            row
            if !flow.laptop, let restart = flow.restart {
                DesktopRowSeparator()
                restartRow(restart)
            }
        }
        .task { await flow.refresh() }
        .task(id: flow.satisfied) {
            guard !flow.satisfied else { return }
            while !Task.isCancelled {
                do { try await Task.sleep(for: .seconds(5)) } catch { return }
                await flow.refresh()
            }
        }
        .onChange(of: scenePhase) { if scenePhase == .active { Task { await flow.refresh() } } }
        .desktopPage(isPresented: $showSteps) { DesktopMacServerGuidanceView(observation: flow.observation) }
    }

    @ViewBuilder private var row: some View {
        switch flow.status {
        case .ready:
            DesktopChecklistRow(kind: .ready, title: "Stays awake when plugged in", detail: readyDetail) {
                if flow.autoRestartOff {
                    Button("Show Steps") { showSteps = true }.buttonStyle(DesktopButtonStyle(primary: false))
                        .accessibilityIdentifier("mac-server-steps")
                }
            }
            .accessibilityIdentifier("mac-server-power-status")
        case .needed, .checking:
            DesktopChecklistRow(kind: .working, title: "Checking sleep settings…")
        case .sleepEnabled, .onBattery, .unavailable:
            if flow.laptop && flow.status == .sleepEnabled {
                DesktopChecklistRow(kind: .paused, title: "Your library pauses while this Mac sleeps", detail: Self.laptopSleepDetail) {
                    Button("Keep It Awake…") { showSteps = true }.buttonStyle(DesktopButtonStyle(primary: false))
                        .accessibilityIdentifier("mac-server-steps")
                }
                .accessibilityIdentifier("mac-server-power-status")
            } else {
                DesktopChecklistRow(kind: .attention, title: title, detail: detail) {
                    Button("Show Steps") { showSteps = true }.buttonStyle(DesktopButtonStyle(primary: primaryAction))
                        .accessibilityIdentifier("mac-server-steps")
                }
                .accessibilityIdentifier("mac-server-power-status")
            }
        }
    }

    static func batteryDetail(_ observation: DesktopMacServerPowerObservation?) -> String {
        if observation?.staysAwakeOnPower == true {
            return "Plug in this Mac and keep the lid open so your phone and assistants can reach your library."
        }
        return "Plug in this Mac and keep the lid open. In Battery settings, prevent automatic sleep while plugged in."
    }

    static let laptopSleepDetail = "Assistants and your phone can’t reach your library while the lid is closed or this Mac sleeps. "
        + "Your phone keeps what it collects and sends it when this Mac wakes."

    private func restartRow(_ note: DesktopMacServerGuidance.RestartNote) -> some View {
        DesktopChecklistRow(
            kind: note.kind == .ready ? .ready : note.kind == .attention ? .attention : .off,
            title: note.title,
            detail: note.detail
        ) {
            if note.offersAutomaticLogin {
                Button("Open Users & Groups", action: openUsersAndGroups)
                    .buttonStyle(DesktopButtonStyle(primary: note.needsPerson && primaryAction && flow.ready))
                    .accessibilityIdentifier("mac-server-automatic-login")
            }
        }
        .accessibilityIdentifier("mac-server-restart-status")
    }

    /// What still matters once sleep is off: a MacBook's lid, and starting up again after a power cut
    /// on Macs that can.
    private var readyDetail: String? {
        if flow.laptop { return "Keep the lid open. Closing it puts a MacBook to sleep unless a display is connected." }
        if flow.autoRestartOff { return "Also let it start up by itself after a power cut." }
        return nil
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
        case .onBattery: Self.batteryDetail(flow.observation)
        case .unavailable: "Follow the steps to make sure this Mac doesn’t sleep."
        default: "Turn off automatic sleep so your other devices can always reach your library."
        }
    }
}

/// How to keep the library's Mac awake, as a page in the window. The steps follow the last check: a
/// known Mac sees only its own steps, with the ones already in place ticked.
struct DesktopMacServerGuidanceView: View {
    var observation: DesktopMacServerPowerObservation?
    var openSettings: @MainActor () -> Bool = {
        NSWorkspace.shared.open(URL(fileURLWithPath: "/System/Applications/System Settings.app", isDirectory: true))
    }

    @State private var settingsUnavailable = false
    private var groups: [DesktopMacServerGuidance.StepGroup] {
        DesktopMacServerGuidance.steps(
            for: observation,
            macOSMajorVersion: ProcessInfo.processInfo.operatingSystemVersion.majorVersion
        )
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
            ForEach(groups, id: \.machine) { group in
                steps(group, labelled: groups.count > 1)
            }
            if settingsUnavailable {
                DesktopStatusCard(kind: .attention, title: "Open System Settings from the Apple menu", message: "Then follow the steps above.")
            }
            restart
            Link("Apple’s guide to sleep settings", destination: DesktopMacServerGuidance.appleGuide).desktopTextLink()
                .font(DesktopDesignTokens.Typography.secondary)
                .accessibilityIdentifier("mac-server-apple-guide")
        }
    }

    /// How this Mac comes back after a restart: one line on a laptop, the reason and the setting on a
    /// desktop Mac. Before the check has read it, the general rule.
    @ViewBuilder private var restart: some View {
        if let note = DesktopMacServerGuidance.restart(for: observation) {
            VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.small) {
                Text(note.title).font(DesktopDesignTokens.Typography.body.weight(note.kind == .note ? .regular : .semibold))
                    .accessibilityIdentifier("mac-server-restart-title")
                if let detail = note.detail {
                    Text(detail).font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                if note.offersAutomaticLogin {
                    Button("Open Users & Groups") { NSWorkspace.shared.open(DesktopMacServerGuidance.usersAndGroups) }
                        .buttonStyle(DesktopButtonStyle()).accessibilityIdentifier("mac-server-guide-automatic-login")
                }
            }
        } else {
            Text("After a restart, Omnesis opens again once you sign in to this Mac.")
                .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
        }
    }

    private func steps(_ group: DesktopMacServerGuidance.StepGroup, labelled: Bool) -> some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.medium) {
            if labelled {
                Label(
                    group.machine == .laptop ? "On a MacBook" : "On a desktop Mac, like a Mac mini",
                    systemImage: group.machine == .laptop ? "laptopcomputer" : "macmini"
                )
                .font(DesktopDesignTokens.Typography.body.weight(.semibold))
                .accessibilityAddTraits(.isHeader)
            }
            ForEach(Array(group.steps.enumerated()), id: \.offset) { index, step in
                HStack(alignment: .top, spacing: DesktopDesignTokens.Space.medium) {
                    ZStack {
                        Circle().fill((step.done ? DesktopTheme.success : DesktopTheme.accent).opacity(0.13))
                        if step.done {
                            Image(systemName: "checkmark").font(.system(size: 9, weight: .bold)).foregroundStyle(DesktopTheme.success)
                        } else {
                            Text("\(index + 1)").font(DesktopDesignTokens.Typography.metadata.weight(.semibold)).monospacedDigit()
                                .foregroundStyle(DesktopTheme.accent)
                        }
                    }
                    .frame(width: 20, height: 20).accessibilityHidden(true)
                    Text(step.text).font(DesktopDesignTokens.Typography.body)
                        .foregroundStyle(step.done ? DesktopTheme.secondary : DesktopTheme.ink)
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(.top, 1)
                }
                .accessibilityElement(children: .combine)
                .accessibilityValue(Text(step.done ? "Done" : ""))
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(DesktopDesignTokens.Space.regular)
        .background(DesktopTheme.elevated, in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large))
        .overlay(RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large).strokeBorder(DesktopTheme.border))
    }
}

#Preview("Mac library host guidance") { NavigationStack { DesktopMacServerGuidanceView() }.frame(width: 760, height: 620) }
