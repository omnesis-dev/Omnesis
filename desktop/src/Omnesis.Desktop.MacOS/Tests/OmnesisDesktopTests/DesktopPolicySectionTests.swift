// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Foundation
import Omnesis
@testable import OmnesisDesktop
import XCTest

/// The policies every client's section editor is tested against.
enum DesktopPolicyFixture {
    private struct File: Decodable {
        struct Policy: Decodable { let name, text: String }
        let policies: [Policy]
    }

    static func text(_ name: String) throws -> String {
        let file = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../ios/Tests/OmnesisTests/wire-fixtures/privacy-policy-sections.json")
        let policies = try JSONDecoder().decode(File.self, from: Data(contentsOf: file)).policies
        return try XCTUnwrap(policies.first { $0.name == name }).text
    }

    static func credentialSection(_ text: String) throws -> DesktopPolicySectionOpening {
        let policy = PrivacyPolicySections(text)
        let index = try XCTUnwrap(policy.sections.firstIndex(where: \.holdsCredentialClause))
        return DesktopPolicySectionOpening(
            index: index,
            section: policy.sections[index],
            title: policy.sections[index].title ?? "",
            policy: text
        )
    }
}

/// Writing one section into the draft.
@MainActor
final class DesktopPolicySectionTests: XCTestCase {
    private let family = "33333333-3333-4333-8333-333333333333"

    override func tearDown() async throws {
        DesktopPolicyDrafts.keep(nil, for: family)
    }

    private func model(_ text: String) -> DesktopPrivacyPolicyModel {
        DesktopPrivacyPolicyModel(
            familyId: family, name: "Household",
            document: DesktopPolicyDocument(
                policy: text,
                revision: "r1",
                generation: 1,
                familyId: family,
                familyName: "Household",
                familyVersion: 1,
                updatedAt: nil
            )
        )
    }

    func testTypingASectionBackAsItWasLeavesNoDraft() throws {
        let text = try DesktopPolicyFixture.text("windows-line-endings")
        let model = model(text)
        let opening = try DesktopPolicyFixture.credentialSection(text)
        let writing = DesktopPolicySectionWriting(opening, model: model)
        writing.type(writing.typed + " More.")
        XCTAssertTrue(model.dirty)
        writing.type(opening.section.body.replacingOccurrences(of: "\r\n", with: "\n"))
        XCTAssertFalse(model.dirty)
        XCTAssertEqual(Array(model.draft.utf8), Array(text.utf8))
        XCTAssertNil(DesktopPolicyDrafts.draft(for: family))
    }

    func testTakingTheClauseOutSaysSoAndOffersTheRest() throws {
        let text = try DesktopPolicyFixture.text("guarded")
        let model = model(text)
        let writing = try DesktopPolicySectionWriting(DesktopPolicyFixture.credentialSection(text), model: model)
        writing.type("## Always requires approval\n\n- Ask me.")
        XCTAssertEqual(writing.edit?.asks, false)
        XCTAssertFalse(PrivacyPolicySections(model.draft).credentialsAgree)
        let together = try PrivacyPolicySections(XCTUnwrap(writing.edit?.together))
        XCTAssertTrue(together.credentialsAgree)
        XCTAssertFalse(together.asksForCredentials)
    }

    func testASectionIsNotWrittenOverAPolicyThatChangedMeanwhile() throws {
        let text = try DesktopPolicyFixture.text("guarded")
        let model = model(text)
        let writing = try DesktopPolicySectionWriting(DesktopPolicyFixture.credentialSection(text), model: model)
        model.edit("Another policy.")
        writing.type("New words.")
        XCTAssertTrue(writing.moved)
        XCTAssertEqual(model.draft, "Another policy.")
    }

    func testAnotherSpellingOfAnAccentIsAChange() {
        let model = model("Caf\u{E9}")
        model.edit("Cafe\u{301}")
        XCTAssertTrue(model.dirty)
    }
}
