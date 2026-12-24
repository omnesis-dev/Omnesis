// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
import Observation

/// The approval hook's settings, the form that changes them, and the credential shown once after a change.
@MainActor
@Observable
final class ApprovalHookModel {
    enum Authentication: Hashable { case signed, bearerOnly }

    private(set) var settings: ApprovalHookSettings?
    private(set) var loading = true
    private(set) var loadError: Error?
    /// Whether the gateway is older than approval hooks.
    private(set) var unsupported = false
    private(set) var busy = false
    private(set) var editing = false
    var notice: PrivacyPolicyModel.Notice?

    /// The credential the last change returned. It is held here only: the gateway never sends it again, and
    /// nothing stores it.
    private(set) var credential: String?

    /// The form. Changing where details go, or how decisions are checked, takes back the owner's consent.
    var url = "" {
        didSet { if url != oldValue { trusted = false } }
    }

    var authentication = Authentication.signed {
        didSet { if authentication != oldValue { trusted = false } }
    }

    var publicKey = "" {
        didSet { if publicKey != oldValue { trusted = false } }
    }

    var trusted = false

    func load(_ client: PrivacyClient?) async {
        guard let client else {
            loading = false
            loadError = URLError(.cannotConnectToHost)
            return
        }
        loading = true
        defer { loading = false }
        do {
            let fresh = try await client.approvalHook()
            // A refresh never replaces a form being filled in, or a credential still to be saved.
            if settings == nil || (!isFilledIn && credential == nil && !busy) { install(fresh) }
            loadError = nil
            unsupported = false
        } catch GatewayClient.Error.notFound {
            unsupported = true
        } catch {
            loadError = privacyRefreshFailure(previous: loadError, caught: error)
        }
    }

    var canSubmit: Bool {
        !busy && trusted && Self.isHTTPS(url)
            && (authentication == .bearerOnly || !trimmed(publicKey).isEmpty)
    }

    func beginEditing() {
        editing = true
        notice = nil
    }

    func cancelEditing() {
        if let settings { install(settings) }
        notice = nil
    }

    func save(_ client: PrivacyClient?, confirm: @escaping GatewayStepUp.Confirm) async {
        guard canSubmit, let client else { return }
        let url = trimmed(url)
        let key = authentication == .signed ? trimmed(publicKey) : nil
        await attempt {
            let grant = try await client.saveApprovalHook(url: url, publicKey: key, stepUp: confirm)
            self.install(grant.settings)
            self.credential = grant.bearerToken
            self.notice = .init(text: String(localized: "Approval hook on."), failed: false)
        }
    }

    func rotate(_ client: PrivacyClient?, confirm: @escaping GatewayStepUp.Confirm) async {
        guard !busy, let client else { return }
        await attempt {
            let grant = try await client.rotateApprovalHook(stepUp: confirm)
            self.install(grant.settings)
            self.credential = grant.bearerToken
            self.notice = .init(text: String(localized: "Credential replaced. The old one no longer works."), failed: false)
        }
    }

    func disable(_ client: PrivacyClient?) async {
        guard !busy, let client else { return }
        await attempt {
            try await client.disableApprovalHook()
            self.install(.off)
            self.credential = nil
            self.notice = .init(
                text: String(localized: "Approval hook off. Its credential can no longer submit decisions."),
                failed: false
            )
        }
    }

    func forgetCredential() {
        credential = nil
        notice = nil
    }

    private var isFilledIn: Bool {
        editing && (!trimmed(url).isEmpty || !trimmed(publicKey).isEmpty)
    }

    private func install(_ next: ApprovalHookSettings) {
        settings = next
        url = next.url ?? ""
        publicKey = next.publicKey ?? ""
        authentication = next.enabled && next.publicKey == nil ? .bearerOnly : .signed
        trusted = false
        editing = !next.enabled
    }

    private func attempt(_ work: () async throws -> Void) async {
        busy = true
        notice = nil
        defer { busy = false }
        do {
            try await work()
        } catch {
            if let message = Self.failureMessage(error) { notice = .init(text: message, failed: true) }
        }
    }

    private func trimmed(_ text: String) -> String {
        text.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private static func isHTTPS(_ text: String) -> Bool {
        guard let parts = URLComponents(string: text.trimmingCharacters(in: .whitespacesAndNewlines)) else { return false }
        return parts.scheme?.lowercased() == "https" && !(parts.host ?? "").isEmpty
    }

    /// What a refused change says, or nil when the owner closed the passkey page.
    static func failureMessage(_ error: Error) -> String? {
        if let error = error as? GatewayStepUpError {
            switch error {
            case .cancelled: return nil
            case .notConfirmed: return String(localized: "Your passkey did not confirm this change. Try again.")
            case .unavailable:
                return String(localized: "This change can only be made on the computer running Omnesis right now.")
            case .unexpectedResponse:
                return String(localized: "Your gateway's confirmation page answered unexpectedly. Try again.")
            }
        }
        guard let error = error as? GatewayClient.Error else {
            return String(localized: "Your gateway could not be reached. Check the connection and try again.")
        }
        if StepUpRefusal(error) == .unavailable {
            return String(localized: "This change can only be made on the computer running Omnesis right now.")
        }
        if error.gatewayCode == "HTTPS_REQUIRED" {
            return String(localized: "This phone reaches your gateway without HTTPS. Approval hooks need an HTTPS connection.")
        }
        return error.gatewaySentence ?? error.gatewayMessage
            ?? String(localized: "The approval hook could not be updated. Try again.")
    }

    #if DEBUG
    /// The settings already on screen, for previews.
    static func preview(
        _ settings: ApprovalHookSettings?,
        editing: Bool = false,
        credential: String? = nil,
        unsupported: Bool = false,
        notice: PrivacyPolicyModel.Notice? = nil
    )
        -> ApprovalHookModel {
        let model = ApprovalHookModel()
        model.loading = false
        model.unsupported = unsupported
        if let settings { model.install(settings) }
        model.editing = model.editing || editing
        model.credential = credential
        model.notice = notice
        return model
    }
    #endif
}
