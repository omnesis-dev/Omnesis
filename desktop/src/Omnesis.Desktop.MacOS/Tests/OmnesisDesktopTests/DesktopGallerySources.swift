// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Foundation
@testable import OmnesisDesktop
import XCTest

/// Libraries for the pictures of the Sources pages, built from plain values: the kinds of source that can be added, the
/// sources there are, and what the computers and phones collecting them report.
@MainActor
enum DesktopGallerySources {
    typealias Object = [String: Any]
    typealias Answers = DesktopGalleryLibrary.Answers

    static let revision = String(repeating: "a", count: 64)
    private static let computers = ["local": "Maya’s MacBook Pro", "studio": "Studio"]
    private static let icons = ["steps": "health", "pages": "web", "reminders": "tasks", "chats": "messages", "bank": "calendar"]

    // MARK: Photographs

    /// Photographs the window with a library's Sources page in front, once `prepare` has brought it to the state.
    static func photograph(
        _ state: String,
        _ library: @MainActor () async throws -> DesktopGalleryLibrary,
        prepare: @MainActor (DesktopGalleryPage, DesktopGalleryLibrary) async throws -> Void
    ) async throws {
        var opened: DesktopGalleryLibrary?
        try await DesktopGallery.photograph("gallery-sources-" + state) {
            let library = try await library()
            library.store.openURL = { _ in true }
            opened = library
            return library.at(.sources)
        } prepare: { page in
            try await prepare(page, XCTUnwrap(opened))
        }
    }

    /// Opens the page that connects a kind of source, with what the person has filled in.
    @discardableResult
    static func connect(
        _ kind: String, in library: DesktopGalleryLibrary, _ page: DesktopGalleryPage, fill: (DesktopSourceFlow) -> Void = { _ in }
    ) async throws
        -> DesktopSourceFlow {
        let descriptor = try XCTUnwrap(library.store.descriptors.first { $0.id == kind })
        let flow = library.store.sourceDraft(descriptor, api: library.fixture.api)
        library.store.startingSource = descriptor
        fill(flow)
        try await page.settle()
        return flow
    }

    /// Opens a source's own page.
    static func open(_ source: String, in library: DesktopGalleryLibrary, _ page: DesktopGalleryPage) async throws {
        let source = try XCTUnwrap(library.store.sources.first { $0.id == source })
        try await page.shows(id: "source-row-\(source.id)")
        library.store.sourceSettingsFocus = DesktopAccessTarget(
            descriptorId: source.type, deviceId: source.members?.first ?? source.deviceId, sourceId: source.id,
            accountId: source.accountId, params: [:]
        )
        try await page.shows("Manage")
    }

    // MARK: A library

