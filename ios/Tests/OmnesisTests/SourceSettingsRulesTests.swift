// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

/// The source settings editor's rules beyond groups and drafts: when the
/// screen and Save and resync are offered, what an inherited switch shows,
/// the checks made before a save, the gateway's refusals by setting, the
/// resync a save asks for and how its answer reads, and byte counts.
final class SourceSettingsRulesTests: XCTestCase {
    private func view() throws -> SourceSettings {
        try JSONDecoder().decode(SourceSettings.self, from: Data(SourceSettingsTests.viewJSON.utf8))
    }

    private func result(
        _ settings: SourceSettings,
        started: Bool = false,
        pending: Bool = false,
        refused: SourceSettingsResyncRefusal? = nil
    )
        -> SourceSettingsChangeResult {
        SourceSettingsChangeResult(
            settings: settings,
            resyncStarted: started,
            resyncPending: pending,
            resyncRefused: refused
        )
    }

    private func source(hasSettings: Bool? = nil, resyncModes: [String]? = nil, archived: Bool = false) -> SourceRecord {
        SourceRecord(
            id: "notes-synth:main",
            type: "notes-synth",
            accountId: "main",
            deviceId: "dev-a",
            resyncModes: resyncModes,
            archived: archived,
            hasSettings: hasSettings
        )
    }

    // MARK: - Offered

    func testSettingsAreOfferedUnlessTheSourceHasNone() {
        let serves = GatewayCapabilities(sourceSettings: GatewayCapabilityRange(min: 1, max: 1))
        XCTAssertTrue(SourceSettingsEditing.isOffered(for: source(), capabilities: serves, isInternal: false))
        XCTAssertTrue(SourceSettingsEditing.isOffered(for: source(hasSettings: true), capabilities: serves, isInternal: false))
        XCTAssertFalse(SourceSettingsEditing.isOffered(for: source(hasSettings: false), capabilities: serves, isInternal: false))
        XCTAssertFalse(SourceSettingsEditing.isOffered(for: source(), capabilities: GatewayCapabilities(), isInternal: false))
        XCTAssertFalse(SourceSettingsEditing.isOffered(for: source(), capabilities: serves, isInternal: true))
        XCTAssertFalse(SourceSettingsEditing.isOffered(for: source(archived: true), capabilities: serves, isInternal: false))
    }

    func testSaveAndResyncIsNotOfferedForASourceThatCannotBeReadAgain() {
        XCTAssertTrue(SourceSettingsEditing.canResync(source()))
        XCTAssertTrue(SourceSettingsEditing.canResync(nil))
        XCTAssertTrue(SourceSettingsEditing.canResync(source(resyncModes: ["in-place"])))
        XCTAssertFalse(SourceSettingsEditing.canResync(source(resyncModes: [])))
    }

