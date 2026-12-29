// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import DesktopCore
import SwiftUI

/// Prefer joining when this Mac already shows signs of a command-line installation.
struct DesktopWelcomeStep: View {
    @Environment(DesktopStore.self) private var store
    @Binding var choosingHome: Bool
    @Binding var joining: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.section) {
            VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.regular) {
                feature("bubble.left.and.text.bubble.right", "Ask in your own words", "Choose an AI service to answer questions about your library.")
                feature("magnifyingglass", "Find anything", "Search your mail, messages and notes without setting up AI.")
                feature("lock.shield", "Private by design", "Your library stays on a computer you own.")
            }
            .padding(.vertical, DesktopDesignTokens.Space.small)
            VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.medium) {
                if store.state.commandLineSetup == true {
                    Text("This Mac has files from a command-line setup. Sign in to use your existing encrypted library. That setup stays in place.")
                        .font(DesktopDesignTokens.Typography.body)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier("command-line-setup")
                    Button("Sign in to find my library") { joining = true }
                        .buttonStyle(DesktopButtonStyle(primary: true)).controlSize(.large)
                        .keyboardShortcut(.defaultAction)
                        .accessibilityIdentifier("find-library")
                    Button("Create a separate library") { choosingHome = true }
                        .buttonStyle(.link).foregroundStyle(DesktopTheme.accent)
                        .accessibilityIdentifier("create-library")
                } else {
                    Button { choosingHome = true } label: { Text("Create my first library").frame(minWidth: 160) }
                        .buttonStyle(DesktopButtonStyle(primary: true)).controlSize(.large)
                        .keyboardShortcut(.defaultAction)
                        .accessibilityIdentifier("create-library")
                    HStack(spacing: DesktopDesignTokens.Space.small) {
                        Text("Already have a library?")
                        Button("Sign in to Omnesis") { joining = true }
                            .buttonStyle(.link).foregroundStyle(DesktopTheme.accent).fontWeight(.medium)
                            .accessibilityIdentifier("find-library")
                    }
                    .font(DesktopDesignTokens.Typography.body)
                }
                Button("Restore from a Backup…") { store.presentRestore = true }
                    .buttonStyle(.link).foregroundStyle(DesktopTheme.accent)
                    .accessibilityIdentifier("welcome-restore")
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

/// The choice is reversible until the person explicitly creates a library on this Mac.
struct DesktopHomeChoiceStep: View {
    @Environment(DesktopStore.self) private var store
    enum Home { case thisMac, elsewhere }
    @Binding var choice: Home
    var back: () -> Void
    var signIn: () -> Void
    @State private var parent: URL?
    @State private var pinned = false
    @State private var unavailable = false
    @State private var invalidFolder = false

    private var separate: Bool {
        store.state.separateLibrary == true || store.state.commandLineSetup == true
    }

    var body: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.section) {
            if store.state.phase == .chooseHome, let message = store.state.message {
                DesktopStatusCard(kind: .attention, title: "Omnesis didn’t find a library on your account", message: message)
                    .accessibilityIdentifier("home-not-found")
            }
            if separate {
                DesktopStatusCard(
                    kind: .attention, title: "Create a separate library?",
                    message: "This starts an empty library. It won’t move your existing data, sources or conversations."
                )
                .accessibilityIdentifier("home-separate-warning")
            }
            HStack(alignment: .top, spacing: DesktopDesignTokens.Space.regular) {
                DesktopChoiceCard(
                    symbol: "desktopcomputer",
                    title: "This Mac",
                    detail: "Choose a Mac that stays awake and online. When it sleeps, your other devices can’t reach the library.",
                    selected: choice == .thisMac
                ) { choice = .thisMac }
                    .accessibilityIdentifier("home-this-mac")
                DesktopChoiceCard(
                    symbol: "network",
                    title: "Another computer",
                    detail: "Set up Omnesis there first, then come back and sign in here.",
                    selected: choice == .elsewhere
                ) { choice = .elsewhere }
                    .accessibilityIdentifier("home-elsewhere")
            }
            .fixedSize(horizontal: false, vertical: true)
            if choice == .thisMac { libraryLocation }
            if choice == .elsewhere {
                Text("On the computer you leave on, set up your library and link it to your Omnesis account. Then sign in here.")
                    .font(DesktopDesignTokens.Typography.body)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("home-elsewhere-guide")
            } else if store.state.phase == .welcome {
                Button("Already have a library? Sign in to find it", action: signIn)
                    .buttonStyle(.link).foregroundStyle(DesktopTheme.accent)
                    .accessibilityIdentifier("home-find-library")
            }
            HStack(spacing: DesktopDesignTokens.Space.medium) {
                Button("Back", action: back).buttonStyle(DesktopButtonStyle()).controlSize(.large)
                    .keyboardShortcut(.cancelAction)
                    .accessibilityIdentifier("onboarding-back")
                Spacer()
                if choice == .elsewhere {
                    Button("I’ve set it up. Sign in", action: signIn)
                        .buttonStyle(DesktopButtonStyle(primary: true)).controlSize(.large)
                        .keyboardShortcut(.defaultAction)
                        .accessibilityIdentifier("home-elsewhere-sign-in")
                } else {
                    Button {
                        store.prepareHome(in: pinned ? nil : parent)
                    } label: {
                        HStack(spacing: DesktopDesignTokens.Space.small) {
                            if store.busy { DesktopActivityIndicator().controlSize(.small).accessibilityLabel("Working") }
                            Text(separate ? "Create a separate library on this Mac" : "Create library on this Mac")
                        }
                    }
                    .buttonStyle(DesktopButtonStyle(primary: true)).controlSize(.large)
                    .disabled(unavailable)
                    .accessibilityIdentifier("use-this-mac")
                }
            }
        }
        .onAppear(perform: loadLocation)
        .alert("Choose another folder", isPresented: $invalidFolder) {
            Button("OK") {}
        } message: {
            Text("Choose a writable folder on a local APFS disk. Your library location hasn’t changed.")
        }
    }

    @ViewBuilder private var libraryLocation: some View {
        if unavailable {
            DesktopStatusStrip(
                kind: .attention, text: "Reconnect the disk where you set up your library.",
                actionTitle: "Try Again", action: loadLocation
            )
        } else {
            HStack(spacing: DesktopDesignTokens.Space.medium) {
                VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.xSmall) {
                    Text("Library location").font(DesktopDesignTokens.Typography.body.weight(.semibold))
                    Text(parent?.path ?? "Application Support on this Mac")
                        .lineLimit(1).truncationMode(.middle)
                        .help(parent?.path ?? "Application Support on this Mac")
                        .accessibilityIdentifier("library-location")
                    Text(availableStorage).foregroundStyle(DesktopTheme.secondary)
                        .accessibilityIdentifier("library-capacity")
                }
                Spacer()
                if !pinned {
                    if parent != nil {
                        Button("Use Default") { parent = nil }
                            .buttonStyle(.link).foregroundStyle(DesktopTheme.accent)
                            .accessibilityIdentifier("library-default")
                    }
                    Button("Choose Folder…", action: chooseFolder)
                        .buttonStyle(DesktopButtonStyle())
                        .accessibilityIdentifier("library-choose-folder")
                }
            }
            .font(DesktopDesignTokens.Typography.secondary)
        }
    }

    private func loadLocation() {
        do {
            let saved = try DesktopLibraryLocation.selectedParent()
            pinned = saved != nil || !DesktopLibraryLocation.canSelect()
            if pinned { parent = saved }
            unavailable = false
        } catch {
            unavailable = true
        }
    }

    private func chooseFolder() {
        let panel = NSOpenPanel()
        panel.message = "Choose a folder on a local APFS disk. Keep the disk connected while Omnesis is running."
        panel.canChooseDirectories = true
        panel.canChooseFiles = false
        panel.canCreateDirectories = true
        panel.directoryURL = parent
        guard panel.runModal() == .OK, let folder = panel.url else { return }
        do {
            try DesktopLibraryLocation.validateParent(folder)
            parent = folder
        } catch {
            invalidFolder = true
        }
    }

    private var availableStorage: String {
        let folder = parent ?? FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent("Library/Application Support", isDirectory: true)
        guard let values = try? folder.resourceValues(forKeys: [.volumeAvailableCapacityKey]),
              let bytes = values.volumeAvailableCapacity else { return "Free space unavailable" }
        return ByteCountFormatter.string(fromByteCount: Int64(bytes), countStyle: .file) + " free"
    }
}

/// Joining a library kept on another computer: whether this Mac also collects, then account sign-in,
/// which finds the library.
struct DesktopJoinStep: View {
    @Environment(DesktopStore.self) private var store
    @Binding var collect: Bool
    var back: () -> Void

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
                    detail: "Ask and search here. The app won’t collect from this Mac or change what other installations collect.",
                    selected: !collect
                ) { collect = false }
                    .accessibilityIdentifier("join-use-only")
            }
            .fixedSize(horizontal: false, vertical: true)
            Text(collect
                ? "Sign in once in your browser, then approve this Mac on a device that already uses your library. A library with an older version of Omnesis asks a second time."
                : "You can turn on collection later in Settings.")
                .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
            HStack(spacing: DesktopDesignTokens.Space.medium) {
                Button("Back", action: back).buttonStyle(DesktopButtonStyle()).controlSize(.large)
                    .keyboardShortcut(.cancelAction)
                    .accessibilityIdentifier("onboarding-back")
                Spacer()
                Button { join() } label: {
                    HStack(spacing: DesktopDesignTokens.Space.small) {
                        if store.busy { DesktopActivityIndicator().controlSize(.small).accessibilityLabel("Working") }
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
