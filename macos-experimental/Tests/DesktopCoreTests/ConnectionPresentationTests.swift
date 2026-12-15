// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import DesktopCore
import XCTest

final class ConnectionPresentationTests: XCTestCase {
    func testNewAccountIncludesInvitationAndExplicitConsent() {
        XCTAssertEqual(DesktopAccountIntent.create.parameters(invite: "  invented-invite  ", termsAccepted: true, policy: "invite"), [
            "intent": .string("create"), "invite": .string("invented-invite"), "termsAccepted": .bool(true),
        ])
        XCTAssertEqual(DesktopAccountIntent.existing.parameters(invite: "unused", termsAccepted: false), [
            "intent": .string("existing"), "termsAccepted": .bool(false),
        ])
    }

    func testChangingSignupPolicyCannotSendAHiddenInvitationOrCreateWhileClosed() {
        let intent = DesktopAccountIntent.create
        XCTAssertEqual(intent.parameters(invite: "old-invitation", termsAccepted: true, policy: "open"), [
            "intent": .string("create"), "termsAccepted": .bool(true),
        ])
        XCTAssertEqual(intent.parameters(invite: "old-invitation", termsAccepted: true, policy: "closed"), [
            "intent": .string("existing"), "termsAccepted": .bool(true),
        ])
        XCTAssertFalse(DesktopAccountIntent.existing.needsInvitation(policy: "invite"))
        XCTAssertFalse(intent.needsInvitation(policy: nil))
    }

    func testRelayMustBeReadyAndAuthorizedBeforeShowingItsAddress() throws {
        let resource = "https://library.example.com/mcp"
        XCTAssertThrowsError(try DesktopRelayAddress.mcp(
            enabled: true,
            ready: false,
            advertised: resource,
            authorizedResources: [resource]
        ))
        XCTAssertThrowsError(try DesktopRelayAddress.mcp(
            enabled: true,
            ready: true,
            advertised: resource,
            authorizedResources: ["https://other.example.com/mcp"]
        ))
        XCTAssertEqual(
            try DesktopRelayAddress.mcp(enabled: true, ready: true, advertised: resource, authorizedResources: [resource]).absoluteString,
            resource
        )
    }

    func testRelayReadinessNamesWhatIsMissingAndWhichStatesResolveByThemselves() {
        func readiness(
            enabled: Bool = true, linked: Bool? = true, certificate: String? = "valid", tunnel: String? = "online", ready: Bool = true
        ) -> DesktopRelayReadiness {
            DesktopRelayReadiness(enabled: enabled, linked: linked, certificateState: certificate, tunnelState: tunnel, addressReady: ready)
        }
        XCTAssertEqual(readiness(), .ready)
        XCTAssertEqual(readiness(certificate: "expiring"), .ready)
        XCTAssertEqual(readiness(enabled: false), .notConnected)
        XCTAssertEqual(readiness(linked: false), .notConnected)
        XCTAssertEqual(readiness(certificate: "pending"), .settingUp)
        XCTAssertEqual(readiness(certificate: "bootstrap", ready: false), .settingUp)
        XCTAssertEqual(readiness(certificate: "failed"), .certificateFailed)
        XCTAssertEqual(readiness(certificate: "expired"), .certificateFailed)
        XCTAssertFalse(DesktopRelayReadiness.certificateFailed.resolvesByItself)
        XCTAssertFalse(DesktopRelayReadiness.unreachable.resolvesByItself)
        XCTAssertEqual(DesktopRelayReadiness(
            enabled: true, linked: true, certificateState: "expiring", tunnelState: "online",
            addressReady: true, certificateError: "certificate-renewal-failed"
        ), .ready, "A working address with a still-valid certificate survives a renewal warning")
        XCTAssertEqual(readiness(certificate: nil), .ready, "An unreported state is not held against the address")
        XCTAssertEqual(readiness(tunnel: nil), .ready)
        XCTAssertEqual(readiness(certificate: nil, ready: false), .reconnecting)
        XCTAssertEqual(readiness(tunnel: "connecting"), .reconnecting)
        XCTAssertEqual(readiness(ready: false), .reconnecting)
        XCTAssertTrue(DesktopRelayReadiness.settingUp.resolvesByItself)
        XCTAssertTrue(DesktopRelayReadiness.reconnecting.resolvesByItself)
        XCTAssertFalse(DesktopRelayReadiness.notConnected.resolvesByItself)
        for state in [DesktopRelayReadiness.notConnected, .settingUp, .reconnecting] {
            XCTAssertFalse(state.message.localizedCaseInsensitiveContains("try again"), "A state that resolves never asks for a retry")
            XCTAssertFalse(state.message.localizedCaseInsensitiveContains("gateway"))
        }
    }

