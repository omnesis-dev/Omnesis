// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// Reading the addresses a sign-in goes through.
enum SignInAddress {
    /// Why a pasted text is not a code the sign-in can use.
    enum PasteProblem: Error, Equatable {
        case empty, unreadableAddress, noCodeInAddress, notACode, undecodable

        var message: String {
            switch self {
            case .empty: AddSourceCopy.codeEmpty
            case .unreadableAddress: AddSourceCopy.codeBadUrl
            case .noCodeInAddress: AddSourceCopy.codeNoParam
            case .notACode: AddSourceCopy.codeInvalid
            case .undecodable: AddSourceCopy.codeDecode
            }
        }
    }

    /// Whether the provider sends the browser back to a loopback address, so
    /// the last page loads only on the collector's own machine.
    static func returnsToLoopback(_ address: String) -> Bool {
        guard let redirect = queryValue("redirect_uri", in: address),
              let host = URLComponents(string: redirect)?.host?.lowercased() else { return false }
        return ["localhost", "127.0.0.1", "::1", "[::1]"].contains(host)
    }

    /// The code in what the person pasted: the last page's whole address, or
    /// the code by itself.
    static func code(from input: String) throws -> String {
        let text = input.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { throw PasteProblem.empty }
        let lowercased = text.lowercased()
        if lowercased.hasPrefix("http://") || lowercased.hasPrefix("https://") {
            guard URLComponents(string: text) != nil else { throw PasteProblem.unreadableAddress }
            guard let code = queryValue("code", in: text), !code.isEmpty else { throw PasteProblem.noCodeInAddress }
            return code
        }
        guard text.rangeOfCharacter(from: .whitespacesAndNewlines) == nil else { throw PasteProblem.notACode }
        guard text.contains("%") else { return text }
        guard let decoded = text.removingPercentEncoding else { throw PasteProblem.undecodable }
        return decoded
    }

    /// Whether the phone may open `address` in a browser.
    static func isWebPage(_ address: String) -> Bool {
        guard let parts = URLComponents(string: address), let scheme = parts.scheme?.lowercased() else { return false }
        return (scheme == "https" || scheme == "http") && parts.host?.isEmpty == false
    }

    /// A form-encoded query value, where `+` stands for a space.
    private static func queryValue(_ name: String, in address: String) -> String? {
        URLComponents(string: address)?.percentEncodedQueryItems?.first { $0.name == name }?.value?
            .replacingOccurrences(of: "+", with: " ").removingPercentEncoding
    }
}
