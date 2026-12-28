// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AuthenticationServices

/// Shows a provider's sign-in in the system's own browser sheet. The app stays
/// in front, so it keeps listening, and the person's existing sign-ins in
/// Safari are used.
@MainActor
final class SystemSignInBrowser: NSObject, SignInBrowser, ASWebAuthenticationPresentationContextProviding {
    private static let log = AppLog.make(category: "signin.browser")
    private var session: ASWebAuthenticationSession?
    private var window: ASPresentationAnchor?
    private var ending: CheckedContinuation<URL?, Never>?

    func open(_ url: URL) async -> URL? {
        close()
        guard let window = GoogleSystemBrowser.defaultAnchor() else {
            Self.log.error("Sign-in page not opened: no presentation anchor")
            return nil
        }
        self.window = window
        return await withCheckedContinuation { ending in
            self.ending = ending
            var opened: ASWebAuthenticationSession?
            let session = ASWebAuthenticationSession(url: url, callbackURLScheme: SignInRoute.appScheme) { [weak self] end, error in
                let ended = error.map(Self.describe)
                Task { @MainActor in
                    if let ended { Self.log.notice("Sign-in page session ended: \(ended, privacy: .public)") }
                    // A page opened since has a session of its own.
                    guard let self, self.session === opened else { return }
                    self.finish(end)
                }
            }
            opened = session
            self.session = session
            session.presentationContextProvider = self
            if !session.start() {
                Self.log.error("Sign-in page not opened: start() returned false")
                finish(nil)
            }
        }
    }

    func close() {
        let session = session
        finish(nil)
        session?.cancel()
    }

    private func finish(_ end: URL?) {
        let ending = ending
        self.ending = nil
        session = nil
        window = nil
        ending?.resume(returning: end)
    }

    /// An error's domain and code, which name why a session ended without
    /// carrying the page's address or anything from it (#2389).
    nonisolated static func describe(_ error: Error) -> String {
        let error = error as NSError
        return "\(error.domain) code \(error.code)"
    }

    func presentationAnchor(for _: ASWebAuthenticationSession) -> ASPresentationAnchor {
        window ?? ASPresentationAnchor()
    }
}
