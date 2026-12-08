// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import ServiceManagement
import SwiftUI

/// Safari's own app icon, so the row and the guide show the browser people recognise.
@MainActor
enum DesktopSafariArt {
    static let art: DesktopIdentityArt = {
        let fallback = DesktopIdentityArt(color: "#FFFFFF", background: "#1E88E5", symbol: "safari")
        guard let safari = NSWorkspace.shared.urlForApplication(withBundleIdentifier: "com.apple.Safari") else { return fallback }
        let icon = NSWorkspace.shared.icon(forFile: safari.path)
        icon.size = NSSize(width: 64, height: 64)
        guard let tiff = icon.tiffRepresentation, let bitmap = NSBitmapImageRep(data: tiff),
              let png = bitmap.representation(using: .png, properties: [:]) else { return fallback }
        return DesktopIdentityArt(image: "data:image/png;base64,\(png.base64EncodedString())", symbol: "safari")
    }()
}

/// The optional guide that turns Safari capture on, one step at a time. Each step ticks itself off
/// when the app sees it done, and the next appears only then. "Not now" leaves everything as it was
/// and is never shown as a problem.
struct DesktopSafariCaptureGuide: View {
    let capture: DesktopSafariCapture
    var observe = true
    var dismiss: (() -> Void)?

    var body: some View {
        DesktopPage(
            title: "Capture pages you read in Safari",
            subtitle: "Pages you stay on become searchable in Omnesis. Pause it or skip a site any time from the Omnesis button in Safari.",
            icon: AnyView(DesktopIdentityIcon(art: DesktopSafariArt.art, size: 40)),
            width: DesktopDesignTokens.Layout.readingWidth
        ) {
            let progress = capture.progress
            if !progress.available {
                DesktopStatusCard(
                    kind: .off,
                    title: "Safari capture isn’t available here",
                    message: "This copy of Omnesis can’t add an extension to Safari."
                )
            } else if progress.isOn {
                DesktopStatusCard(
                    kind: .ready,
                    title: "Safari capture is on",
                    message: "Pages you read in Safari are saved to your library, even while this window is closed."
                ).accessibilityIdentifier("safari-capture-on")
                if progress.credential == .needsPasskey { passkey }
                if progress.credential == .needsApproval { approval }
            } else {
                steps(progress)
                if progress.credential == .needsPasskey, progress.extensionState == .on { passkey }
                if progress.credential == .needsApproval, progress.extensionState == .on { approval }
                if !progress.skipped {
                    HStack {
                        Spacer()
                        Button("Not now") {
                            capture.skip()
                            dismiss?()
                        }
                        .buttonStyle(DesktopButtonStyle())
                        .accessibilityIdentifier("safari-capture-skip")
                    }
                }
            }
        }
        .task { if observe { await capture.observe() } }
        .accessibilityIdentifier("safari-capture-guide")
    }

    private func steps(_ progress: DesktopSafariCaptureProgress) -> some View {
        DesktopRowGroup {
            DesktopChecklistRow(
                kind: progress.isDone(.openSettings) ? .ready : .off,
                title: "Open Safari’s extension settings",
                detail: progress.isDone(.openSettings) ? nil : "Omnesis opens them for you."
            ) {
                if progress.current == .openSettings {
                    Button("Open Safari Settings") { capture.openSafariSettings() }
                        .buttonStyle(DesktopButtonStyle(primary: true))
                        .accessibilityIdentifier("safari-capture-open-settings")
                }
            }
            if progress.isDone(.openSettings) {
                DesktopRowSeparator()
                DesktopChecklistRow(
                    kind: progress.isDone(.enable) ? .ready : .working,
                    title: "Tick Omnesis",
                    detail: progress.isDone(.enable) ? nil : "In Safari’s list of extensions, tick the box next to Omnesis."
                ) {
                    if progress.current == .enable {
                        Button("Open Safari Settings") { capture.openSafariSettings() }
                            .buttonStyle(DesktopButtonStyle())
                    }
                }
            }
            if progress.isDone(.enable) {
                DesktopRowSeparator()
                DesktopChecklistRow(
                    kind: .working,
                    title: "Allow Omnesis on websites",
                    detail: "Safari also asks before Omnesis reads a website. Click the Omnesis button in Safari’s toolbar and choose Always Allow on Every Website."
                )
            }
        }
        .accessibilityIdentifier("safari-capture-steps")
    }

    private var approval: some View {
        DesktopStatusCard(
            kind: .working,
            title: "Allow Omnesis in the background",
            message: "Safari saves pages through Omnesis in the background. Turn Omnesis on in Login Items, under Allow in the Background."
        ) {
            Button("Open Login Items") { SMAppService.openSystemSettingsLoginItems() }
                .buttonStyle(DesktopButtonStyle(primary: true))
                .accessibilityIdentifier("safari-capture-open-login-items")
        }
    }

    private var passkey: some View {
        DesktopStatusCard(
            kind: .working,
            title: "Confirm it’s you",
            message: "Your library asks for your passkey before Safari can save pages to it."
        ) {
            Button("Confirm") { Task { await capture.confirmWithPasskey() } }
                .buttonStyle(DesktopButtonStyle(primary: true))
        }
    }
}

/// The Safari row in Setup and in Sources → More ways to collect: Safari's icon, a quiet state, and
/// the guide behind it.
struct DesktopSafariCaptureTile: View {
    let capture: DesktopSafariCapture
    let open: () -> Void

    var body: some View {
        let detail = capture.progress.isOn ? "On" : capture.progress.detail
        DesktopIconTile(
            title: "Capture pages you read in Safari",
            detail: detail,
            art: DesktopSafariArt.art,
            selected: capture.progress.isOn,
            action: open
        )
        // The tile reads its name; its state is read with it.
        .accessibilityValue(detail)
        .accessibilityIdentifier("safari-capture-tile")
    }
}
