// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import AuthenticationServices
import Foundation

/// The Omnesis account pages (the person check, creating an account or signing in) in the system's
/// sign-in sheet over the Omnesis window, instead of a browser tab.
///
/// The sheet is Safari's own engine, so everything those pages use works unchanged: passkeys for
/// the Omnesis account (the relay's origin), the person check, and Google sign-in (Google allows
/// the system sign-in sheet; it refuses embedded web views). The page finishes the way it does in a
/// browser, by handing its one-time result to the Omnesis runtime on this Mac; the app then closes
/// the sheet when the runtime moves past that step. Nothing the pages carry passes through the app.
@MainActor
final class DesktopAccountSheet: NSObject, ASWebAuthenticationPresentationContextProviding {
    static let shared = DesktopAccountSheet()
    /// A scheme no account page returns to: the sheet ends when the app closes it or the person does.
    static let callbackScheme = "omnesis-account"

    private var session: ASWebAuthenticationSession?
    private(set) var shown: URL?

    /// Shows `url` in the sheet, replacing any page shown before. False when the system refused it.
    @discardableResult
    func open(_ url: URL) -> Bool {
        close()
        let opened = ASWebAuthenticationSession(url: url, callbackURLScheme: Self.callbackScheme) { [weak self] _, _ in
            Task { @MainActor [weak self] in
                guard let self, self.shown == url else { return }
                self.session = nil
                self.shown = nil
            }
        }
        // Shares the person's Safari sign-ins, so an existing account or Google session carries over.
        opened.prefersEphemeralWebBrowserSession = false
        opened.presentationContextProvider = self
        session = opened
        shown = url
        guard opened.start() else {
            session = nil
            shown = nil
            return false
        }
        return true
    }

    func close() {
        let ended = session
        session = nil
        shown = nil
        ended?.cancel()
    }

    func presentationAnchor(for _: ASWebAuthenticationSession) -> ASPresentationAnchor {
        NSApp.keyWindow ?? NSApp.mainWindow ?? NSApp.windows.first ?? ASPresentationAnchor()
    }
}
