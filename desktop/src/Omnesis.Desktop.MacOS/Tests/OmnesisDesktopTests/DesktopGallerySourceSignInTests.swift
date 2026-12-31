// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Foundation
@testable import OmnesisDesktop
import XCTest

private typealias Gallery = DesktopGallerySources

/// Pictures of the whole window at each step of signing in to a source's provider.
@MainActor
final class DesktopGallerySourceSignInTests: XCTestCase {
    private static let signIn: Gallery.Object = [
        "kind": "redirect", "title": "Sign in to Example", "instructions": "Sign in and approve the access Omnesis asks for.",
        "url": "https://signin.example.com/authorize",
    ]
    /// A sign-in that ends at an address only the collecting computer answers.
    private static let endsThere = signIn.merging(["via": "loopback"]) { $1 }

    // MARK: Steps

    func testSigningInWithTheBrowser() async throws {
        try await photograph("sign-in-start", asked(Self.signIn)) { page in
            try await page.shows("Sign in and approve the access Omnesis asks for.")
        }
        try await photograph("sign-in-waiting", asked(Self.signIn)) { page in
            try await page.press("source-auth-open")
            try await page.shows("Waiting for you to finish signing in with Example in your browser…")
        }
    }

    func testTheBrowserShowsAnErrorPage() async throws {
        try await photograph(
            "sign-in-stalled",
            asked(Self.endsThere, answers: true),
            fill: { $0.redirectPatience = .milliseconds(50) }
        ) { page in
            try await page.press("source-auth-open")
            try await page.shows("Did your browser show an error page?")
        }
    }

    func testFinishingOnAnotherComputer() async throws {
        try await photograph("sign-in-elsewhere", kind: Gallery.mail(on: ["studio"]), asked(Self.endsThere, answers: true)) { page in
            try await page.shows("Sign in on Studio")
        }
    }

