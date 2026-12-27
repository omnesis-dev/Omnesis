// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
@testable import OmnesisDemo
import XCTest

final class ShareExtensionDemoTests: XCTestCase {
    func testEmbeddedExtensionUsesOnlyDemoGroups() throws {
        let app = Bundle.main
        let appID = try XCTUnwrap(app.bundleIdentifier)
        XCTAssertTrue(appID.hasSuffix(".demo"))
        let plugins = try XCTUnwrap(app.builtInPlugInsURL)
        let bundle = try XCTUnwrap(Bundle(url: plugins.appendingPathComponent("OmnesisDemoShareExtension.appex")))
        XCTAssertNil(Bundle(url: plugins.appendingPathComponent("OmnesisShareExtension.appex")))
        XCTAssertEqual(bundle.bundleIdentifier, "\(appID).share-extension")
        XCTAssertEqual(bundle.infoDictionary?["CFBundleDisplayName"] as? String, "Omnesis Demo")
        let config = try XCTUnwrap(bundle.infoDictionary?["NSExtension"] as? [String: Any])
        XCTAssertEqual(config["NSExtensionPointIdentifier"] as? String, "com.apple.share-services")
        let keychain = try XCTUnwrap(ShareAccess.current?.keychain as? Keychain)
        let group = try XCTUnwrap(keychain.accessGroup)
        XCTAssertTrue(group.hasSuffix("\(appID).share"))
        for product in [app, bundle] {
            XCTAssertEqual(product.infoDictionary?["OmnesisShareAccessGroup"] as? String, group)
            XCTAssertEqual(product.infoDictionary?["OmnesisShareContainer"] as? String, "group.\(appID).share")
        }
    }

    func testOrdinaryHTTPSPairingProvidesShareCredential() throws {
        let url = try XCTUnwrap(URL(string: "https://gateway.example.org"))
        let pairing = Pairing(
            url: url,
            token: "example",
            accountId: "local",
            deviceId: "phone",
            gatewayName: "Example",
            scopes: ["admin"],
            tlsMode: .system
        )
        let credential = try XCTUnwrap(pairing.shareCredential)
        XCTAssertEqual(credential.url, url)
        XCTAssertEqual(credential.deviceId, pairing.deviceId)
        XCTAssertNotNil(credential.shareOwner)
    }
}
