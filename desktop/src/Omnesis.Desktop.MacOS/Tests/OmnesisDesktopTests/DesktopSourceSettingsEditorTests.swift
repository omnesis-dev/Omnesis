// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import Omnesis
@testable import OmnesisDesktop
import SwiftUI
import XCTest

/// The Omnesis settings on a source's page: only the settings the gateway offers for the source, an
/// offline collector's settings as it last described them, the shared checks before a save ("Sync every"
/// needs a unit), clearing "Sync every" back to the source's own interval, and a resync that cannot
/// happen now reported beside the saved values rather than as a failed save.
@MainActor
final class DesktopSourceSettingsEditorTests: XCTestCase {
    private static let syncPattern = #"^(?=[^1-9]*[1-9])\d+(?:\.\d+)?\s*(s|m|h|d)$"#

    private static func field(_ name: String, _ extra: String = "") -> String {
        let fields: [String: String] = [
            "syncInterval": #""kind":"string","label":"Sync every","owner":"omnesis","change":"next-sync","default":"12h","maxLength":12,"#
                + #""pattern":"\#(syncPattern.replacingOccurrences(of: "\\", with: "\\\\"))","#
                + #""patternHint":"Use a duration with a unit, such as \"30m\", \"2h\" or \"1d\"""#,
            "maxAge": #""kind":"string","label":"Keep items from the last","owner":"omnesis","change":"resync""#,
            "extractAttachments": #""kind":"boolean","label":"Read attachments","owner":"omnesis","change":"resync""#,
            "attachmentMaxSizeBytes": #""kind":"number","label":"Largest attachment to read (bytes)","owner":"omnesis","#
                + #""advanced":true,"unit":"bytes","integer":true,"min":1,"default":26214400,"change":"resync""#,
            "folder": #""kind":"path","label":"Notes folder","owner":"source","change":"resync""#,
            "cache": #""kind":"path","label":"Cache folder","owner":"source","scope":"member","change":"next-sync""#,
        ]
        return "{\"name\":\"\(name)\",\(fields[name]!)\(extra)}"
    }

    private static func view(
        providerSettings: String = "declared",
        names: [String] = ["folder", "syncInterval", "maxAge", "extractAttachments", "attachmentMaxSizeBytes", "cache"],
        readOnly: Bool = false,
        sync: String = #"{"value":"2h","origin":"source"}"#
    ) throws
        -> SourceSettings {
        let extra = readOnly ? #","readOnly":"unavailable""# : ""
        let fields = names.map { field($0, $0 == "folder" || $0 == "cache" ? "" : extra) }.joined(separator: ",")
        let json = #"{"sourceId":"notes-example:main","type":"notes-example","accountId":"main","revision":"r1","#
            + #""providerSettings":"\#(providerSettings)","fields":[\#(fields)],"#
            + #""shared":{"syncInterval":\#(sync),"maxAge":{"value":"1y","origin":"all-sources"}},"#
            + #""members":[{"deviceId":"mac-a","name":"Example Mac","online":true,"values":{}}]}"#
        return try JSONDecoder().decode(SourceSettings.self, from: Data(json.utf8))
    }

    private final class Gateway {
        var view: SourceSettings
        var requests: [SourceSettingsChange] = []
        var answer: (SourceSettingsChange, SourceSettings) throws -> SourceSettingsChangeResult = {
            SourceSettingsChangeResult(settings: $1)
        }
        init(_ view: SourceSettings) {
            self.view = view
        }
    }

    private func makeEditor(_ gateway: Gateway, canResync: Bool = true) async -> DesktopSourceSettingsEditor {
        let editor = DesktopSourceSettingsEditor(
            canResync: canResync,
            read: { gateway.view },
            patch: { change in
                gateway.requests.append(change)
                return try gateway.answer(change, gateway.view)
            }
        )
        await editor.load()
        return editor
    }

    // MARK: - What is offered