    func testAStepOnlyAWebPageCanDo() async throws {
        try await photograph("sign-in-web-only", asked([
            "kind": "widget", "title": "Connect your account", "renderer": "teller-connect", "payload": ["applicationId": "invented"],
        ]), [
            "GET /admin/cloud-relay": .json(#"{"account":{"linked":false}}"#),
            "GET /devices/account/config": .json(#"{"gatewayFingerprint":""}"#),
        ]) { page in
            try await page.shows("Connect your Omnesis account in Settings")
            try await page.shows(id: "source-recovery-settings")
        }
    }

    func testAnswering() async throws {
        let server: Gallery.Object = [
            "kind": "fields", "title": "Your server", "fields": [
                ["name": "host", "label": "Server", "type": "string", "required": true],
                ["name": "user", "label": "User name", "type": "string", "required": true],
                ["name": "password", "label": "Password", "type": "secret", "required": true],
                ["name": "port", "label": "Port", "type": "string", "pattern": "^[0-9]+$", "patternHint": "Digits only."],
            ], "prefill": ["host": "mail.example.com"],
        ]
        try await photograph("sign-in-questions", asked(server, answers: true)) { page in
            try await page.shows("Your server")
            try await page.shows("mail.example.com")
        }
        try await photograph("sign-in-questions-wrong", asked(server, answers: true)) { page in
            try await page.press(titled: "Continue")
            try await page.shows("Enter the user name.")
            try await page.shows("Enter the password.")
        }
        let code: Gallery.Object = [
            "kind": "code", "title": "Enter the code we sent", "pattern": #"^\d{6}$"#, "patternHint": "Six digits.",
        ]
        try await photograph("sign-in-correct", asked(code, answers: true)) { page in
            try await page.type("12", into: "source-auth-answer")
            try await page.press(titled: "Continue")
            try await page.shows("Six digits.")
        }
        try await photograph("sign-in-not-sent", asked(code, answers: true), [
            "POST /admin/auth-flows/f1/answer": .status(500, #"{"error":"unavailable"}"#),
        ]) { page in
            try await page.type("123456", into: "source-auth-answer")
            try await page.press(titled: "Continue")
            try await page.shows("Omnesis couldn’t send that. Try again.")
        }
    }

    func testAStepExpires() async throws {
        let code: Gallery.Object = ["kind": "code", "title": "Enter the code we sent", "expiresAt": SourceRenderFixtures.stamp(5)]
        try await photograph("sign-in-expired", asked(code, answers: true)) { page in
            try await page.shows("This step expired")
            try await page.shows(id: "source-auth-start-again")
            try await page.shows(id: "source-cancel-sign-in")
            try await page.hides("Enter the code we sent")
        }
    }

    func testStepsDoneElsewhere() async throws {
        try await photograph("sign-in-code", asked(["kind": "qr", "title": "Scan with the app", "data": "invented-code"])) { page in
            try await page.shows("Scan this code with the app you are connecting")
        }
        try await photograph("sign-in-confirming", asked([
            "kind": "wait", "title": "Code scanned. Finishing the connection…",
        ])) { page in
            try await page.shows("Waiting for confirmation…")
        }
        try await photograph("sign-in-own-step", asked([
            "kind": "wait", "title": "Open Example in a tab", "instructions": "Open the inbox; the sign-in continues on its own.",
            "url": "https://inbox.example.com/",
        ])) { page in
            try await page.shows("Continue in Browser")
        }
    }

    func testChoosingAmongAccounts() async throws {
        try await Gallery.photograph("sign-in-accounts") {
            try await Gallery.library(kinds: [Gallery.mail(["hasDiscover": true])], [
                "POST /admin/sources/discover": .json(#"{"accounts":["maya@example.com","team@example.org"]}"#),
            ])
        } prepare: { page, library in
            try await self.begin(page, library)
            try await page.shows("Choose the accounts to connect")
        }
    }

    // MARK: Endings

    func testSignedInWithARemark() async throws {
        try await photograph("connected-remark", Gallery.reply([
            "state": "completed", "resolvedAccountIds": ["maya@example.com"],
            "resolvedNotices": [["title": "Shared folders are not included."]],
        ])) { page in
            try await page.shows("Mail added")
            try await page.shows("Shared folders are not included.")
        }
    }

    func testASignInFails() async throws {
        try await photograph("sign-in-retry", failed(remedy: "The page expired. Sign in again.")) { page in
            try await page.shows("The page expired. Sign in again.")
            try await page.shows(id: "source-recovery-sign-in")
        }
        try await photograph("sign-in-another", failed("unsupported", remedy: "Your provider said no.")) { page in
            try await page.shows(id: "source-recovery-account")
        }
    }

    func testSignedInButNotConnected() async throws {
        try await photograph(
            "sign-in-not-connected", Gallery.reply(["state": "completed", "resolvedAccountIds": ["maya@example.com"]]),
            ["POST /admin/sources/add": .status(500, #"{"error":"unavailable"}"#)]
        ) { page in
            try await page.shows("Couldn’t finish connecting Mail")
            try await page.shows(id: "source-recovery-registration")
        }
    }

    func testSigningInAgain() async throws {
        try await photographAgain("sign-in-again", asked(Self.signIn)) { page in
            try await page.shows(id: "source-auth-open")
        }
        try await photographAgain("sign-in-wrong-account", failed(
            "identity-mismatch", remedy: "Sign in to the account being renewed, or add a separate connection."
        )) { page in
            try await page.shows("Sign in to the account being renewed")
            try await page.shows(id: "source-recovery-sign-in")
        }
        try await photographAgain("sign-in-no-repair", failed("unsupported", remedy: "Your provider said no.")) { page in
            try await page.shows("Your provider said no.")
        }
    }

    // MARK: Helpers

    private func asked(_ challenge: Gallery.Object, answers: Bool = false) -> PortalFixture.Reply {
        Gallery.reply([
            "state": "awaiting-user",
            "pendingChallenge": ["id": "c1", "expectsAnswer": answers, "challenge": challenge] as Gallery.Object,
        ])
    }

    private func failed(_ code: String = "expired", remedy: String) -> PortalFixture.Reply {
        Gallery.reply(["state": "error", "errorMessage": "It ended.", "errorDetail": ["code": code, "remedy": remedy]])
    }

    @discardableResult
    private func begin(_ page: DesktopGalleryPage, _ library: DesktopGalleryLibrary) async throws -> DesktopSourceFlow {
        let flow = try await Gallery.connect("mail", in: library, page)
        try await page.press("source-setup-continue")
        return flow
    }

    /// Mail, once its sign-in has come to what the library answers.
    private func photograph(
        _ state: String, kind: Gallery.Object? = nil, _ auth: PortalFixture.Reply, _ extra: Gallery.Answers = [:],
        fill: @escaping (DesktopSourceFlow) -> Void = { _ in }, prepare: @MainActor (DesktopGalleryPage) async throws -> Void
    ) async throws {
        try await Gallery.photograph(state) {
            try await Gallery.library(
                kinds: [kind ?? Gallery.mail()], devices: [Gallery.device("local"), Gallery.device("studio")],
                ["GET /admin/auth-flows/f1": auth].merging(extra) { $1 }
            )
        } prepare: { page, library in
            try await fill(self.begin(page, library))
            try await prepare(page)
        }
    }

    /// Maya's mail, which must be signed in to again.
    private func photographAgain(
        _ state: String, _ auth: PortalFixture.Reply, prepare: @MainActor (DesktopGalleryPage) async throws -> Void
    ) async throws {
        try await Gallery.photograph(state) {
            try await Gallery.library(
                kinds: [Gallery.mail()], sources: [Gallery.source("mail:maya", account: "maya@example.com")],
                reports: [Gallery.report("mail:maya", "needs-auth", ago: 86400)], ["GET /admin/auth-flows/f1": auth]
            )
        } prepare: { page, _ in
            try await page.press("source-reauth-mail:maya-local")
            try await page.shows("Sign in to Mail again")
            try await page.press("source-setup-continue")
            try await prepare(page)
        }
    }
}
