// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

/// What the credentials screens show of a provider's fields, and what they send.
final class SourceCredentialsSpecTests: XCTestCase {
    private func spec(_ options: String = "", stepExtra: String = "") throws -> SourceCredentialsSpec {
        let json = #"""
        {"fileKey":"example-app","required":true,"returnAddresses":{"anything":1},"fields":[
          {"name":"client_id","label":"Client ID"},
          {"name":"tier","label":"Tier","hidden":true},
          {"name":"addresses","label":"Addresses","hidden":true,"default":" https://a.example.com/cb "},
          {"name":"address","label":"Redirect address","hidden":true,"default":"https://a.example.com/cb"\#(options)}
        ],"wizard":{"intro":"","why":"","steps":[
          {"title":"Paste","body":"Paste `https://a.example.com/cb`.","template":"{x}"\#(stepExtra)}
        ]}}
        """#
        return try JSONDecoder().decode(SourceCredentialsSpec.self, from: Data(json.utf8))
    }

    private let choices = #","options":[{"value":"https://a.example.com/cb","label":"This gateway"},"#
        + #"{"value":"https://b.example.com/cb","label":"Sign-in page"}]"#

    func testHiddenFieldsAreSentBackUnseen() throws {
        let spec = try spec()
        XCTAssertEqual(spec.shownFields.map(\.name), ["client_id"])
        var values = spec.defaults
        XCTAssertEqual(Array(spec.problems(in: values).keys), ["client_id"])
        values["client_id"] = " abc "
        XCTAssertTrue(spec.problems(in: values).isEmpty)
        XCTAssertEqual(spec.answers(from: values, sawSteps: true), [
            "client_id": "abc", "addresses": " https://a.example.com/cb ", "address": "https://a.example.com/cb",
        ])
        // Nobody who skipped the guide was told to register them.
        XCTAssertEqual(spec.answers(from: values, sawSteps: false), ["client_id": "abc"])
    }

    func testTheChosenValueIsShownAndSent() throws {
        let spec = try spec(choices, stepExtra: #","choose":"address""#).expanding(gatewayOrigin: "https://gateway.example.com")
        let step = spec.wizard.steps[0]
        XCTAssertEqual(spec.choice(on: step)?.options.map(\.label), ["This gateway", "Sign-in page"])
        var values = spec.defaults
        XCTAssertEqual(spec.text(of: step, with: values), "Paste `https://a.example.com/cb`.")
        values["address"] = "https://b.example.com/cb"
        XCTAssertEqual(spec.text(of: step, with: values), "Paste `https://b.example.com/cb`.")
        XCTAssertEqual(spec.answers(from: values, sawSteps: true)["address"], "https://b.example.com/cb")
    }

    func testThereIsNothingToChooseFromOneValueOrOnAnotherStep() throws {
        let one = #","options":[{"value":"https://a.example.com/cb","label":"This gateway"},{"label":"no value"}]"#
        for spec in try [
            spec(one, stepExtra: #","choose":"address""#),
            spec(choices),
            spec(choices, stepExtra: #","choose":null"#),
            spec(choices, stepExtra: #","choose":"unknown""#),
            spec(#","options":"none""#, stepExtra: #","choose":"address""#),
        ] {
            XCTAssertNil(spec.choice(on: spec.wizard.steps[0]))
            XCTAssertEqual(spec.text(of: spec.wizard.steps[0], with: spec.defaults), "Paste `https://a.example.com/cb`.")
        }
    }

    func testValuesOnTheirOwnLinesAreTakenOutOfTheProse() {
        let text = "Add every address:\n`https://a.example.com/cb`\n`https://b.example.com/cb`\n\nThen **Save**, as `Example`."
        XCTAssertEqual(SourceCredentialsSpec.parts(of: text), [
            .prose("Add every address:"),
            .values(["https://a.example.com/cb", "https://b.example.com/cb"]),
            .prose("Then **Save**, as `Example`."),
        ])
        for prose in ["Paste `a` and `b`.", "`a` and `b`", "```\na\n```", "``"] {
            XCTAssertEqual(SourceCredentialsSpec.parts(of: prose), [.prose(prose)], prose)
        }
        XCTAssertEqual(SourceCredentialsSpec.parts(of: "\n"), [])
    }

    func testAnAddressToCopyIsNeverALink() {
        let sentence = "Paste `http://localhost:3999/callback` under **Return addresses**."
        XCTAssertEqual(MarkdownCopyContent.values(in: sentence), ["http://localhost:3999/callback"])
        XCTAssertTrue(MarkdownCopyContent.inline(sentence).runs.allSatisfy { $0.link == nil })
    }
}
