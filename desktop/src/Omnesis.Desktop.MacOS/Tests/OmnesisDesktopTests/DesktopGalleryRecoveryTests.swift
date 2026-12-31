// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Foundation
@testable import OmnesisDesktop
import XCTest

/// Pictures of the whole window with the recovery key in front.
@MainActor
final class DesktopGalleryRecoveryTests: XCTestCase {
    private typealias Service = DesktopGalleryService

    private static func status(available: Bool = true, saved: Bool = false) -> Service.Answer {
        .result(#"{"available":\#(available),"hasEnvelope":\#(saved),"envelopeValid":\#(saved)}"#)
    }

    private static let recoveryFile = #"{"version":1,"purpose":"omnesis-recovery"}"#

    private static var draft: Service.Answer {
        let expires = Int(Date().addingTimeInterval(280).timeIntervalSince1970 * 1000)
        return .result(#"""
        {"draftId":"draft-1","expiresAt":\#(expires),"recoveryCode":"MAPLE-RIVER-0042","envelope":\#(recoveryFile)}
        """#)
    }

    private func photograph(
        _ name: String, _ answers: [String: Service.Answer], joined: Bool = false,
        prepare: @MainActor (DesktopGalleryPage) async throws -> Void
    ) async throws {
        try await DesktopGallery.photograph("gallery-lifecycle-recovery-" + name) {
            let service = try await Service(answers)
            let library = try await DesktopGalleryLibrary(mode: joined ? "joined" : "home", bridge: service.bridge)
            if joined { library.kept(on: "Studio") }
            library.store.presentRecovery = true
            return library.settings(service: service)
        } prepare: { try await prepare($0) }
    }

    func testWhetherThereIsAKey() async throws {
        try await photograph("none", ["recoveryStatus": Self.status()]) { try await $0.shows("No recovery key yet") }
        try await photograph("exists", ["recoveryStatus": Self.status(saved: true)]) { page in
            try await page.shows("Your recovery key is saved")
            try await page.shows(id: "recovery-restore")
        }
        try await photograph("unavailable", ["recoveryStatus": .fails("The key service did not answer.")]) { page in
            try await page.shows(id: "recovery-check-again")
        }
        try await photograph("joined", ["recoveryStatus": Self.status(available: false)], joined: true) { page in
            try await page.shows("Managed on Studio")
        }
    }

    func testMakingAKey() async throws {
        let answers = [
            "recoveryStatus": Self.status(), "recoveryPrepare": Self.draft, "recoveryCommit": .result(#"{"saved":true}"#),
        ]
        try await DesktopGalleryPanel.saving(as: "Omnesis-recovery.json") {
            for step in ["create", "code", "ready", "saved"] {
                try await photograph(step, answers) { page in
                    try await page.press(titled: "Create Recovery Key")
                    try await page.shows("1. Save the recovery file")
                    try await page.shows("Whoever has both can open your backups.")
                    try await page.hides("Your current key stays in place until you confirm.")
                    if step == "create" { return }
                    if step == "code" {
                        try await page.press("recovery-protection-reveal")
                        return try await page.shows("MAPLE-RIVER-0042")
                    }
                    try await page.press(titled: "Save File…")
                    try await page.press(titled: "Save Code…")
                    try await page.press(titled: "I keep the code apart from the file")
                    try await page.waits(for: "a key to confirm") { try page.enabled("recovery-protection-confirm") }
                    try await page.shows(id: "recovery-unconfirmed")
                    if step == "ready" { return }
                    try await page.press("recovery-protection-confirm")
                    try await page.shows("Your recovery key is saved")
                }
            }
        }
    }

    func testReplacingAKey() async throws {
        try await photograph("replace", ["recoveryStatus": Self.status(saved: true), "recoveryPrepare": Self.draft]) { page in
            try await page.press(titled: "Replace…")
            try await page.press(titled: "Replace")
            try await page.shows("Your current key stays in place until you confirm.")
        }
    }

    func testRestoringAccess() async throws {
        let restored = Service.Answer.result(#"{"kind":"desktopRecoveryImport","status":"restored"}"#)
        let refused = Service.Answer.fails("This recovery file and code don’t belong together.")
        for (name, outcome) in [
            ("import", restored),
            ("import-filled", restored),
            ("import-refused", refused),
            ("import-restored", restored),
        ] {
            try await DesktopGalleryPanel.opening("Omnesis-recovery.json", Self.recoveryFile) {
                try await photograph(name, ["recoveryStatus": Self.status(), "recoveryImport": outcome]) { page in
                    try await page.press("recovery-restore")
                    try await page.shows(id: "recovery-import-code")
                    if name == "import" { return }
                    try await page.press(titled: "Choose File…")
                    try await page.shows("Omnesis-recovery.json")
                    try await page.type("MAPLE-RIVER-0042", into: "recovery-import-code")
                    if name == "import-filled" { return }
                    try await page.press(titled: "Restore Access")
                    try await page.shows(name == "import-refused" ? "Recovery was not completed." : "Access to your library is restored")
                }
            }
        }
        try await DesktopGalleryPanel.opening("Weekend plans.json", "Not a recovery file") {
            try await photograph("import-other-file", ["recoveryStatus": Self.status()]) { page in
                try await page.press("recovery-restore")
                try await page.press(titled: "Choose File…")
                try await page.shows("That isn’t an Omnesis recovery file.")
            }
        }
    }
}