    func testDecodesTheNewOptionalFields() throws {
        let row = #"{"id":"a:b","type":"a","accountId":"b","deviceId":"d","config":{},"enabled":true,"#
            + #""createdAt":0,"updatedAt":0,"resyncModes":[],"hasSettings":false}"#
        let record = try JSONDecoder().decode(SourceRecord.self, from: Data(row.utf8))
        XCTAssertEqual(record.hasSettings, false)
        XCTAssertEqual(record.resyncModes, [])
        let json = #"{"settings": \#(SourceSettingsTests.viewJSON), "resyncPending": true,"#
            + #""resyncRefused": {"code": "PUSH_ONLY", "message": "Its data is only pushed."}}"#
        let decoded = try JSONDecoder().decode(SourceSettingsChangeResult.self, from: Data(json.utf8))
        XCTAssertTrue(decoded.resyncPending)
        XCTAssertEqual(decoded.resyncRefused, SourceSettingsResyncRefusal(code: "PUSH_ONLY", message: "Its data is only pushed."))
        let old = #"{"settings": \#(SourceSettingsTests.viewJSON)}"#
        let legacy = try JSONDecoder().decode(SourceSettingsChangeResult.self, from: Data(old.utf8))
        XCTAssertFalse(legacy.resyncPending)
        XCTAssertNil(legacy.resyncRefused)
        let field = try JSONDecoder().decode(
            SourceSettingField.self,
            from: Data(#"{"name":"code","kind":"string","pattern":"^[A-Z]+$","patternHint":"Capitals","maxLength":8}"#.utf8)
        )
        XCTAssertEqual(field.pattern, "^[A-Z]+$")
        XCTAssertEqual(field.patternHint, "Capitals")
        XCTAssertEqual(field.maxLength, 8)
    }

    // MARK: - Inherited switches

    func testAThreeWaySwitchTakesAPositionOnlyFromItsOwnValue() {
        let flag = SourceSettingField(name: "flag", kind: "boolean", label: "Flag")
        let inherited = SourceSettingValue(value: .bool(true), origin: "type")
        XCTAssertEqual(SourceSettingsEditing.savedInput(flag, current: inherited, scope: .shared), .choice(nil))
        XCTAssertEqual(SourceSettingsEditing.inheritedChoice(inherited, scope: .shared), true)
        XCTAssertEqual(SourceSettingsCopy.unsetChoice(inherited: true), "Inherited (On)")
        XCTAssertEqual(SourceSettingsCopy.unsetChoice(inherited: false), "Inherited (Off)")
        XCTAssertEqual(SourceSettingsCopy.unsetChoice(inherited: nil), "Source default")
        XCTAssertNil(SourceSettingsEditing.draft(
            after: .choice(nil), field: flag, current: inherited, scope: .shared, existing: nil
        ), "leaving it on the inherited value is no change")

        let own = SourceSettingValue(value: .bool(false), origin: "source")
        XCTAssertEqual(SourceSettingsEditing.savedInput(flag, current: own, scope: .shared), .choice(false))
        XCTAssertNil(SourceSettingsEditing.inheritedChoice(own, scope: .shared))

        let sharedOnDevice = SourceSettingValue(value: .bool(true), origin: "source")
        XCTAssertEqual(SourceSettingsEditing.savedInput(flag, current: sharedOnDevice, scope: .device("dev-a")), .choice(nil))
        XCTAssertEqual(SourceSettingsEditing.inheritedChoice(sharedOnDevice, scope: .device("dev-a")), true)
        let devices = SourceSettingValue(value: .bool(true), origin: "device")
        XCTAssertEqual(SourceSettingsEditing.savedInput(flag, current: devices, scope: .device("dev-a")), .choice(true))
    }

    func testAnEditedAdvancedSettingKeepsTheAdvancedSettingsInView() throws {
        let settings = try view()
        XCTAssertFalse(SourceSettingsEditing.advancedDrafted([.shared: ["format": .unset]], settings: settings))
        XCTAssertTrue(SourceSettingsEditing.advancedDrafted([.shared: ["exclude": .edit(.text("Old"))]], settings: settings))
    }

    // MARK: - Checks before a save

    func testChecksANumberAgainstItsDeclaration() {
        let limit = SourceSettingField(name: "limit", kind: "number", label: "Limit", min: 1, max: 500, integer: true)
        let problem = { (text: String) in SourceSettingsEditing.problem(limit, input: .text(text)) }
        XCTAssertNil(problem("50"))
        XCTAssertNil(problem(""), "an empty value leaves the inherited one")
        XCTAssertEqual(problem("many"), "Limit must be a number")
        XCTAssertEqual(problem("2.5"), "Limit must be a whole number")
        XCTAssertEqual(problem("0"), "Limit must be at least 1")
        XCTAssertEqual(problem("501"), "Limit must be at most 500")
    }

    func testChecksTextAgainstItsDeclaration() {
        let code = SourceSettingField(name: "code", kind: "string", label: "Code", required: true, pattern: "^[A-Z]+$", maxLength: 4)
        XCTAssertNil(SourceSettingsEditing.problem(code, input: .text("ABC")))
        XCTAssertEqual(SourceSettingsEditing.problem(code, input: .text("  ")), "Code is required")
        XCTAssertEqual(SourceSettingsEditing.problem(code, input: .text("ABCDE")), "Code must be at most 4 characters")
        XCTAssertEqual(SourceSettingsEditing.problem(code, input: .text("ab")), "Code is not in the expected form")
        let hinted = SourceSettingField(name: "code", kind: "string", label: "Code", pattern: "^[A-Z]+$", patternHint: "Use capitals")
        XCTAssertEqual(SourceSettingsEditing.problem(hinted, input: .text("ab")), "Use capitals")
        let broken = SourceSettingField(name: "code", kind: "string", label: "Code", pattern: "([")
        XCTAssertNil(SourceSettingsEditing.problem(broken, input: .text("ab")), "an uncompilable pattern is the gateway's to check")
        let format = SourceSettingField(
            name: "format", kind: "select", label: "Format", options: [SourceSettingOption(value: "plain", label: "Plain")]
        )
        XCTAssertEqual(SourceSettingsEditing.problem(format, input: .text("rich")), "Choose one of the options for Format")
        XCTAssertNil(SourceSettingsEditing.problem(format, input: .choice(true)))
    }

    func testProblemsByScopeSkipWhatIsUnset() throws {
        let settings = try view()
        let problems = SourceSettingsEditing.problems(
            [.shared: ["limit": .edit(.text("0")), "format": .unset], .device("dev-a"): ["cache": .edit(.text("~/a"))]],
            settings: settings
        )
        XCTAssertEqual(problems, [.shared: ["limit": "Limit must be at least 1"]])
    }

    // MARK: - The gateway's refusals

    func testAValidationRefusalIsShownUnderTheSettingsItNames() async throws {
        let settings = try view()
        let changes = SourceSettingsEditing.changes([.shared: ["syncInterval": .edit(.text("soon"))]], settings: settings)
        let body = #"{"error":"syncInterval: must be a duration","code":"VALIDATION_ERROR","#
            + #""detail":[{"path":"syncInterval","message":"must be a duration"},{"path":"elsewhere","message":"x"}]}"#
        let report = await SourceSettingsEditing.save(changes, from: settings, resync: false) { _ in
            throw GatewayClient.Error.serverError(status: 400, body: body)
        }
        XCTAssertEqual(report.outcome, .invalid(scope: .shared, problems: ["syncInterval": "must be a duration"]))
        XCTAssertTrue(report.savedScopes.isEmpty)

        let unnamed = #"{"error":"The configuration refused this change","code":"VALIDATION_ERROR"}"#
        let plain = await SourceSettingsEditing.save(changes, from: settings, resync: false) { _ in
            throw GatewayClient.Error.serverError(status: 400, body: unnamed)
        }
        XCTAssertEqual(plain.outcome, .failed("The configuration refused this change"))
    }

    // MARK: - Resync

    func testOneRequestCarriesTheResyncItself() throws {
        let settings = try view()
        let one = SourceSettingsEditing.changes([.device("dev-a"): ["cache": .unset]], settings: settings)
        XCTAssertEqual(
            SourceSettingsEditing.requests(one, resync: true),
            [SourceSettingsChange(deviceId: "dev-a", unset: ["cache"], resync: true)]
        )
        let two = SourceSettingsEditing.changes(
            [.device("dev-a"): ["cache": .unset], .device("dev-b"): ["cache": .unset]], settings: settings
        )
        XCTAssertEqual(SourceSettingsEditing.requests(two, resync: true).map(\.resync), [nil, nil, true])
        XCTAssertEqual(SourceSettingsEditing.requests(two, resync: false).map(\.resync), [nil, nil])
    }

    func testAResyncThatCannotStartNowStillSaves() async throws {
        let settings = try view()
        let changes = SourceSettingsEditing.changes([.shared: ["format": .edit(.text("plain"))]], settings: settings)
        let pending = await SourceSettingsEditing.save(changes, from: settings, resync: true) { _ in
            self.result(settings, pending: true)
        }
        XCTAssertEqual(pending.outcome, .saved("Saved.", notice: SourceSettingsCopy.resyncPending))
        XCTAssertEqual(pending.savedScopes, [.shared])

        let refusal = SourceSettingsResyncRefusal(code: "PUSH_ONLY", message: "Its data is only pushed to the gateway.")
        let refused = await SourceSettingsEditing.save(changes, from: settings, resync: true) { _ in
            self.result(settings, refused: refusal)
        }
        XCTAssertEqual(
            refused.outcome,
            .saved("Saved.", notice: "The source was not read again: Its data is only pushed to the gateway.")
        )
    }

    func testOnlyTheGatewaySaysAResyncStarted() async throws {
        let settings = try view()
        let changes = SourceSettingsEditing.changes([.shared: ["format": .edit(.text("plain"))]], settings: settings)
        let report = await SourceSettingsEditing.save(changes, from: settings, resync: true) { _ in self.result(settings) }
        XCTAssertEqual(report.outcome, .saved("Saved.", notice: nil))
    }

    func testAFailedResyncAfterSavedValuesIsANotice() async throws {
        let settings = try view()
        let changes = SourceSettingsEditing.changes(
            [.shared: ["format": .edit(.text("plain"))], .device("dev-a"): ["cache": .unset]], settings: settings
        )
        var calls = 0
        let report = await SourceSettingsEditing.save(changes, from: settings, resync: true) { _ in
            calls += 1
            if calls < 3 { return self.result(settings) }
            throw GatewayClient.Error.serverError(status: 409, body: #"{"error":"A move is under way","code":"BUSY"}"#)
        }
        XCTAssertEqual(report.savedScopes, [.shared, .device("dev-a")])
        XCTAssertEqual(report.outcome, .saved("Saved.", notice: "The source was not read again: A move is under way"))
    }

    // MARK: - Byte counts

    func testAByteCountShowsAReadableSize() {
        let bytes = SourceSettingField(name: "attachmentMaxSizeBytes", kind: "number", label: "Largest attachment")
        XCTAssertEqual(SourceSettingsEditing.byteSizeHint(bytes, input: .text("26214400")), "25 MB")
        XCTAssertEqual(SourceSettingsEditing.byteSizeHint(bytes, input: .text("1536")), "1.5 KB")
        XCTAssertEqual(SourceSettingsEditing.byteSizeHint(bytes, input: .text("512")), "512 bytes")
        XCTAssertEqual(SourceSettingsEditing.byteSize(3 * 1024 * 1024 * 1024), "3 GB")
        XCTAssertNil(SourceSettingsEditing.byteSizeHint(bytes, input: .text("a lot")))
        let count = SourceSettingField(name: "limit", kind: "number", label: "Limit")
        XCTAssertNil(SourceSettingsEditing.byteSizeHint(count, input: .text("26214400")))
        // A declared unit decides, whatever the setting is called.
        let declared = SourceSettingField(name: "cap", kind: "number", label: "Cap", unit: "bytes")
        XCTAssertEqual(SourceSettingsEditing.byteSizeHint(declared, input: .text("1536")), "1.5 KB")
        let undeclared = SourceSettingField(name: "maxBytes", kind: "number", label: "Max", unit: "items")
        XCTAssertNil(SourceSettingsEditing.byteSizeHint(undeclared, input: .text("1536")))
    }
}
