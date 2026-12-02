// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(AuthenticationServices) && canImport(UIKit)
import AuthenticationServices
import UIKit

/// Shows the gateway's step-up page (`GatewayStepUp`) in the system's sign-in browser, which can
/// use the owner's passkeys on the gateway's own origin, and returns the address the page sent
/// the person back to. One page at a time: a newer one cancels the last.
@MainActor
final class StepUpSystemBrowser: NSObject, ASWebAuthenticationPresentationContextProviding {
    static let shared = StepUpSystemBrowser()

    private var session: ASWebAuthenticationSession?
    private var window: ASPresentationAnchor?
    private var continuation: CheckedContinuation<URL, Error>?
    private var visit: UUID?

    /// `GatewayStepUp.Confirm` backed by this browser.
    nonisolated static let confirm: GatewayStepUp.Confirm = { page, scheme in
        try await StepUpSystemBrowser.shared.open(page, callbackScheme: scheme)
    }

    func open(_ page: URL, callbackScheme: String) async throws -> URL {
        cancel()
        guard let anchor = GoogleSystemBrowser.defaultAnchor() else { throw GatewayStepUpError.cancelled }
        let opening = UUID()
        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { continuation in
                self.continuation = continuation
                visit = opening
                window = anchor
                let opened = ASWebAuthenticationSession(url: page, callbackURLScheme: callbackScheme) { url, _ in
                    Task { @MainActor [weak self] in
                        self?.finish(opening, with: url.map { .success($0) } ?? .failure(GatewayStepUpError.cancelled))
                    }
                }
                // The owner's passkeys are offered either way; a shared session keeps the
                // gateway page's own state between a cancelled attempt and the next.
                opened.prefersEphemeralWebBrowserSession = false
                opened.presentationContextProvider = self
                session = opened
                if !opened.start() { finish(opening, with: .failure(GatewayStepUpError.cancelled)) }
            }
        } onCancel: {
            Task { @MainActor [weak self] in self?.finish(opening, with: .failure(GatewayStepUpError.cancelled)) }
        }
    }

    func cancel() {
        if let visit { finish(visit, with: .failure(GatewayStepUpError.cancelled)) }
    }

    func presentationAnchor(for _: ASWebAuthenticationSession) -> ASPresentationAnchor {
        window ?? ASPresentationAnchor()
    }

    /// Ends the page `opening` opened. A newer page is left alone.
    private func finish(_ opening: UUID, with result: Result<URL, Error>) {
        guard visit == opening, let continuation else { return }
        let ended = session
        session = nil
        window = nil
        visit = nil
        self.continuation = nil
        if case .failure = result { ended?.cancel() }
        continuation.resume(with: result)
    }
}
#endif
