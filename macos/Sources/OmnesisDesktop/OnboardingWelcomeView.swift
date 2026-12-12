// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import DesktopCore
import SwiftUI

/// The first screen: what Omnesis does in three lines, one way forward, and a quiet second path for
/// people who already have a library elsewhere.
struct DesktopWelcomeStep: View {
    @Environment(DesktopStore.self) private var store
    @Binding var choosingHome: Bool
    @Binding var joining: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.section) {
            VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.regular) {
                feature("bubble.left.and.text.bubble.right", "Ask in your own words", "Get answers from your mail, messages and notes.")
                feature("magnifyingglass", "Find anything", "Search everything you’ve collected in one place.")
                feature("lock.shield", "Private by design", "Your library stays on a computer you own.")
            }
            .padding(.vertical, DesktopDesignTokens.Space.small)
            VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.medium) {
                Button { choosingHome = true } label: { Text("Get Started").frame(minWidth: 160) }
                    .buttonStyle(DesktopButtonStyle(primary: true)).controlSize(.large)
                    .keyboardShortcut(.defaultAction)
                    .accessibilityIdentifier("create-library")
                Button("I already use Omnesis on another computer") { joining = true }
                .buttonStyle(.link).foregroundStyle(DesktopTheme.accent).font(DesktopDesignTokens.Typography.secondary)
                .accessibilityIdentifier("find-library")
                Text("macOS may ask for Local Network access so this Mac can find your library nearby.")
                    .font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    private func feature(_ symbol: String, _ title: String, _ detail: String) -> some View {
        HStack(alignment: .center, spacing: DesktopDesignTokens.Space.regular) {
            Image(systemName: symbol).font(.system(size: 18, weight: .medium)).foregroundStyle(DesktopTheme.accent)
                .frame(width: 40, height: 40)
                .background(DesktopTheme.accent.opacity(0.1), in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.medium))
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(DesktopDesignTokens.Typography.body.weight(.semibold))
                Text(detail).font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
            }
        }
        .accessibilityElement(children: .combine)
    }
}

/// Where the library lives: two large choices, This Mac chosen to start with, and one Continue.
struct DesktopHomeChoiceStep: View {
    @Environment(DesktopStore.self) private var store
    var back: (() -> Void)?
    /// Choosing another computer goes on to how this Mac will use it.
    var elsewhere: () -> Void
    private enum Home { case thisMac, elsewhere }
    @State private var choice = Home.thisMac

    var body: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.section) {
            if store.state.phase == .chooseHome, let message = store.state.message {
                DesktopStatusCard(kind: .attention, title: "Omnesis didn’t find a library on your account", message: message)
                    .accessibilityIdentifier("home-not-found")
            }
            HStack(alignment: .top, spacing: DesktopDesignTokens.Space.regular) {
                DesktopChoiceCard(
                    symbol: "desktopcomputer",
                    title: "This Mac",
                    detail: "Best for a Mac that stays on, like a Mac mini or an iMac.",
                    footnote: availableStorage.map { "\($0) free" },
                    selected: choice == .thisMac
                ) { choice = .thisMac }
                    .accessibilityIdentifier("home-this-mac")
                DesktopChoiceCard(
                    symbol: "network",
                    title: "Another computer",
                    detail: "Use a library on a computer that’s always on. This Mac connects to it.",
                    selected: choice == .elsewhere
                ) { choice = .elsewhere }
                    .accessibilityIdentifier("home-elsewhere")
            }
            .fixedSize(horizontal: false, vertical: true)
            HStack(spacing: DesktopDesignTokens.Space.medium) {
                if let back {
                    Button("Back", action: back).buttonStyle(DesktopButtonStyle()).controlSize(.large)
                        .accessibilityIdentifier("onboarding-back")
                }
                Spacer()
                // Progress lives in the button that started it, never on its own below the page.
                Button { proceed() } label: {
                    HStack(spacing: DesktopDesignTokens.Space.small) {
                        if store.busy { ProgressView().controlSize(.small).accessibilityLabel("Working") }
                        Text("Continue")
                    }.frame(minWidth: 120)
                }
                    .buttonStyle(DesktopButtonStyle(primary: true)).controlSize(.large)
                    .keyboardShortcut(.defaultAction)
                    .accessibilityIdentifier("use-this-mac")
            }
        }
    }

    private func proceed() {
        switch choice {
        case .thisMac:
            store.command("prepare", params: ["mode": .string("home"), "name": .string(Host.current().localizedName ?? "My Mac")])
        case .elsewhere:
            elsewhere()
        }
    }

    private var availableStorage: String? {
        guard let values = try? FileManager.default.homeDirectoryForCurrentUser
            .resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey]),
            let bytes = values.volumeAvailableCapacityForImportantUsage else { return nil }
        return ByteCountFormatter.string(fromByteCount: bytes, countStyle: .file)
    }
}

/// Joining a library kept on another computer: whether this Mac also collects, then account sign-in,
/// which finds the library.
struct DesktopJoinStep: View {
    @Environment(DesktopStore.self) private var store
    var back: () -> Void
    @State private var collect = true

    var body: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.section) {
            HStack(alignment: .top, spacing: DesktopDesignTokens.Space.regular) {
                DesktopChoiceCard(
                    symbol: "tray.and.arrow.down",
                    title: "Also collect from this Mac",
                    detail: "Add this Mac’s mail, messages and files to your library, and use it here.",
                    selected: collect
                ) { collect = true }
                    .accessibilityIdentifier("join-collect")
                DesktopChoiceCard(
                    symbol: "magnifyingglass",
                    title: "Just use Omnesis here",
                    detail: "Ask and search your library on this Mac. Nothing on this Mac is added.",
                    selected: !collect
                ) { collect = false }
                    .accessibilityIdentifier("join-use-only")
            }
            .fixedSize(horizontal: false, vertical: true)
            Text("You can change this later in Settings.")
                .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
            HStack(spacing: DesktopDesignTokens.Space.medium) {
                Button("Back", action: back).buttonStyle(DesktopButtonStyle()).controlSize(.large)
                    .accessibilityIdentifier("onboarding-back")
                Spacer()
                Button { join() } label: {
                    HStack(spacing: DesktopDesignTokens.Space.small) {
                        if store.busy { ProgressView().controlSize(.small).accessibilityLabel("Working") }
                        Text("Sign In to Find Your Library")
                    }
                }
                .buttonStyle(DesktopButtonStyle(primary: true)).controlSize(.large)
                .keyboardShortcut(.defaultAction)
                .accessibilityIdentifier("join-sign-in")
            }
            Text("The computer that keeps your library must be connected to the same Omnesis account.")
                .font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    private func join() {
        var params = DesktopAccountIntent.existing.parameters(invite: "", termsAccepted: false)
        params["collect"] = .bool(collect)
        store.command("connect", params: params)
    }
}
