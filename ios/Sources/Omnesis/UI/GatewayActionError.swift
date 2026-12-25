// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// Why the gateway did not do something: its own words when it gave some.
func gatewayActionError(_ error: Error) -> String {
    if let refusal = StepUpRefusal(error) { return "\(refusal.title). \(refusal.message)" }
    if let gateway = error as? GatewayClient.Error {
        if let words = gateway.gatewaySentence ?? gateway.gatewayMessage { return words }
        if case .serverError(_, let body) = gateway { return GatewayClient.errorMessage(from: body) }
    }
    return error.localizedDescription
}

/// Map a transport error to a short human message for the inline banners.
/// Shared by the device-management mutation surfaces.
@available(iOS 17.0, *)
func deviceGatewayMessage(_ error: Error) -> String {
    // A phone the gateway asks to confirm it's the owner: say what to do, not what went wrong.
    if let refusal = StepUpRefusal(error) { return "\(refusal.title). \(refusal.message)" }
    guard let gatewayError = error as? GatewayClient.Error else { return error.localizedDescription }
    return switch gatewayError {
    case .unauthorized: "not authorized"
    case .forbidden: "this device lacks admin scope"
    case .internalSource: "not available for gateway-hosted sources"
    case .notFound: "no longer exists"
    case .serverError(_, let body): gatewayError.gatewayMessage ?? (body.isEmpty ? "server error" : body)
    case .invalidResponse, .invalidURL: "bad gateway response"
    case .decoding: "could not read the response"
    }
}
