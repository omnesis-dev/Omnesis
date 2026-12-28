// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AuthenticationServices
@testable import Omnesis
import XCTest

/// What the sign-in browser logs when a session ends with an error (#2389).
final class SystemSignInBrowserTests: XCTestCase {
    func testASessionErrorIsNamedByItsDomainAndCode() {
        let error = NSError(
            domain: ASWebAuthenticationSessionErrorDomain,
            code: ASWebAuthenticationSessionError.presentationContextInvalid.rawValue
        )
        XCTAssertEqual(
            SystemSignInBrowser.describe(error),
            "\(ASWebAuthenticationSessionErrorDomain) code \(ASWebAuthenticationSessionError.presentationContextInvalid.rawValue)"
        )
    }

    func testTheDescriptionLeavesOutTheAddressAndTheMessage() {
        let address = "https://provider.example.com/authorize?state=secret-state"
        let error = NSError(domain: NSURLErrorDomain, code: NSURLErrorCancelled, userInfo: [
            NSURLErrorFailingURLStringErrorKey: address,
            NSLocalizedDescriptionKey: "Could not open \(address)",
        ])
        let described = SystemSignInBrowser.describe(error)
        XCTAssertEqual(described, "\(NSURLErrorDomain) code \(NSURLErrorCancelled)")
        XCTAssertFalse(described.contains("secret-state"))
    }
}