    func testSecurityHoldTellsACertificateIncidentFromAChangedIssuerRecord() {
        XCTAssertNil(DesktopSecurityHold(evidence: [], certificateIncidents: ["AB"]))
        XCTAssertEqual(DesktopSecurityHold(evidence: ["ab12"], certificateIncidents: ["AB12"]), .foreignCertificate)
        XCTAssertEqual(DesktopSecurityHold(evidence: ["cd34"], certificateIncidents: ["AB12"]), .changedIssuerRecord)
        XCTAssertEqual(DesktopSecurityHold(evidence: ["cd34"], certificateIncidents: []), .changedIssuerRecord)
        for hold in [DesktopSecurityHold.foreignCertificate, .changedIssuerRecord] {
            XCTAssertFalse(hold.summary.contains("CAA"))
            XCTAssertFalse(hold.summary.localizedCaseInsensitiveContains("account connection"))
            XCTAssertTrue(hold.steps.first?.contains("keep working") == true)
        }
    }

    func testPlaintextAndCredentialAddressesAreNeverCopiedToAnAssistant() {
        for bad in [
            "http://example.com/mcp",
            "https://token@example.com/mcp",
            "https://example.com/mcp?token=secret",
            "https://example.com/mcp#secret",
        ] {
            XCTAssertThrowsError(try DesktopRelayAddress.mcp(enabled: true, ready: true, advertised: bad, authorizedResources: [bad]))
        }
    }

    func testPhoneAddressMustMatchCanonicalRelayOrigin() throws {
        let origin = try DesktopRelayAddress.gatewayOrigin(mcp: XCTUnwrap(URL(string: "https://library.example.com/mcp")))
        XCTAssertTrue(DesktopRelayAddress.matchesPhoneAddress("https://library.example.com/", gatewayOrigin: origin))
        XCTAssertTrue(DesktopRelayAddress.matchesPhoneAddress("https://library.example.com:443", gatewayOrigin: origin))
        XCTAssertFalse(DesktopRelayAddress.matchesPhoneAddress("https://other.example.com", gatewayOrigin: origin))
        XCTAssertFalse(DesktopRelayAddress.matchesPhoneAddress("https://library.example.com:17601", gatewayOrigin: origin))
        XCTAssertFalse(DesktopRelayAddress.matchesPhoneAddress("http://localhost:17601", gatewayOrigin: origin))
        XCTAssertFalse(DesktopRelayAddress.matchesPhoneAddress("https://library.example.com/mcp", gatewayOrigin: origin))
    }

    func testNativeChildKeepsOnlyThePrivateDesktopLog() {
        let runtime = URL(fileURLWithPath: "/Applications/Omnesis.app/Contents/Resources/runtime")
        let logs = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Logs/Omnesis Desktop")
        for name in ["bridge.log", "background.log"] {
            let path = logs.appendingPathComponent(name).path
            XCTAssertEqual(DesktopRuntimeEnvironment.child(parent: ["OMNESIS_LOG_FILE": path], runtime: runtime)["OMNESIS_LOG_FILE"], path)
        }
        for path in [
            logs.appendingPathComponent("other.log").path,
            "/private/headless/gateway.log",
            logs.appendingPathComponent("nested/bridge.log").path,
        ] {
            XCTAssertNil(DesktopRuntimeEnvironment.child(parent: ["OMNESIS_LOG_FILE": path], runtime: runtime)["OMNESIS_LOG_FILE"])
        }
    }

