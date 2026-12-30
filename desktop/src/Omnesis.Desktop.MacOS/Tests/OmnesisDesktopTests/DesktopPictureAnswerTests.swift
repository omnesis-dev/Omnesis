// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Foundation
import Omnesis
@testable import OmnesisDesktop
import XCTest

/// The questions about pictures, answered in a window: nothing is sent when the person cancels, and exactly one
/// request when they agree.
extension DesktopPictureTests {
    func testDescribingAllAgainWaitsForTheAnswer() async throws {
        let library = try library(captions: Self.ready, older: "[]")
        let model = try await loaded(library, assigned: true)
        try await answer(
            library,
            model,
            "picture-describe-again-confirm",
            press: "image-descriptions-again",
            says: PictureCopy.describeAgainMessage,
            agree: PictureCopy.describeAgainConfirm.asButtonTitle,
            sends: "/admin/image-captions/redescribe"
        )
    }

    func testReadingAWholeSourceStartsOnceAgreed() async throws {
        let library = try library(captions: Self.describing, older: Self.older)
        let model = try await loaded(library, assigned: true)
        let photos = "example-photos:phone"
        try await answer(
            library,
            model,
            "picture-older-whole-answer",
            press: "older-pictures-action-" + photos,
            says: PictureCopy.readAllMessage,
            agree: PictureCopy.readAllConfirm.asButtonTitle,
            sends: "/admin/sources/\(photos)/resync"
        )
    }

    func testTryingTheFailedOnesAgainAndStoppingNeedNoQuestion() async throws {
        let library = try library(captions: Self.ready, older: Self.older)
        let model = try await loaded(library, assigned: true)
        let page = DesktopModelCapabilityPage(role: Self.role, model: model)
        for (button, path) in [
            ("image-descriptions-retry-failed", "/admin/image-captions/redescribe"),
            ("older-pictures-action-example-chat:maya", "/admin/sources/example-chat:maya/content-passes/pictures/cancel"),
        ] {
            try await DrawnPage.press(page, library.store, button) { Self.posts(library).contains(path) }
        }
        XCTAssertEqual(Self.posts(library).count, 2)
    }

    private func answer(
        _ library: Library, _ model: DesktopAISettingsModel, _ name: String,
        press: String, says: String, agree: String, sends path: String
    ) async throws {
        let page = DesktopModelCapabilityPage(role: Self.role, model: model)
        try await DrawnPage.confirm(page, library.store, name, press: press, says: says)
        XCTAssertEqual(Self.posts(library), [], "Nothing starts before the person agrees")
        var answered = 0
        try await DrawnPage.confirm(page, library.store, name, press: press, says: says, answer: agree) {
            guard Self.posts(library).count > answered else { return false }
            answered = Self.posts(library).count
            return true
        }
        // Once in light and once in dark.
        XCTAssertEqual(Self.posts(library), [path, path])
    }

    private static func posts(_ library: Library) -> [String] {
        library.fixture.requests.filter { $0.httpMethod == "POST" }.compactMap { $0.url?.path }.filter { $0 != "/documents/bulk" }
    }
}
