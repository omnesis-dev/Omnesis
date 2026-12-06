// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// The root's content as `RootScreen` chooses it. Closing first-run setup
/// mounts home, whose appearance asks for anything that waited meanwhile.
@available(iOS 17.0, *)
struct RootContent: View {
    @Environment(AppStore.self) private var store
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let screen = RootScreen.choose(isPaired: store.pairing != nil, setupPresentation: store.phoneSetup.presentation)
        Group {
            switch screen {
            case .onboarding:
                OnboardingView()
            case .setup:
                PhoneSetupView(coordinator: store.phoneSetup)
                    .omnesisColorScheme()
                    .transition(.opacity)
            case .home:
                HomeView()
            }
        }
        .overlay(alignment: .top) {
            if let confirmation = ReconnectConfirmation.visible(
                store.reconnectConfirmation,
                on: screen,
                setupGateActive: store.phoneSetup.isGateActive
            ) {
                ReconnectedBanner(confirmation: confirmation) { store.reconnectConfirmation = nil }
                    .transition(.move(edge: .top).combined(with: .opacity))
            }
        }
        .animation(reduceMotion ? nil : .easeInOut(duration: 0.35), value: screen)
        .animation(reduceMotion ? nil : .easeInOut(duration: 0.25), value: store.reconnectConfirmation)
        .onChange(of: screen) { _, new in
            // Setup's own page confirmed the connection; home must not repeat it.
            if new == .setup { store.reconnectConfirmation = nil }
        }
    }
}

/// "Connected to <gateway>" after a re-pair, over home. Dismissed by a tap or
/// after a few seconds; it never blocks anything underneath.
@available(iOS 17.0, *)
struct ReconnectedBanner: View {
    let confirmation: ReconnectConfirmation
    let onDismiss: () -> Void

    var body: some View {
        Button(action: onDismiss) {
            HStack(alignment: .top, spacing: 12) {
                Image(systemName: "checkmark.circle.fill")
                    .font(.title3)
                    .foregroundStyle(Theme.success)
                VStack(alignment: .leading, spacing: 2) {
                    Text(confirmation.title)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(Theme.textPrimary)
                    Text(confirmation.address)
                        .font(.footnote)
                        .foregroundStyle(Theme.textMuted)
                        .lineLimit(1)
                        .truncationMode(.middle)
                }
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 12)
            .background(Theme.bgSecondary, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).stroke(Theme.success.opacity(0.35)))
        }
        .buttonStyle(.plain)
        .padding(.horizontal, 16)
        .padding(.top, 8)
        .accessibilityElement(children: .combine)
        .accessibilityHint("Dismiss")
        .task(id: confirmation.id) {
            try? await Task.sleep(for: .seconds(8))
            if !Task.isCancelled { onDismiss() }
        }
    }
}

#if DEBUG
@available(iOS 17.0, *)
#Preview("Reconnected banner") {
    ReconnectedBanner(
        confirmation: ReconnectConfirmation(gatewayName: "Home gateway", address: "https://gateway.example.com"),
        onDismiss: {}
    )
    .frame(maxHeight: .infinity, alignment: .top)
    .background(Theme.bgPrimary)
}
#endif
#endif