    func testOnlyTheOmnesisSettingsTheGatewayOffersAreShown() async throws {
        let editor = try await makeEditor(Gateway(Self.view()))
        let shown = editor.group
        XCTAssertEqual(shown.group?.title, "Omnesis settings")
        XCTAssertEqual(shown.group?.fields.map(\.name), ["syncInterval", "maxAge", "extractAttachments"])
        XCTAssertEqual(shown.hidden, 1, "the advanced attachment limit waits behind Show Advanced Settings")
        XCTAssertNil(editor.note)
        editor.showAdvanced = true
        XCTAssertEqual(editor.group.group?.fields.map(\.name), ["syncInterval", "maxAge", "extractAttachments", "attachmentMaxSizeBytes"])

        // A push-only source the gateway offers no interval or attachment settings for shows only what it sends.
        let pushed = try await makeEditor(Gateway(Self.view(names: ["maxAge"])))
        XCTAssertEqual(pushed.group.group?.fields.map(\.name), ["maxAge"])
        let none = try await makeEditor(Gateway(Self.view(names: ["folder"])))
        XCTAssertNil(none.group.group, "a source with only its own settings has no Omnesis section")
    }

    func testTheListingSaysWhetherASourceHasSettingsAndCanBeReadAgain() throws {
        func row(_ extra: String) throws -> DesktopSource {
            let json = #"{"id":"a:b","type":"a","accountId":"b","enabled":true,"deviceId":"mac-a"\#(extra)}"#
            return try JSONDecoder().decode(DesktopSource.self, from: Data(json.utf8))
        }
        XCTAssertNil(try row("").hasSettings, "an older gateway does not say, which reads as yes")
        XCTAssertEqual(try row(#","hasSettings":false"#).hasSettings, false)
        XCTAssertTrue(DesktopSourceSettingsEditor.canResync(try row("")))
        XCTAssertTrue(DesktopSourceSettingsEditor.canResync(try row(#","resyncModes":["in-place"]"#)))
        XCTAssertFalse(DesktopSourceSettingsEditor.canResync(try row(#","resyncModes":[]"#)))
    }

    func testAnOfflineCollectorsSettingsAreShownAsItLastDescribedThem() async throws {
        let offline = try await makeEditor(Gateway(Self.view(providerSettings: "unavailable")))
        XCTAssertEqual(offline.note, DesktopSourceSettingsEditor.offlineNote)
        let interval = try XCTUnwrap(offline.group.group?.fields.first)
        XCTAssertTrue(SourceSettingsEditing.isEditable(interval), "Omnesis settings can be changed while it is offline")

        let undescribed = try await makeEditor(Gateway(Self.view(providerSettings: "unavailable", readOnly: true)))
        XCTAssertEqual(undescribed.note, DesktopSourceSettingsEditor.undescribedNote)
        XCTAssertTrue(undescribed.group.group?.fields.allSatisfy { !SourceSettingsEditing.isEditable($0) } == true)
    }

    func testAGatewayWithoutTheSettingsViewShowsNothing() async {
        let editor = DesktopSourceSettingsEditor(
            canResync: true,
            read: { throw GatewayClient.Error.notFound },
            patch: { _ in throw GatewayClient.Error.notFound }
        )
        await editor.load()
        XCTAssertTrue(editor.unsupported)
        XCTAssertNil(editor.loadError)
        XCTAssertNil(editor.group.group)
    }

    // MARK: - Checks before a save

    func testSyncEveryNeedsAUnit() async throws {
        let gateway = try Gateway(Self.view())
        let editor = await makeEditor(gateway)
        editor.edit(.shared, "syncInterval", .edit(.text("5")))
        XCTAssertEqual(editor.problems[.shared]?["syncInterval"], #"Use a duration with a unit, such as "30m", "2h" or "1d""#)
        XCTAssertFalse(editor.canSave)
        let sent = await editor.save(resync: false)
        XCTAssertFalse(sent)
        XCTAssertTrue(gateway.requests.isEmpty, "nothing is sent while a value is refused")

        editor.edit(.shared, "syncInterval", .edit(.text("0m")))
        XCTAssertNotNil(editor.problems[.shared]?["syncInterval"], "an interval must be above zero")
        editor.edit(.shared, "syncInterval", .edit(.text("30m")))
        XCTAssertNil(editor.problems[.shared]?["syncInterval"])
        XCTAssertTrue(editor.canSave)
    }

    func testANumberIsCheckedAgainstItsDeclaration() async throws {
        let editor = try await makeEditor(Gateway(Self.view()))
        editor.edit(.shared, "attachmentMaxSizeBytes", .edit(.text("0")))
        XCTAssertEqual(editor.problems[.shared]?["attachmentMaxSizeBytes"], "Largest attachment to read (bytes) must be at least 1")
        XCTAssertTrue(editor.group.group?.fields.contains { $0.name == "attachmentMaxSizeBytes" } == true,
                      "an edited advanced setting stays in view")
        editor.edit(.shared, "attachmentMaxSizeBytes", .edit(.text("2.5")))
        XCTAssertEqual(editor.problems[.shared]?["attachmentMaxSizeBytes"], "Largest attachment to read (bytes) must be a whole number")
    }

    // MARK: - Saving

    func testClearingSyncEveryFallsBackToTheSourcesOwnInterval() async throws {
        let gateway = try Gateway(Self.view())
        let editor = await makeEditor(gateway)
        let field = try XCTUnwrap(editor.view?.fields.first { $0.name == "syncInterval" })
        let current = editor.view?.shared["syncInterval"]
        XCTAssertTrue(SourceSettingsEditing.canReset(field, current: current, scope: .shared), "its own value can go")
        let cleared = SourceSettingsEditing.draft(after: .text(""), field: field, current: current, scope: .shared, existing: nil)
        editor.edit(.shared, "syncInterval", cleared)
        XCTAssertNil(editor.problems[.shared]?["syncInterval"], "an empty interval is not a mistake")
        gateway.answer = { _, _ in try SourceSettingsChangeResult(settings: Self.view(sync: #"{"value":"12h","origin":"default"}"#)) }
        let saved = await editor.save(resync: false)
        XCTAssertTrue(saved)
        XCTAssertEqual(gateway.requests.first?.set?["syncInterval"], .string(""), "the gateway clears an emptied value")
        XCTAssertEqual(gateway.requests.first?.revision, "r1")
        XCTAssertFalse(editor.hasDrafts)
        XCTAssertEqual(editor.view?.shared["syncInterval"], SourceSettingValue(value: .string("12h"), origin: "default"))
        XCTAssertEqual(SourceSettingsCopy.status(draft: nil, current: editor.view?.shared["syncInterval"]), "Default")

        editor.edit(.shared, "syncInterval", .unset)
        XCTAssertEqual(editor.changes.first?.change.unset, ["syncInterval"], "Use inherited value clears it too")
    }

    func testAResyncThatCannotHappenNowIsANoticeBesideTheSavedValues() async throws {
        let gateway = try Gateway(Self.view())
        let editor = await makeEditor(gateway)
        editor.edit(.shared, "maxAge", .edit(.text("90d")))
        XCTAssertEqual(editor.resyncLabels, ["Keep items from the last"])
        gateway.answer = { _, view in SourceSettingsChangeResult(settings: view, resyncPending: true) }
        let savedPending = await editor.save(resync: true)
        XCTAssertTrue(savedPending)
        XCTAssertEqual(gateway.requests.last?.resync, true)
        XCTAssertEqual(editor.banner, .info("Saved.", notice: SourceSettingsCopy.resyncPending))
        XCTAssertFalse(editor.hasDrafts)

        editor.edit(.shared, "maxAge", .edit(.text("2y")))
        let refusal = SourceSettingsResyncRefusal(code: "PUSH_ONLY", message: "Its data is only pushed to the gateway.")
        gateway.answer = { _, view in SourceSettingsChangeResult(settings: view, resyncRefused: refusal) }
        let savedRefused = await editor.save(resync: true)
        XCTAssertTrue(savedRefused)
        XCTAssertEqual(editor.banner, .info("Saved.", notice: "The source was not read again: Its data is only pushed to the gateway."))
    }

    func testASourceThatCannotBeReadAgainIsNotOfferedSaveAndResync() async throws {
        let gateway = try Gateway(Self.view())
        let editor = await makeEditor(gateway, canResync: false)
        editor.edit(.shared, "maxAge", .edit(.text("90d")))
        XCTAssertTrue(editor.resyncLabels.isEmpty)
        let saved = await editor.save(resync: true)
        XCTAssertTrue(saved)
        XCTAssertNil(gateway.requests.last?.resync)
    }

    func testTheGatewaysReasonIsShownUnderTheSettingItNames() async throws {
        let gateway = try Gateway(Self.view())
        let editor = await makeEditor(gateway)
        editor.edit(.shared, "maxAge", .edit(.text("forever")))
        let body = #"{"error":"maxAge: must be a duration","code":"VALIDATION_ERROR","#
            + #""detail":[{"path":"maxAge","message":"must be a duration"}]}"#
        gateway.answer = { _, _ in throw GatewayClient.Error.serverError(status: 400, body: body) }
        let saved = await editor.save(resync: false)
        XCTAssertFalse(saved)
        XCTAssertEqual(editor.problems[.shared]?["maxAge"], "must be a duration")
        XCTAssertNil(editor.banner, "a refused value is not a failed save")
        XCTAssertTrue(editor.hasDrafts, "the edit stays to be fixed")
        editor.edit(.shared, "maxAge", .edit(.text("90d")))
        XCTAssertNil(editor.problems[.shared]?["maxAge"], "editing it again clears the gateway's reason")
    }

    func testSettingsChangedElsewhereAreReadAgain() async throws {
        let gateway = try Gateway(Self.view())
        let editor = await makeEditor(gateway)
        editor.edit(.shared, "maxAge", .edit(.text("90d")))
        gateway.view = try Self.view(sync: #"{"value":"6h","origin":"source"}"#)
        gateway.answer = { _, _ in
            throw GatewayClient.Error.serverError(status: 409, body: #"{"error":"Changed","code":"SETTINGS_CHANGED"}"#)
        }
        let saved = await editor.save(resync: false)
        XCTAssertFalse(saved)
        XCTAssertEqual(editor.banner, .error(SourceSettingsCopy.changedElsewhere))
        XCTAssertEqual(editor.view?.shared["syncInterval"]?.value, .string("6h"))
        XCTAssertTrue(editor.hasDrafts)
        editor.edit(.shared, "maxAge", .edit(.text("90d")))
        XCTAssertNotNil(editor.banner, "a field that writes the same text again is no edit")
        editor.edit(.shared, "maxAge", .edit(.text("91d")))
        XCTAssertNil(editor.banner)
    }

    // MARK: - Rendering

    func testTheSectionShowsARefusedIntervalUnderItsField() async throws {
        let editor = try await makeEditor(Gateway(Self.view()))
        editor.edit(.shared, "syncInterval", .edit(.text("5")))
        try await DesktopSnapshotRenderer.render(
            ScrollView { DesktopSourceSettingsEditorView(editor: editor).padding() },
            name: "source-settings-omnesis",
            size: CGSize(width: 720, height: 760)
        ) { hosting in
            _ = try DesktopAccessibilityDriver.element("source-settings-omnesis", in: hosting)
            _ = try DesktopAccessibilityDriver.element("source-setting-problem-syncInterval", in: hosting)
            // "Sync every" takes effect at the next sync, so changing only it offers no Save and Resync.
            XCTAssertNil(try DesktopAccessibilityDriver.elements(in: hosting).first {
                $0.accessibilityIdentifier() == "source-settings-omnesis-save-resync"
            })
            let save = try DesktopAccessibilityDriver.element("source-settings-omnesis-save", in: hosting)
            XCTAssertFalse(save.isAccessibilityEnabled(), "Save waits until the interval has a unit")
        }
    }
}
