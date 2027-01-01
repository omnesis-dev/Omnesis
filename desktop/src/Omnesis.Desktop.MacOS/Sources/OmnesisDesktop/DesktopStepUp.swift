// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import AuthenticationServices
import Foundation
import Omnesis

/// Shows the gateway's step-up page (`GatewayStepUp`) in the system's sign-in sheet, which can use
/// the owner's passkeys on the gateway's own origin, and returns the address the page sent the
/// person back to. One page at a time: a newer one cancels the last.
@MainActor
final class DesktopStepUpBrowser: NSObject, ASWebAuthenticationPresentationContextProviding {
    static let shared = DesktopStepUpBrowser()

    private var session: ASWebAuthenticationSession?
    private var continuation: CheckedContinuation<URL, Error>?
    private var visit: UUID?

    /// `GatewayStepUp.Confirm` backed by this sheet.
    nonisolated static let confirm: GatewayStepUp.Confirm = { page, scheme in
        try await DesktopStepUpBrowser.shared.open(page, callbackScheme: scheme)
    }

    func open(_ page: URL, callbackScheme: String) async throws -> URL {
        if let visit { finish(visit, with: .failure(GatewayStepUpError.cancelled)) }
        let opening = UUID()
        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { continuation in
                self.continuation = continuation
                visit = opening
                let opened = ASWebAuthenticationSession(url: page, callbackURLScheme: callbackScheme) { url, _ in
                    Task { @MainActor [weak self] in
                        self?.finish(opening, with: url.map { .success($0) } ?? .failure(GatewayStepUpError.cancelled))
                    }
                }
                opened.prefersEphemeralWebBrowserSession = false
                opened.presentationContextProvider = self
                session = opened
                if !opened.start() { finish(opening, with: .failure(GatewayStepUpError.cancelled)) }
            }
        } onCancel: {
            Task { @MainActor [weak self] in self?.finish(opening, with: .failure(GatewayStepUpError.cancelled)) }
        }
    }

    func presentationAnchor(for _: ASWebAuthenticationSession) -> ASPresentationAnchor {
        NSApp.keyWindow ?? NSApp.mainWindow ?? NSApp.windows.first ?? ASPresentationAnchor()
    }

    /// Ends the page `opening` opened. A newer page is left alone.
    private func finish(_ opening: UUID, with result: Result<URL, Error>) {
        guard visit == opening, let continuation else { return }
        let ended = session
        session = nil
        visit = nil
        self.continuation = nil
        if case .failure = result { ended?.cancel() }
        continuation.resume(with: result)
    }
}

/// A session that confirms with the owner's passkey whenever the gateway asks for it, then sends
/// the refused request again.
struct DesktopStepUpSession: URLSessionLike {
    let base: any URLSessionLike
    let confirm: GatewayStepUp.Confirm

    func data(for request: URLRequest) async throws -> (Data, URLResponse) {
        try await GatewayStepUp(request: { [base] in try await base.data(for: $0) }, confirm: confirm).send(request)
    }
}

extension DesktopAPI {
    /// The admin client for actions the gateway may guard with the owner's passkey (minting a
    /// pairing code): the confirmation opens by itself in the system's sign-in sheet.
    var stepUpAdmin: AdminClient {
        AdminClient(
            baseURL: connection.url,
            token: connection.token,
            session: DesktopStepUpSession(base: transport, confirm: DesktopStepUpBrowser.confirm)
        )
    }
}

/// What a page says when a change needed the owner's passkey and did not get it.
enum DesktopStepUpMessage {
    /// Why a readable copy was not saved, when that needed the owner's passkey.
    static func readableCopy(_ error: Error) -> String? {
        switch error as? GatewayStepUpError {
        case .cancelled?, .notConfirmed?: "Your passkey is needed to save a readable copy. Try again to confirm it’s you."
        case .unavailable?: "Your library’s security lock is on. Save this copy on the computer that keeps your library."
        case .unexpectedResponse?, nil: nil
        }
    }

    static func pairing(_ error: Error, device: String, renewal: Bool = false) -> String? {
        if renewal, StepUpRefusal(error) == .required {
            return "This code expired. Try again to confirm it’s you and get a new one."
        }
        switch error as? GatewayStepUpError {
        case .cancelled?, .notConfirmed?:
            return "Your passkey is needed to connect a new \(device). Try again to confirm it’s you."
        case .unavailable?:
            return "Your library’s security lock is on. Connect this \(device) from the computer that keeps your library."
        case .unexpectedResponse?:
            return nil
        case nil:
            break
        }
        switch StepUpRefusal(error) {
        case .required?: return "Your passkey is needed to connect a new \(device). Try again to confirm it’s you."
        case .unavailable?: return "Your library’s security lock is on. Connect this \(device) from the computer that keeps your library."
        default: return nil
        }
    }
}
