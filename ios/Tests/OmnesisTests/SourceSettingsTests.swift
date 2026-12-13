// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

/// The source settings editor: the gateway's view decoded, its groups, the
/// drafts an edit makes, the requests a save sends, and what each says.
final class SourceSettingsTests: XCTestCase {
    // MARK: - Fixtures

    static let viewJSON = #"""
    {
      "sourceId": "notes-synth:main",
      "type": "notes-synth",
      "accountId": "main",
      "revision": "r1",
      "providerSettings": "declared",
      "fields": [
        {"name": "vault", "kind": "path", "label": "Notes folder", "required": true, "change": "fixed",
         "owner": "source", "readOnly": "fixed"},
        {"name": "format", "kind": "select", "label": "Note format", "change": "resync", "default": "markdown",
         "options": [{"value": "markdown", "label": "Markdown"}, {"value": "plain", "label": "Plain text"}],
         "owner": "source"},
        {"name": "includeDrafts", "kind": "boolean", "label": "Include drafts", "change": "next-sync", "owner": "source"},
        {"name": "exclude", "kind": "list", "label": "Skip folders", "of": {"kind": "string", "label": "Folder"},
         "change": "resync", "advanced": true, "owner": "source"},
        {"name": "token", "kind": "secret", "label": "Token", "change": "next-sync", "owner": "source"},
        {"name": "limit", "kind": "number", "label": "Limit", "min": 1, "max": 500, "integer": true,
         "change": "next-sync", "owner": "source"},
        {"name": "cache", "kind": "path", "label": "Cache", "scope": "member", "change": "next-sync", "owner": "source"},
        {"name": "shape", "kind": "polygon", "label": "Shape", "change": "next-sync", "owner": "source",
         "readOnly": "unknown-kind"},
        {"name": "syncInterval", "kind": "string", "label": "Sync interval", "change": "next-sync",
         "default": "30m", "owner": "omnesis"},
        {"name": "attachments", "kind": "boolean", "label": "Attachments", "change": "resync", "default": true,
         "owner": "omnesis"}
      ],
      "shared": {
        "vault": {"value": "~/Notes", "origin": "source"},
        "format": {"value": "markdown", "origin": "default"},
        "includeDrafts": {"origin": "default"},
        "exclude": {"value": ["Archive", "Templates"], "origin": "source"},
        "token": {"origin": "source", "secretSet": true},
        "limit": {"value": 50, "origin": "type"},
        "shape": {"value": {"sides": 3}, "origin": "source"},
        "syncInterval": {"value": "15m", "origin": "source"},
        "attachments": {"value": true, "origin": "all-sources"}
      },
      "members": [
        {"deviceId": "dev-a", "name": "laptop-2", "online": true,
         "values": {"cache": {"value": "~/Caches/a", "origin": "device"}}},
        {"deviceId": "dev-b", "name": "studio-1", "online": false,
         "values": {"cache": {"origin": "source", "value": "~/Caches"}}}
      ]
    }
    """#

    private func view() throws -> SourceSettings {
        try JSONDecoder().decode(SourceSettings.self, from: Data(Self.viewJSON.utf8))
    }

    private func field(_ name: String, in settings: SourceSettings) throws -> SourceSettingField {
        try XCTUnwrap(settings.fields.first { $0.name == name })
    }

    private func result(revision: String, suggested: [String] = [], started: Bool = false) throws
        -> SourceSettingsChangeResult {
        let base = try view()
        return SourceSettingsChangeResult(
            settings: SourceSettings(
                sourceId: base.sourceId,
                type: base.type,
                accountId: base.accountId,
                revision: revision,
                fields: base.fields,
                shared: base.shared,
                members: base.members
            ),
            resyncSuggested: suggested,
            resyncStarted: started
        )
    }

    // MARK: - Decoding

    func testDecodesTheGatewaysView() throws {
        let settings = try view()
        XCTAssertEqual(settings.revision, "r1")
        XCTAssertEqual(settings.fields.count, 10)
        let format = try field("format", in: settings)
        XCTAssertEqual(format.defaultValue, .string("markdown"))
        XCTAssertEqual(format.options.map(\.label), ["Markdown", "Plain text"])
        XCTAssertEqual(format.scope, "source")
        XCTAssertEqual(try field("exclude", in: settings).elementKind, "string")
        XCTAssertTrue(try field("exclude", in: settings).advanced)
        let limit = try field("limit", in: settings)
        XCTAssertEqual(limit.min, 1)
        XCTAssertEqual(limit.max, 500)
        XCTAssertTrue(limit.integer)
        XCTAssertTrue(try field("cache", in: settings).isMemberScoped)
        XCTAssertEqual(try field("shape", in: settings).readOnly, "unknown-kind")
        XCTAssertEqual(try field("syncInterval", in: settings).owner, "omnesis")
        XCTAssertEqual(settings.shared["token"]?.secretSet, true)
        XCTAssertNil(settings.shared["token"]?.value)
        XCTAssertNil(settings.shared["includeDrafts"]?.value)
        XCTAssertEqual(settings.shared["exclude"]?.value, .array([.string("Archive"), .string("Templates")]))
        XCTAssertEqual(settings.members.map(\.name), ["laptop-2", "studio-1"])
        XCTAssertEqual(settings.members[0].values["cache"]?.origin, "device")
    }

    func testDecodesAChangeResult() throws {
        let json = #"{"settings": \#(Self.viewJSON), "resyncSuggested": ["format"], "resyncStarted": false}"#
        let decoded = try JSONDecoder().decode(SourceSettingsChangeResult.self, from: Data(json.utf8))
        XCTAssertEqual(decoded.resyncSuggested, ["format"])
        XCTAssertFalse(decoded.resyncStarted)
        XCTAssertEqual(decoded.settings.sourceId, "notes-synth:main")
    }

    func testEncodesOnlyTheFieldsAChangeNames() throws {
        let change = SourceSettingsChange(revision: "r1", set: ["format": .string("plain")])
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(change)) as? [String: Any])
        XCTAssertEqual(Set(object.keys), ["revision", "set"])
    }

    func testCapabilityGatesTheEditor() throws {
        let advertised = try JSONDecoder().decode(
            GatewayCapabilities.self, from: Data(#"{"sourceSettings": {"min": 1, "max": 1}}"#.utf8)
        )
        XCTAssertTrue(advertised.supportsSourceSettings)
        XCTAssertFalse(GatewayCapabilities().supportsSourceSettings)
        let newer = GatewayCapabilities(sourceSettings: GatewayCapabilityRange(min: 2, max: 3))
        XCTAssertFalse(newer.supportsSourceSettings)
    }

    // MARK: - Groups

    func testGroupsSourceThenOmnesisThenEachDevice() throws {
        let (groups, hidden) = try SourceSettingsEditing.groups(view(), showAdvanced: false)
        XCTAssertEqual(groups.map(\.title), ["Source settings", "Omnesis settings", "On laptop-2", "On studio-1 (offline)"])
        XCTAssertEqual(groups[0].fields.map(\.name), ["vault", "format", "includeDrafts", "token", "limit", "shape"])
        XCTAssertEqual(groups[1].fields.map(\.name), ["syncInterval", "attachments"])
        XCTAssertEqual(groups[2].scope, .device("dev-a"))
        XCTAssertEqual(groups[2].values["cache"]?.value, .string("~/Caches/a"))
        XCTAssertEqual(hidden, 1)
        let all = try SourceSettingsEditing.groups(view(), showAdvanced: true)
        XCTAssertTrue(all.groups[0].fields.contains { $0.name == "exclude" })
        XCTAssertEqual(all.hidden, 0)
    }

    func testNoDeviceGroupsWithoutMemberSettings() throws {
        let base = try view()
        let shared = SourceSettings(
            sourceId: base.sourceId,
            type: base.type,
            accountId: base.accountId,
            revision: base.revision,
            fields: base.fields.filter { !$0.isMemberScoped },
            shared: base.shared,
            members: base.members
        )
        XCTAssertEqual(SourceSettingsEditing.groups(shared, showAdvanced: true).groups.count, 2)
    }

    // MARK: - Inputs and drafts

    func testSavedInputsByKind() throws {
        let settings = try view()
        let saved = { (name: String) throws -> SettingInput in
            try SourceSettingsEditing.savedInput(self.field(name, in: settings), current: settings.shared[name], scope: .shared)
        }
        XCTAssertEqual(try saved("includeDrafts"), .choice(nil))
        XCTAssertEqual(try saved("attachments"), .toggle(true))
        XCTAssertEqual(try saved("token"), .text(""))
        XCTAssertEqual(try saved("exclude"), .text("Archive\nTemplates"))
        XCTAssertEqual(try saved("limit"), .text("50"))
        XCTAssertEqual(try saved("format"), .text("markdown"))
    }

    func testABooleanWithoutADefaultIsThreeWay() throws {
        let settings = try view()
        XCTAssertTrue(try SourceSettingsEditing.isThreeWay(field("includeDrafts", in: settings)))
        XCTAssertFalse(try SourceSettingsEditing.isThreeWay(field("attachments", in: settings)))
    }

    func testTypingTheSavedValueBackIsNoChange() throws {
        let settings = try view()
        let format = try field("format", in: settings)
        let current = settings.shared["format"]
        XCTAssertEqual(
            SourceSettingsEditing.draft(after: .text("plain"), field: format, current: current, scope: .shared, existing: nil),
            .edit(.text("plain"))
        )
        XCTAssertNil(SourceSettingsEditing.draft(
            after: .text("markdown"), field: format, current: current, scope: .shared, existing: .edit(.text("plain"))
        ))
        XCTAssertEqual(
            SourceSettingsEditing.draft(after: .text("markdown"), field: format, current: current, scope: .shared, existing: .unset),
            .edit(.text("markdown"))
        )
    }

    func testLeavingAThreeWaySwitchToTheSourceClearsTheValue() {
        let field = SourceSettingField(name: "flag", kind: "boolean", label: "Flag")
        let own = SourceSettingValue(value: .bool(true), origin: "source")
        XCTAssertEqual(SourceSettingsEditing.draft(after: .choice(nil), field: field, current: own, scope: .shared, existing: nil), .unset)
        XCTAssertEqual(
            SourceSettingsEditing.draft(after: .choice(false), field: field, current: own, scope: .shared, existing: nil),
            .edit(.choice(false))
        )
        let unset = SourceSettingValue(origin: "default")
        XCTAssertNil(SourceSettingsEditing.draft(after: .choice(nil), field: field, current: unset, scope: .shared, existing: nil))
    }

    func testShownInputFollowsTheDraft() throws {
        let settings = try view()
        let interval = try field("syncInterval", in: settings)
        XCTAssertEqual(
            SourceSettingsEditing.shownInput(interval, current: settings.shared["syncInterval"], scope: .shared, draft: nil),
            .text("15m")
        )
        XCTAssertEqual(
            SourceSettingsEditing.shownInput(interval, current: settings.shared["syncInterval"], scope: .shared, draft: .unset),
            .text("")
        )
        let attachments = try field("attachments", in: settings)
        XCTAssertEqual(SourceSettingsEditing.shownInput(attachments, current: nil, scope: .shared, draft: .unset), .toggle(true))
    }

    func testUseInheritedValueOnlyForThisScopesOwnValue() throws {
        let settings = try view()
        let interval = try field("syncInterval", in: settings)
        XCTAssertTrue(SourceSettingsEditing.canReset(interval, current: settings.shared["syncInterval"], scope: .shared))
        let limit = try field("limit", in: settings)
        XCTAssertFalse(SourceSettingsEditing.canReset(limit, current: settings.shared["limit"], scope: .shared))
        let vault = try field("vault", in: settings)
        XCTAssertFalse(SourceSettingsEditing.canReset(vault, current: settings.shared["vault"], scope: .shared))
        let cache = try field("cache", in: settings)
        XCTAssertTrue(SourceSettingsEditing.canReset(cache, current: settings.members[0].values["cache"], scope: .device("dev-a")))
        XCTAssertFalse(SourceSettingsEditing.canReset(cache, current: settings.members[1].values["cache"], scope: .device("dev-b")))
    }

    // MARK: - Changes

    func testChangesSendSharedFirstThenEachDevice() throws {
        let settings = try view()
        let drafts: SettingDrafts = [
            .device("dev-b"): ["cache": .edit(.text("~/b"))],
            .device("dev-a"): ["cache": .unset],
            .shared: [
                "exclude": .edit(.text(" Archive \n\nOld\n")),
                "includeDrafts": .edit(.choice(true)),
                "attachments": .edit(.toggle(false)),
                "limit": .edit(.text("75")),
                "syncInterval": .unset,
            ],
        ]
        let changes = SourceSettingsEditing.changes(drafts, settings: settings)
        XCTAssertEqual(changes.map(\.scope), [.shared, .device("dev-a"), .device("dev-b")])
        XCTAssertNil(changes[0].change.deviceId)
        XCTAssertEqual(changes[0].change.set, [
            "exclude": .array([.string("Archive"), .string("Old")]),
            "includeDrafts": .bool(true),
            "attachments": .bool(false),
            "limit": .string("75"),
        ])
        XCTAssertEqual(changes[0].change.unset, ["syncInterval"])
        XCTAssertEqual(changes[1].change, SourceSettingsChange(deviceId: "dev-a", unset: ["cache"]))
        XCTAssertEqual(changes[2].change, SourceSettingsChange(deviceId: "dev-b", set: ["cache": .string("~/b")]))
    }

    func testNoDraftsNoChanges() throws {
        XCTAssertTrue(try SourceSettingsEditing.changes([.shared: [:]], settings: view()).isEmpty)
    }

    func testResyncIsOfferedForSettingsThatOnlyReachNewItems() throws {
        let settings = try view()
        XCTAssertEqual(
            SourceSettingsEditing.resyncLabels(
                [.shared: ["format": .edit(.text("plain")), "syncInterval": .unset, "attachments": .unset]],
                settings: settings
            ),
            ["Note format", "Attachments"]
        )
        XCTAssertTrue(SourceSettingsEditing.resyncLabels([.shared: ["limit": .unset]], settings: settings).isEmpty)
    }

    // MARK: - Save

    func testSaveChainsRevisionsThenResyncsTheWholeSourceInItsOwnRequest() async throws {
        let settings = try view()
        let changes = SourceSettingsEditing.changes(
            [.shared: ["format": .edit(.text("plain"))], .device("dev-a"): ["cache": .unset]], settings: settings
        )
        var sent: [SourceSettingsChange] = []
        let responses = try [result(revision: "r2"), result(revision: "r3"), result(revision: "r3", started: true)]
        let report = await SourceSettingsEditing.save(changes, from: settings, resync: true) { change in
            sent.append(change)
            return responses[sent.count - 1]
        }
        XCTAssertEqual(sent.map(\.revision), ["r1", "r2", nil])
        XCTAssertEqual(sent.map(\.resync), [nil, nil, true])
        XCTAssertEqual(sent[2], SourceSettingsChange(resync: true), "the resync names no device and changes nothing")
        XCTAssertEqual(report.savedScopes, [.shared, .device("dev-a")])
        XCTAssertEqual(report.settings.revision, "r3")
        XCTAssertEqual(report.outcome, .saved("Saved. The source is being read again in place.", notice: nil))
    }

    func testSaveWithoutResyncNamesWhatAResyncWouldUpdate() async throws {
        let settings = try view()
        let changes = SourceSettingsEditing.changes([.shared: ["format": .edit(.text("plain"))]], settings: settings)
        let suggested = try result(revision: "r2", suggested: ["format"])
        let report = await SourceSettingsEditing.save(changes, from: settings, resync: false) { change in
            XCTAssertNil(change.resync)
            return suggested
        }
        XCTAssertEqual(
            report.outcome,
            .saved("Saved. Note format applies to new items; resync the source to update the ones already here.", notice: nil)
        )
        let plain = try result(revision: "r2")
        let quiet = await SourceSettingsEditing.save(changes, from: settings, resync: false) { _ in plain }
        XCTAssertEqual(quiet.outcome, .saved("Saved.", notice: nil))
    }

    func testSaveStopsAtASettingsChangedRefusal() async throws {
        let settings = try view()
        let changes = SourceSettingsEditing.changes(
            [.shared: ["format": .edit(.text("plain"))], .device("dev-a"): ["cache": .unset]], settings: settings
        )
        var calls = 0
        let first = try result(revision: "r2")
        let report = await SourceSettingsEditing.save(changes, from: settings, resync: false) { _ in
            calls += 1
            if calls == 1 { return first }
            throw GatewayClient.Error.serverError(
                status: 409, body: #"{"error":"These settings changed since they were read.","code":"SETTINGS_CHANGED"}"#
            )
        }
        XCTAssertEqual(calls, 2)
        XCTAssertEqual(report.savedScopes, [.shared])
        XCTAssertEqual(report.settings.revision, "r2")
        XCTAssertEqual(report.outcome, .changedElsewhere)
    }

    func testSaveShowsTheGatewaysRefusal() async throws {
        let settings = try view()
        let changes = SourceSettingsEditing.changes([.device("dev-b"): ["cache": .edit(.text("~/b"))]], settings: settings)
        let report = await SourceSettingsEditing.save(changes, from: settings, resync: false) { _ in
            throw GatewayClient.Error.serverError(
                status: 409, body: #"{"error":"studio-1 is not connected","code":"DEVICE_OFFLINE"}"#
            )
        }
        XCTAssertTrue(report.savedScopes.isEmpty)
        XCTAssertEqual(report.settings.revision, "r1")
        XCTAssertEqual(report.outcome, .failed("studio-1 is not connected"))
    }

    // MARK: - Copy

    func testWhatEachSettingSays() throws {
        let settings = try view()
        XCTAssertEqual(SourceSettingsCopy.origin("type"), "Inherited from all sources of this type")
        XCTAssertEqual(SourceSettingsCopy.origin("retention"), "Inherited from data retention")
        XCTAssertEqual(SourceSettingsCopy.origin("device"), "Set on this device")
        XCTAssertEqual(SourceSettingsCopy.origin("default"), "Default")
        XCTAssertEqual(
            try SourceSettingsCopy.change(field("vault", in: settings)),
            "Defines this source. To use another value, add another source."
        )
        XCTAssertEqual(
            try SourceSettingsCopy.change(field("format", in: settings)),
            "Applies to new items; a resync updates the ones already here."
        )
        XCTAssertEqual(try SourceSettingsCopy.change(field("limit", in: settings)), "Applies from the next sync.")
        XCTAssertEqual(
            try SourceSettingsCopy.change(field("shape", in: settings)),
            "Update the gateway to change this setting."
        )
        XCTAssertEqual(
            SourceSettingsCopy.change(SourceSettingField(name: "x", kind: "string", label: "X")),
            "Its collector does not say what changing it does."
        )
        XCTAssertEqual(SourceSettingsCopy.status(draft: .unset, current: nil), "Will use the inherited value")
        XCTAssertEqual(SourceSettingsCopy.status(draft: .edit(.text("a")), current: nil), "Changed, not saved yet")
    }

    func testReadOnlyValuesAndPlaceholders() throws {
        let settings = try view()
        XCTAssertEqual(SourceSettingsCopy.readOnlyValue(settings.shared["token"]), "Stored")
        XCTAssertEqual(SourceSettingsCopy.readOnlyValue(settings.shared["exclude"]), "Archive, Templates")
        XCTAssertEqual(SourceSettingsCopy.readOnlyValue(settings.shared["attachments"]), "On")
        XCTAssertEqual(SourceSettingsCopy.readOnlyValue(settings.shared["includeDrafts"]), "—")
        let token = try field("token", in: settings)
        XCTAssertEqual(
            SourceSettingsCopy.placeholder(token, current: settings.shared["token"], saved: .text("")),
            "Stored. Type to replace it."
        )
        let limit = try field("limit", in: settings)
        XCTAssertEqual(
            SourceSettingsCopy.placeholder(limit, current: nil, saved: .text("")),
            "Not set: the source's own default applies"
        )
    }
}
