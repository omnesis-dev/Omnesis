// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AuthenticationServices

/// Shows a provider's sign-in in the system's own browser sheet. The app stays
/// in front, so it keeps listening, and the person's existing sign-ins in
/// Safari are used.
@MainActor
final class SystemSignInBrowser: NSObject, SignInBrowser, ASWebAuthenticationPresentationContextProviding {
    private var session: ASWebAuthenticationSession?
    private var window: ASPresentationAnchor?
    private var ending: CheckedContinuation<URL?, Never>?

    func open(_ url: URL) async -> URL? {
        close()
        guard let window = GoogleSystemBrowser.defaultAnchor() else { return nil }
        self.window = window
        return await withCheckedContinuation { ending in
            self.ending = ending
            var opened: ASWebAuthenticationSession?
            let session = ASWebAuthenticationSession(url: url, callbackURLScheme: SignInRoute.appScheme) { [weak self] end, _ in
                Task { @MainActor in
                    // A page opened since has a session of its own.
                    guard let self, self.session === opened else { return }
                    self.finish(end)
                }
            }
            opened = session
            self.session = session
            session.presentationContextProvider = self
            if !session.start() { finish(nil) }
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

    func presentationAnchor(for _: ASWebAuthenticationSession) -> ASPresentationAnchor {
        window ?? ASPresentationAnchor()
    }
}