    /// Notes, collected on this Mac, unless told otherwise.
    /// - Parameters:
    ///   - reports: what each source's computers say; a source left out has no news.
    ///   - items: how many each source holds; `latest`, how long ago its newest item is from.
    static func library(
        kinds: [Object]? = nil,
        sources: [Object] = [],
        reports: [Object] = [],
        items: [String: Int] = [:],
        documents: Int? = nil,
        latest: [String: TimeInterval] = [:],
        devices: [Object]? = nil,
        mode: String = "home",
        collecting: Bool? = nil,
        safari: DesktopSafariCaptureProgress? = nil,
        _ extra: Answers = [:]
    ) async throws
        -> DesktopGalleryLibrary {
        let kinds = kinds ?? [kind("notes", "Notes")]
        var answers: Answers = [
            "GET /agent/conversations": .json(#"{"conversations":[],"nextCursor":null}"#),
            "GET /admin/sources": listed(sources),
            "GET /admin/devices": reply(["items": devices ?? [device("local")]]),
            "GET /admin/source-descriptors": reply(["items": kinds]),
            "GET /admin/sync/status": reply(["items": reports]),
            "GET /status": reply([
                "lab": Object(),
                "documents": ["total": documents ?? items.values.reduce(0, +), "bySource": items] as Object,
                "latestActivityBySource": latest.mapValues { ["latestActivityAt": SourceRenderFixtures.stamp($0)] },
            ]),
            "POST /admin/sources/validate-param": .json(#"{"valid":true}"#),
            "POST /admin/sources/add": .json("{}"),
            "POST /admin/auth-flows": .json(#"{"flowId":"f1"}"#),
            "POST /admin/auth-flows/f1/cancel": .json("{}"),
        ]
        for id in ["local", "studio"] {
            let offered = kinds.filter { ($0["devices"] as? [Object] ?? []).contains { $0["id"] as? String == id } }
            answers["GET /admin/sources/descriptors?deviceId=\(id)"] = reply(["deviceId": id, "items": offered])
        }
        for source in sources {
            let id = source["id"] as? String ?? ""
            let settings = reply(["source": source, "revision": revision])
            answers["GET /admin/sources/\(id)"] = settings
            for member in source["members"] as? [String] ?? [] {
                answers["GET /admin/sources/\(id)/members/\(member)"] = settings
            }
            answers["GET /sources/\(id)/recent"] = .json(#"{"kind":"empty"}"#)
        }
        return try await DesktopGalleryLibrary(
            answers.merging(extra) { $1 }, mode: mode, collecting: collecting, safari: safari
        )
    }

    static func listed(_ sources: [Object], removing: [Object] = []) -> PortalFixture.Reply {
        reply(["items": sources, "pendingRemovals": removing])
    }

    static func reply(_ value: Any) -> PortalFixture.Reply {
        let data = try? JSONSerialization.data(withJSONObject: value)
        return .json(data.map { String(decoding: $0, as: UTF8.self) } ?? "null")
    }

    // MARK: What it holds

    static func device(
        _ id: String,
        _ name: String? = nil,
        kind: String = "collector",
        online: Bool = true,
        _ more: Object = [:]
    )
        -> Object {
        ["id": id, "name": name ?? computers[id] ?? id, "kind": kind, "online": online].merging(more) { $1 }
    }

    /// A kind of source that `hosts` can collect, which needs no permission and no sign-in unless `more` says so.
    static func kind(_ id: String, _ name: String, on hosts: [String] = ["local"], _ more: Object = [:]) -> Object {
        var kind: Object = [
            "id": id, "name": name, "description": "Items from \(name)", "hasAuthFlow": false, "hasDiscover": false,
            "permissionRequirements": [Object](),
            "devices": hosts.map { ["id": $0, "name": computers[$0] ?? $0] },
        ]
        if let icon = SourceRenderFixtures.icons[icons[id] ?? id] { kind["icon"] = ["imageDataUri": icon] }
        return kind.merging(more) { $1 }
    }

    static let example: Object = ["id": "example", "name": "Example"]

    /// Mail, which is signed in to with an invented provider.
    static func mail(on hosts: [String] = ["local"], _ more: Object = [:]) -> Object {
        kind("mail", "Mail", on: hosts, ["hasAuthFlow": true, "provider": example, "unitName": "emails"].merging(more) { $1 })
    }

    static func folder(_ more: Object = [:]) -> Object {
        ["name": "folder", "label": "Folder", "type": "path", "scope": "member", "required": true].merging(more) { $1 }
    }

    /// Notes read from a folder of the computer that collects them.
    static func folderNotes(on hosts: [String] = ["local"], _ more: Object = [:]) -> Object {
        kind("notes", "Notes", on: hosts, ["params": [folder()]].merging(more) { $1 })
    }

    /// A source: `id` is its kind and its account, as in "mail:maya".
    static func source(_ id: String, account: String = "local", on members: [String] = ["local"], _ more: Object = [:]) -> Object {
        [
            "id": id, "type": String(id.prefix { $0 != ":" }), "accountId": account, "enabled": true,
            "deviceId": members.first ?? "", "members": members, "resyncModes": ["in-place", "from-scratch"],
            "config": ["params": Object()],
        ].merging(more) { $1 }
    }

    /// What one device says about a source it collects, `ago` seconds after it last read all of it.
    static func report(
        _ source: String, _ state: String = "synced", on device: String = "local", ago: TimeInterval? = 300, _ more: Object = [:]
    )
        -> Object {
        var report: Object = ["sourceId": source, "deviceId": device, "state": state]
        if let ago { report["lastSyncAt"] = SourceRenderFixtures.stamp(ago) }
        return report.merging(more) { $1 }
    }

    /// What several devices say about a source they all collect.
    static func reports(_ source: String, _ state: String, ago: TimeInterval = 300, _ members: [Object]) -> Object {
        report(source, state, ago: ago, ["members": members])
    }

    static func recent(_ source: String, _ documents: [(title: String, ago: TimeInterval)]) -> PortalFixture.Reply {
        reply(["kind": "documents", "documents": documents.enumerated().map { index, document in
            [
                "id": "doc-\(index)", "sourceId": source, "externalId": "invented-\(index)", "title": document.title,
                "sourceCreatedAt": SourceRenderFixtures.stamp(document.ago),
            ]
        }])
    }

    /// Chats, one with files of three kinds and one with more of them than its row shows, and their pictures.
    static func recentChats(_ source: String) -> [String: PortalFixture.Reply] {
        func file(_ chat: String, _ index: Int, _ name: String, _ type: String, picture: Bool) -> Object {
            let id = "\(chat)-\(index)"
            return [
                "id": id, "externalId": "\(chat)/att/\(index)", "attachmentId": "\(index)", "title": name, "mimeType": type,
                "preview": picture ? [
                    "url": "/documents/\(id)/preview", "contentType": "image/png",
                    "width": Int(DrawnPicture.size.width), "height": Int(DrawnPicture.size.height),
                    "capturedAt": SourceRenderFixtures.stamp(0),
                ] : NSNull(),
            ]
        }
        func chat(_ id: String, _ title: String, ago: TimeInterval, files: [Object] = [], of count: Int? = nil) -> Object {
            [
                "id": id, "sourceId": source, "externalId": id, "title": title, "sourceCreatedAt": SourceRenderFixtures.stamp(ago + 7200),
                "latestAt": SourceRenderFixtures.stamp(ago), "attachments": files, "attachmentCount": count ?? files.count,
            ]
        }
        let supper = ["tables.jpg", "harbour.jpg", "Toast.m4a", "lake.jpg", "Menu.pdf", "walk.jpg", "late.jpg"].enumerated().map {
            file(
                "supper",
                $0,
                $1,
                $1.hasSuffix("jpg") ? "image/jpeg" : $1.hasSuffix("pdf") ? "application/pdf" : "audio/mp4",
                picture: $1.hasSuffix("jpg")
            )
        }
        let pictures = ["rowing-0", "supper-1", "supper-5"].map { ($0, DrawnPicture.harbour) }
            + ["rowing-1", "supper-0", "supper-3", "supper-6"].map { ($0, DrawnPicture.lake) }
        return Dictionary(uniqueKeysWithValues: pictures.map { ("GET /documents/\($0)/preview", .picture($1.png)) }).merging([
            "GET /sources/\(source)/recent": reply(["kind": "documents", "documents": [
                chat("rowing", "Rowing club", ago: 720, files: [
                    file("rowing", 0, "harbour-in-the-evening.jpg", "image/jpeg", picture: true),
                    file("rowing", 1, "lake.jpg", "image/jpeg", picture: true),
                    file("rowing", 2, "Saturday plan.pdf", "application/pdf", picture: false),
                ]),
                chat("jamie", "Jamie Lopez", ago: 5700),
                chat("supper", "Harvest supper", ago: 15600, files: supper, of: 30),
            ]]),
        ]) { $1 }
    }

    // MARK: Settings

    static let syncEvery: Object = [
        "name": "syncInterval", "kind": "string", "label": "Sync every", "owner": "omnesis", "change": "next-sync", "default": "12h",
        "maxLength": 12,
        "pattern": #"^(?=[^1-9]*[1-9])\d+(?:\.\d+)?\s*(s|m|h|d)$"#,
        "patternHint": #"Use a duration with a unit, such as "30m", "2h" or "1d""#,
    ]
    static let keepItems: Object = [
        "name": "maxAge", "kind": "string", "label": "Keep items from the last", "owner": "omnesis", "change": "resync",
        "placeholder": "1y", "maxLength": 12,
    ]

    /// Notes whose person chooses how deep to read, and the folder on each computer.
    static func deepNotes(on hosts: [String] = ["local"], _ more: Object = [:]) -> Object {
        folderNotes(on: hosts, [
            "params": [["name": "depth", "label": "Depth", "type": "string"], folder()], "settings": [["name": "depth", "kind": "number"]],
        ].merging(more) { $1 })
    }

    /// The source those notes are.
    static func deepSource(depth: String = "4", on members: [String] = ["local"], _ more: Object = [:]) -> Object {
        source("notes:local", on: members, [
            "config": ["params": ["depth": depth, "folder": "/Users/maya/Notes"]], "multiDeviceMode": "partitioned",
        ].merging(more) { $1 })
    }

    /// The settings Omnesis keeps for Notes, with each value and where it comes from.
    static func omnesisSettings(_ fields: [Object], _ values: [String: (value: Any, origin: String)]) -> Object {
        [
            "sourceId": "notes:local", "type": "notes", "accountId": "local", "revision": revision, "providerSettings": "declared",
            "fields": fields, "shared": values.mapValues { ["value": $0.value, "origin": $0.origin] }, "members": [Object](),
        ]
    }

    static let usualSettings = omnesisSettings(
        [syncEvery, keepItems], ["syncInterval": ("12h", "default"), "maxAge": ("1y", "all-sources")]
    )

    /// What a computer answers when asked whether it can read a source.
    static func access(
        _ status: String, to kind: String, source: String? = nil, on device: String = "local", needs: [Object] = [fullDiskAccess]
    )
        -> PortalFixture.Reply {
        var answer: Object = [
            "deviceId": device, "descriptorId": kind, "scopeDigest": String(repeating: "b", count: 64),
            "checkedAt": SourceRenderFixtures.stamp(5), "status": status, "target": "unverified", "requirements": needs,
        ]
        answer["sourceId"] = source
        return reply(answer)
    }

    static let fullDiskAccess: Object = [
        "id": "notes-database", "kind": "protected-files", "summary": "Read your notes", "scope": "Notes on this Mac", "blocking": true,
        "actions": [["kind": "open-system-settings", "category": "full-disk-access"], ["kind": "restart-collector"]],
    ]
}