    func testDebugNativeChildLaunchesInDevelopmentAndPreservesExplicitTestMode() throws {
        let runtime = URL(fileURLWithPath: "/Applications/Omnesis.app/Contents/Resources/runtime")
        for inheritedMode: String? in [nil, "production", "test"] {
            var parent = ["PATH": "/usr/bin:/bin", "OMNESIS_RUNTIME_MODE": "production", "OMNESIS_TELEMETRY": "on"]
            parent["NODE_ENV"] = inheritedMode
            let environment = DesktopRuntimeEnvironment.child(parent: parent, runtime: runtime)
            let child = Process()
            child.executableURL = URL(fileURLWithPath: "/usr/bin/printenv")
            child.arguments = ["NODE_ENV"]
            child.environment = environment
            let output = Pipe()
            child.standardOutput = output
            child.standardError = FileHandle.nullDevice
            try child.run()
            let actual = String(decoding: output.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
                .trimmingCharacters(in: .newlines)
            child.waitUntilExit()
            #if DEBUG
            let expected = inheritedMode == "test" ? "test" : "development"
            XCTAssertEqual(child.terminationStatus, 0)
            #else
            let expected = inheritedMode ?? ""
            XCTAssertEqual(child.terminationStatus, inheritedMode == nil ? 1 : 0)
            #endif
            XCTAssertEqual(actual, expected, "The actual native child must receive its build's runtime mode")
            XCTAssertNil(environment["OMNESIS_RUNTIME_MODE"], "An inherited production capability never crosses the native boundary")
            XCTAssertNil(environment["OMNESIS_TELEMETRY"], "The desktop never adopts headless telemetry settings")
        }
    }

    func testNativeChildCannotReadHeadlessLoaderOrCredentialEnvironment() {
        let env = DesktopRuntimeEnvironment.child(parent: [
            "HOME": "/Users/fixture", "PATH": "/usr/bin:/bin", "LANG": "en_US.UTF-8",
            "OMNESIS_CONFIG_DIR": "/private/headless", "OMNESIS_DESKTOP_RUNTIME_DIR": "/private/development",
            "NODE_OPTIONS": "--import /private/headless/instrument.js", "NODE_EXTRA_CA_CERTS": "/private/headless/ca.pem",
            "NODE_USE_ENV_PROXY": "1", "NODE_USE_SYSTEM_CA": "0", "OPENAI_API_KEY": "invented-key",
            "DYLD_INSERT_LIBRARIES": "/private/headless/preload.dylib",
            "OPENSSL_CONF": "/private/headless/openssl.cnf", "OPENSSL_MODULES": "/private/headless/modules",
            "NODE_COMPILE_CACHE": "/private/headless/compiler-cache",
            "CODEX_HOME": "/private/headless/codex", "CLAUDE_CONFIG_DIR": "/private/headless/claude",
            "CLAUDE_CODE_OAUTH_TOKEN": "fixture-headless-oauth", "ANTHROPIC_AUTH_TOKEN": "fixture-headless-auth",
            "TERM": "xterm-256color",
        ], runtime: URL(fileURLWithPath: "/Applications/Omnesis.app/Contents/Resources/runtime"))
        XCTAssertNil(env["NODE_USE_ENV_PROXY"])
        XCTAssertNil(env["NODE_USE_SYSTEM_CA"])
        XCTAssertNil(env["CODEX_HOME"])
        XCTAssertNil(env["CLAUDE_CONFIG_DIR"])
        XCTAssertNil(env["CLAUDE_CODE_OAUTH_TOKEN"])
        XCTAssertNil(env["ANTHROPIC_AUTH_TOKEN"])
        XCTAssertNil(env["OPENSSL_CONF"])
        XCTAssertNil(env["OPENSSL_MODULES"])
        XCTAssertNil(env["NODE_COMPILE_CACHE"])
        XCTAssertNil(env["NODE_OPTIONS"])
        XCTAssertNil(env["NODE_EXTRA_CA_CERTS"])
        XCTAssertNil(env["OMNESIS_CONFIG_DIR"])
        XCTAssertNil(env["OMNESIS_DESKTOP_RUNTIME_DIR"])
        XCTAssertNil(env["OPENAI_API_KEY"])
        XCTAssertNil(env["DYLD_INSERT_LIBRARIES"])
        XCTAssertEqual(env["HOME"], "/Users/fixture")
        XCTAssertEqual(env["TERM"], "xterm-256color")
        XCTAssertTrue(env["PATH"]?.hasPrefix("/Applications/Omnesis.app/Contents/Resources/runtime/bin:") == true)
    }
}
