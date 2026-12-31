// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// Sends an administrative request and, when the gateway asks for the owner's passkey first
/// (428 `STEP_UP_REQUIRED`, `packages/gateway/src/http/step-up.ts`), runs that confirmation and
/// sends the request again with its one-use step-up id.
///
/// The passkey works only on the gateway's own origin, which the app cannot claim for every
/// gateway, so the prompt runs on a gateway page in the system's sign-in browser
/// (`packages/gateway/src/http/step-up-page.ts`):
///
/// 1. With the request's own credential, open a ceremony for exactly the refused request
///    (`POST /admin/step-up/page` with the refusal's method, path and body hash).
/// 2. Show the page the gateway named; the owner confirms there, and the page returns to
///    `omnesis-step-up://done?ceremony=…`, carrying nothing secret.
/// 3. Collect the step-up id with the same credential (`POST /admin/step-up/page/result`) and send
///    the request again with `X-Omnesis-Step-Up`.
///
/// A step-up id that expired or was spent in between is refused with another 428, and the
/// confirmation starts over once. Any request can go through this: the Safari extension's token
/// today; approving a device or minting a pairing code from the phone can use the same seam.
public struct GatewayStepUp: Sendable {
    public typealias Request = @Sendable (URLRequest) async throws -> (Data, URLResponse)
    /// Shows `page` in the sign-in browser and returns the address it returned to, or throws
    /// `GatewayStepUpError.cancelled` when the person closed it.
    public typealias Confirm = @Sendable (_ page: URL, _ callbackScheme: String) async throws -> URL

    /// The scheme the gateway's page returns to (`STEP_UP_CALLBACK_SCHEME`).
    public static let callbackScheme = "omnesis-step-up"
    static let header = "X-Omnesis-Step-Up"
    /// One confirmation, and one more when the first id was refused.
    public static let maxConfirmations = 2

    private let request: Request
    private let confirm: Confirm

    public init(request: @escaping Request, confirm: @escaping Confirm) {
        self.request = request
        self.confirm = confirm
    }

    /// Sends `urlRequest`, confirming with the owner's passkey whenever the gateway asks.
    /// Returns the gateway's final answer, whatever its status.
    public func send(_ urlRequest: URLRequest) async throws -> (Data, URLResponse) {
        var answer = try await request(urlRequest)
        for _ in 0 ..< Self.maxConfirmations {
            guard let confirmed = try await confirmed(urlRequest, refusedWith: answer) else { return answer }
            answer = try await request(confirmed)
        }
        return answer
    }

    /// `urlRequest` with the owner's confirmation, for a caller that reads the answer as it arrives.
    /// Nil when `answer` does not ask for one.
    public func confirmed(_ urlRequest: URLRequest, refusedWith answer: (Data, URLResponse)) async throws -> URLRequest? {
        guard let target = Self.refusedTarget(answer) else { return nil }
        let stepUpId = try await stepUp(for: target, like: urlRequest)
        var confirmed = urlRequest
        confirmed.setValue(stepUpId, forHTTPHeaderField: Self.header)
        return confirmed
    }

    /// The request a 428 `STEP_UP_REQUIRED` names, as the ceremony must name it.
    struct Target: Codable, Equatable {
        let method: String
        let path: String
        let bodySha256: String
    }

    static func refusedTarget(_ answer: (Data, URLResponse)) -> Target? {
        guard (answer.1 as? HTTPURLResponse)?.statusCode == 428 else { return nil }
        struct Refusal: Decodable {
            let code: String?
            let detail: Target?
        }
        guard let refusal = try? JSONDecoder().decode(Refusal.self, from: answer.0),
              refusal.code == "STEP_UP_REQUIRED"
        else { return nil }
        return refusal.detail
    }

    private struct Opened: Decodable {
        let ceremony: String
        let page: URL
    }

    private struct Collected: Decodable {
        let stepUpId: String
    }

    /// One confirmation on the gateway's page for `target`, with `original`'s credential.
    private func stepUp(for target: Target, like original: URLRequest) async throws -> String {
        let (openedData, openedResponse) = try await post("/admin/step-up/page", body: target, like: original)
        try Self.check(openedResponse, data: openedData)
        guard let opened = try? JSONDecoder().decode(Opened.self, from: openedData),
              opened.page.scheme?.lowercased() == "https"
        else { throw GatewayStepUpError.unexpectedResponse }

        let returned = try await confirm(opened.page, Self.callbackScheme)
        guard Self.ceremony(returnedTo: returned) == opened.ceremony else {
            throw GatewayStepUpError.unexpectedResponse
        }

        let (data, response) = try await post(
            "/admin/step-up/page/result",
            body: ["ceremony": opened.ceremony],
            like: original
        )
        try Self.check(response, data: data)
        guard let collected = try? JSONDecoder().decode(Collected.self, from: data),
              !collected.stepUpId.isEmpty
        else { throw GatewayStepUpError.unexpectedResponse }
        return collected.stepUpId
    }

    /// The ceremony a page's return address names, when it is the gateway page's own.
    static func ceremony(returnedTo url: URL) -> String? {
        guard url.scheme?.lowercased() == callbackScheme, url.host == "done",
              let parts = URLComponents(url: url, resolvingAgainstBaseURL: false)
        else { return nil }
        return parts.queryItems?.first(where: { $0.name == "ceremony" })?.value
    }

    private func post(_ path: String, body: some Encodable, like original: URLRequest) async throws
        -> (Data, URLResponse) {
        guard let base = original.url,
              let url = URL(string: path, relativeTo: base)?.absoluteURL
        else { throw GatewayStepUpError.unexpectedResponse }
        var urlRequest = URLRequest(url: url)
        urlRequest.httpMethod = "POST"
        if let authorization = original.value(forHTTPHeaderField: "Authorization") {
            urlRequest.setValue(authorization, forHTTPHeaderField: "Authorization")
        }
        urlRequest.setValue("application/json", forHTTPHeaderField: "Accept")
        urlRequest.setValue("application/json", forHTTPHeaderField: "Content-Type")
        urlRequest.httpBody = try JSONEncoder().encode(body)
        return try await request(urlRequest)
    }

    private static func check(_ response: URLResponse, data: Data) throws {
        guard let http = response as? HTTPURLResponse else { throw GatewayStepUpError.unexpectedResponse }
        if (200 ... 299).contains(http.statusCode) { return }
        let text = String(data: data, encoding: .utf8) ?? ""
        if StepUpRefusal(GatewayClient.Error.serverError(status: http.statusCode, body: text)) == .unavailable {
            throw GatewayStepUpError.unavailable
        }
        // 409: the page returned before the passkey confirmed it; 404: the ceremony is gone.
        throw http.statusCode == 404 || http.statusCode == 409
            ? GatewayStepUpError.notConfirmed
            : GatewayStepUpError.unexpectedResponse
    }
}

/// Why a step-up did not happen.
public enum GatewayStepUpError: Error, Equatable, Sendable {
    /// The person closed the gateway's page. Nothing changed; they can try again.
    case cancelled
    /// The page returned without a confirmation the gateway holds for this phone (it expired,
    /// or the passkey was never used).
    case notConfirmed
    /// No step-up can start now (403 `STEP_UP_UNAVAILABLE`): a security lock is on, or the gateway
    /// has no secure address of its own.
    case unavailable
    /// The gateway answered something this app does not understand.
    case unexpectedResponse
}
