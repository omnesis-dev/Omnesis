// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Foundation
@testable import OmnesisDesktop
import XCTest

/// An invented library for the Sources pages: nine source types with their own icons, five
/// sources, one Mac, and a scripted library that answers the requests those pages make.
enum SourceRenderFixtures {
    /// Invented 64-pixel icons, drawn for these tests.
    static let icons: [String: String] = [
        "mail": "data:image/png;base64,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",
        "messages": "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAYAAACqaXHeAAALyklEQVR42uWbe4xdxX3HP7+ZOefeuw+vbUDhUQg4kNqYOrVjWtmtsUEFk4IRSbqmFaGvf5rUVE4aKZFoGxsk0pA+kkgVTfJnFUPipQgMGAMWeGNsqCHBTkV4hBAbMGCMDfu+95yZ+fWPc+9qMfbu3fXrms7VrFZXZ8/O7zu/5/c3IxxpKIKgAF/49S0rbCVZVOurLk7KyVI/kkcRMbTQUNXoKonJq3lvqau8PYzkT/3oE9984FBZDh1y6Bfdut5ezPN6q9wab3z1H64Sw2oNLLclZ0M1J1Q9YgQO/76TOASNii07bDkh1HwQyyMa+d66Wbc/ukbXmF8yV3pkZTgiAN3abXukJ3R3Y+1tX7/PtaXXopAPVEHwgBERo3o46E62CoBIoQlARHFJZxkE/HD2YPjGHdf39BAaMn4IgO713bZnZU/43M+//EflGe1fM9ZemfUNh+Ihsa223xPrAygaANKuNhtDeKz63tC3713w3c0NWUcBWPrEUtd7ea/v3vn3f+g60l4x1uSDVS8i7lQT/LBAqPqko+w0hugHs6U9v/vvTzZkFhRZs2WNBfjlGUOPu0q6JBuoZcZIeqoLPxaEGDVLO0upH8m2Xry//QqAW5fdGmz33G5757V3htNWz7+/1FW5stZXDcZIomjd0Z36U1FExPqqD6Wu8vlv6sCC7y++Y1333G4rKPK5X3x1SdqZ9mYDtVyUpBV93DHwkYU5CHnaWUqygWzpvfP+batD0PisXxuDU1UVHfMHfARBQJEYosbcr0W4Qj77s9XXmZK7L2ZeobWSm+MIRTSpk1jz17uoLEoqjpD5gPL/AwAh2IpzvuoXOdDF+XAuqmpPjOLLuP5FT8QaFJsP5wK62JmyuyyM5HCccnup/zQiCILXgNd4xGcT44q0lkjU4waGCdUcW0kuc/lwVhQ2x/ifGTEIkEePogyFKkED01wHna6tCE11eBoeOqqyPztIRClJQmpSjAhOLEHjMdeOfDiLDjB6DIU3YlBVBv0wXgOnp9MpmYQ/PfszBA3M6/wkszsu+AAAjeE1sOmdJ8k18NLgbn4x8DJePfuzfjpdO6lJiMcWCOOO7mXSqEUxdQsa8MMIwuIZn+J3pl3EVacvomxTyqbU1BtXnr189PfBMMzLg3v4Wd8LPHFgB2+M7KPdVkjtWCCOrjKVP356lR6tkTtxDPghBGHh9Iv5k7Ou5NLpcz/wWEOFDYLIkd1grPsHK/YD3w/4ITbs62XD21t4s7qfaa4dK4ZwBH/S9PI/8/Tf6hQ9KSIFy3Awe58lMxew8pzlo4IrSlTFiDTh+48cEVSLVLYByIAfYsPbW7hr78MM+mG6kg58DFNOXeXq7V/Sqdp6Hj2JcdxwznJuOvfaOu1SLNoc46BSABpHgXiu70V+9PpD7Hjvf5medhYgTEWOqSzEIOTREzWy5re/yJ+fu2J0gYIcc+EbGmTFonVnOb9rNv96yVdZevpCDtT6cGKn5BxdnKQNGQw1zVFVvjV3NZfOuIRcPYm4E1JBCdTDYsCI4bbZq0CVzfv/h5lpF0Enpwmu2QjYkC2iOCy3zV3FpTMuIWgohD/Bw9Z3XARum7MKgCcP7KRiSwSNTccGo1p3NONMtHBoFsu7tYN84dxr+L36zh/qrU9sSl/4HCOGf5r9RdptmVrIEC2SqmZkM8rEn1i3+34/wJLTPs3nz7kSrwF3EoUfa5JBI6lJ+MfZf1PPPIvchCZkMxphokksEA0x8tfnf5aKLSH1TysMKwbVyKKZ87h0xiX054MYDDHqhLIZmkBAgMF8mCvO+H3mdV1UD0etVTk39vsvP34dFZMWYVGZUDbXTAywCENhhIs6zkNRWpE4aFSbc6bNIpWUasxGw+b4JlR3cuPNPHqmu07mTJtVj8etyRhGLUroeV2fLJxhwxeMM83EEQDyGJjm2lk4Y+6U09oTEREiSskkLJg+h5FQRZQJo0BzeYCC18iIr9KRtLU84zUcqqAyutHjJ0LECbFtPGNPEc7UiqkH78hE8rlmMmEFYoxkMadCucWpb6UWcmg4ep0oE5wwCYqkON4a3s8Db/aO1vatKLgTSzXUeGDvFtpsBa9hwkSoOQ2QIhEayIdbXv2z6BnxtSJNjhPXh2asrRxpevV0uAr3v/HEaJalLdY7ajBO//3aY+yrHsCJJTYhm2kiDSCqkkrCnsG3uOe1zRiRljKDgjEy1ELG3bs3UbFlQozNpDjNVYOqio+BrqSDH/7qHna999JoTd4quy8I39h1J/tGDpDiCtK0mWqwKZi0TkdhGMiH+I8X7y7YHzHEk2wKjap02zvP8fDerbTbcrExTcpl6sXehJN6k6Mr6eTJ/c/xlWf/pSBGgUg8qcJv37+Tm5/5Zyq2XITsSUynMTZpZ8UhpDzkzEimsXHvVkD5zsKvYer09IlKlBrEa7HzO1m143YsBhEhxDCpToGbVFOo/mwWPKenM3jo9a2gwu3z/+6EpMiKEjTixCIi9L79LKufuQODwRlHiLGukZOoIRY8cMOkjFjGYGHFMOKrtCUV7ljwFZadufC4aMKhlHhfPsjanXeyae822mwZUw95U+kRucn2BccenwkaqNgS/dlgU3nB4fqBh3umqGILHtIZO0qJ9+eD3P3qw9z9m4fZN3KAdldB6+uY7M6PAjAVJ65jStBqzDiv7SyWnblwlJg4Uq3e6Bf4ccJng2cUEUz9VQdrffTsfoy7Xn2I14f20ZG00e4qBfHJ0XUHJ90XGDsScbyfDXLTrBWoKoH4IaK0CJdFs2TIj9DuKuOSqUN+BEXZdfAlnnn3eX7V9xpP799FXzZIxZWYmU4jaPxAJ+hoAvFREfpePZ2ujSUfm19vi8fDOiyA3ree5cs7vs2iMz7FvJkXjTLNY0cePffs3kwecwbzYd7L+qm4MmVboivtIKqOqz1TIlLm3fv5KQEoIuQx58zKGTx69Q/qNXhh42PV/al3dvHDF+9h+zs7SYwjiznVkB2R1elI2gqbNwYnRUY3mmcch5xryucDrBj6aoP8xYXXIYCPobB/KRqn/fkg6155iO+/2EN/NkhX2omitFlHh2sbN61tOME85se93eY0TgWA4qxPh2tnyZmfHk1AnEkAePzNHXx9x3fYVz1AV9JBV9pJGLVZIUwGdD3eAExJ/MJez6ycxsLT5yIIJZuwfd8ufvDCera9sxMnlpmlLkIMh7SuW6uMdqoxTvaApDOWt4ff56YLV5AYx3tZP3e9spH/fOEn9GdDhbqrkgff4vSJRiepNbHa/AkLQaj6Gud3nM2K85ay9e2fc/O2b/Ju7f1C3ZOx6t7S5CGmbI3z1fynJnGXaR6a0gQRGPY1/uBj8/mvlzfw419vouxKRW8+Brx6Wv+otUZJrPHV/KcOZbuUzJKQ+SCiEwIQInS4Cpv3Pl10jOrePQ9jPXZrH7VWJbiSETK2O6I8FUY8qFpVacoDhhhps2XEHUKNRU6RoTaMeIjylABcuO6ax117siwM+yAytfrglBgCqnjb5qwfyre8cuNDVzgUkZ/oWhV6VYrq4iMrv9Y7ZoKI1bUoYpnbbQ/ecP/u6dfMWmg70jmx6oOIGP3obT4aY7AdqQv92YOv3LjxWzSuzCxdu9SyDN54q/1xU7JL/JCvX5rSj4jwQoyauXaXxlrY+ltnDV3BFuhd2xtM40pp7+W9XvN4SwwaTZtLY1SPNk2utuxEIUb1ps2lMWjUPN7Se3mvryOjFmBP757Yvb7bbrtxw57Oqy/YbkrmLFO2F8WaD6iqCOaUvDgZNaiq2s7EadTH/ED+pd1/9ciW7vXdduPNGwMfyljWd1tW9gS6sR+/bvl9puSuBYgjHmhcncXQoldn615+lPE2lYLuiDX/4J4Nj1xPD2FUxkM4zg+C8HyPcivx/LuvvgpjVqvX5ZIaq1lE89C4pNtiW16sSRKLpAbNYhAnjxDj93b/2aZHWYNhbreMFZ5x93HMlfML1l29QlO3KAxli01ql8bMR2mxG2Za3AQzMQu9tj3dLpl/6jc3bprw+vz/AQIYY4a7cVYNAAAAAElFTkSuQmCC",
        "notes": "data:image/png;base64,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",
        "calendar": "data:image/png;base64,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",
        "files": "data:image/png;base64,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",
        "health": "data:image/png;base64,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",
        "bookmarks": "data:image/png;base64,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",
        "tasks": "data:image/png;base64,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",
    ]

    static let fullDiskAccess = #"[{"id":"messages-database","kind":"protected-files","summary":"Read your messages","scope":"Messages on this Mac","blocking":true,"actions":[{"kind":"open-system-settings","category":"full-disk-access"},{"kind":"restart-collector"}]}]"#

    static func descriptorsJSON() -> String {
        func entry(_ id: String, _ name: String, _ description: String, _ extra: String, auth: Bool = false) -> String {
            let icon = icons[id] ?? ""
            return #"{"id":"\#(id)","name":"\#(name)","description":"\#(description)","hasAuthFlow":\#(auth),"hasDiscover":false,"devices":[{"id":"local","name":"Maya’s MacBook Pro"}],"icon":{"imageDataUri":"\#(icon)"}\#(extra)}"#
        }
        return "[" + [
            entry(
                "mail",
                "Mail",
                "Email from your mail accounts",
                #","provider":{"id":"example-mail","name":"Example Mail"},"unitName":"emails","catalogRank":1,"params":[{"name":"folders","label":"Folders to collect","type":"string","placeholder":"Inbox, Sent"}]"#,
                auth: true
            ),
            entry(
                "messages",
                "Messages",
                "Texts and chats on this Mac",
                #","unitName":"messages","catalogRank":2,"permissionRequirements":\#(fullDiskAccess)"#
            ),
            entry("notes", "Notes", "Notes on this Mac", #","unitName":"notes","catalogRank":3"#),
            entry(
                "calendar",
                "Calendar",
                "Events from your calendars",
                #","provider":{"id":"example-calendar","name":"Example Calendar"},"unitName":"events","catalogRank":4"#,
                auth: true
            ),
            entry("files", "Files", "Documents in a folder you choose", #","unitName":"files","catalogRank":5"#),
            entry(
                "health",
                "Health",
                "Activity and sleep from your phone",
                #","pushBased":true,"setupGuide":"phone-app","unitName":"days""#
            ),
            entry("bookmarks", "Bookmarks", "Pages you saved to read later", #","experimental":true"#),
            entry(
                "tasks",
                "Tasks",
                "To-dos from your task lists",
                #","provider":{"id":"example-tasks","name":"Example Tasks"},"unitName":"tasks","catalogRank":6"#,
                auth: true
            ),
            entry(
                "web",
                "Web Pages",
                "Pages you read in your browser",
                #","pushBased":true,"catalogRank":7,"unitName":"pages","setupGuide":"browser-extension","setupGuideContent":\#(browserGuide)"#
            ),
        ].joined(separator: ",") + "]"
    }

    /// The browser extension's guide as its descriptor declares it, with an invented store address.
    static let browserGuide = #"{"version":1,"title":"Install the browser extension","paragraphs":["Install the extension in your browser, then pair it with this library."],"links":[{"label":"Install browser extension","url":"https://store.example.com/omnesis-capture"}],"note":"The extension uses its own limited access.","pairing":{"deviceKind":"browser","label":"Already installed? Pair it"}}"#

    static func source(_ id: String, _ type: String, account: String, enabled: Bool = true, config: String = #"{"params":{}}"#) -> String {
        #"{"id":"\#(id)","type":"\#(type)","accountId":"\#(account)","enabled":\#(enabled),"deviceId":"local","members":["local"],"resyncModes":["in-place","from-scratch"],"config":\#(config)}"#
    }

    static let sourcesJSON = "[" + [
        source("mail:maya", "mail", account: "maya.reeves@example.com", config: #"{"params":{"folders":"Inbox, Sent"}}"#),
        source("messages:local", "messages", account: "local"),
        source("notes:local", "notes", account: "local"),
        source("calendar:maya", "calendar", account: "maya.reeves@example.com"),
        #"""
        {"id":"files:projects","type":"files","accountId":"folder-0001","account":{"id":"folder-0001","label":"Project archive"},
         "enabled":false,"deviceId":"local","members":["local"],"resyncModes":["in-place","from-scratch"],"config":{"params":{}}}
        """#,
    ].joined(separator: ",") + "]"

    static let devicesJSON = #"[{"id":"local","name":"Maya’s MacBook Pro","kind":"collector","online":true}]"#

    static func stamp(_ secondsAgo: TimeInterval) -> String {
        ISO8601DateFormatter().string(from: Date().addingTimeInterval(-secondsAgo))
    }

    static func health(messagesNeedAccess: Bool) throws -> [DesktopSourceHealth] {
        let messages = messagesNeedAccess
            ? #"{"sourceId":"messages:local","deviceId":"local","state":"permission-degraded","lastSyncAt":"\#(stamp(86400))"}"#
            : #"{"sourceId":"messages:local","deviceId":"local","state":"synced","lastSyncAt":"\#(stamp(600))"}"#
        let rows = [
            #"{"sourceId":"mail:maya","deviceId":"local","state":"syncing","lastSyncAt":"\#(stamp(3600))","progress":{"percentComplete":42,"message":"Reading messages from 2024"}}"#,
            messages,
            #"{"sourceId":"notes:local","deviceId":"local","state":"synced","lastSyncAt":"\#(stamp(120))"}"#,
            #"{"sourceId":"calendar:maya","deviceId":"local","state":"synced","lastSyncAt":"\#(stamp(2700))"}"#,
            #"{"sourceId":"files:projects","deviceId":"local","state":"synced","lastSyncAt":"\#(stamp(5 * 86400))"}"#,
        ]
        return try rows.map { try JSONDecoder().decode(DesktopSourceHealth.self, from: Data($0.utf8)) }
    }

    static let counts = DesktopSourceCounts(
        documents: 74977,
        items: ["mail:maya": 18204, "messages:local": 52310, "notes:local": 412, "calendar:maya": 2964, "files:projects": 1087],
        latestActivity: ["mail:maya": Date().addingTimeInterval(-1800), "notes:local": Date().addingTimeInterval(-7200)],
        indexed: ["mail:maya": 87, "messages:local": 100, "notes:local": 100, "calendar:maya": 100]
    )

    static let recentJSON = #"{"kind":"documents","documents":["# + [
        ("Q4 budget review", 1800), ("Your marathon entry is confirmed", 7200), ("Invoice from Studio Northstar", 26000),
        ("Dinner on Friday?", 90000), ("Riverside Estate visit notes", 180_000),
    ].enumerated().map { index, item in
        #"{"id":"doc-\#(index)","sourceId":"mail:maya","externalId":"invented-\#(index)","title":"\#(item.0)","sourceCreatedAt":"\#(stamp(TimeInterval(item.1)))"}"#
    }.joined(separator: ",") + "]}"

    static func permission(_ status: String) -> String {
        let digest = String(repeating: "b", count: 64)
        return #"{"deviceId":"local","descriptorId":"messages","sourceId":"messages:local","scopeDigest":"\#(digest)","checkedAt":"\#(stamp(5))","status":"\#(status)","target":"unverified","publicationGuard":null,"requirements":\#(fullDiskAccess)}"#
    }

    /// A library on a private host name that answers every request the Sources pages make.
    static func library(
        permission: String = "denied",
        sources: String = sourcesJSON,
        devices: String = devicesJSON,
        sourceMeta: String = "{}",
        routes: [String: String] = [:]
    ) throws -> (api: DesktopAPI, close: () -> Void) {
        let host = "sources-render-\(UUID().uuidString.lowercased()).example.com"
        let sources = sources, devices = devices, descriptors = descriptorsJSON(), recent = recentJSON
        let access = Self.permission(permission)
        let mailSource = source("mail:maya", "mail", account: "maya.reeves@example.com", config: #"{"params":{"folders":"Inbox, Sent"}}"#)
        let revision = String(repeating: "a", count: 64)
        let mail = #"{"source":\#(mailSource),"revision":"\#(revision)"}"#
        let mailSettings = #"{"sourceId":"mail:maya","type":"mail","accountId":"maya.reeves@example.com","revision":"r1","fields":["#
            + #"{"name":"syncInterval","kind":"string","label":"Sync every","owner":"omnesis","change":"next-sync","default":"12h"}],"#
            + #""shared":{"syncInterval":{"value":"12h","origin":"default"}}}"#
        SourceRenderLibrary.register(host) { request in
            let path = request.url?.path ?? ""
            if let reply = routes[path] { return reply }
            switch path {
            case "/admin/sources": return #"{"items":\#(sources),"pendingRemovals":[]}"#
            case "/admin/devices": return #"{"items":\#(devices)}"#
            case "/admin/source-descriptors": return #"{"items":\#(descriptors)}"#
            case "/admin/sources/descriptors": return #"{"deviceId":"local","items":\#(descriptors)}"#
            case "/admin/sources/permissions": return access
            case "/admin/sources/mail:maya", "/admin/sources/mail:maya/members/local": return mail
            case "/admin/sources/mail:maya/settings": return mailSettings
            case "/sources/mail:maya/recent": return recent
            case "/portal/source-meta.json": return sourceMeta
            default: return path.hasPrefix("/sources/") ? #"{"kind":"empty"}"# : "{}"
            }
        }
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [SourceRenderLibrary.self]
        let session = URLSession(configuration: config)
        let connection = try JSONDecoder().decode(DesktopConnection.self, from: Data(
            #"{"url":"https://\#(host)","token":"invented-token","collectorDeviceId":"local"}"#.utf8
        ))
        let api = try DesktopAPI(connection: connection, sessionOverride: session)
        return (api, {
            session.invalidateAndCancel()
            SourceRenderLibrary.unregister(host)
        })
    }
}

/// Serves `SourceRenderFixtures.library` requests from memory.
final class SourceRenderLibrary: URLProtocol, @unchecked Sendable {
    private static let lock = NSLock()
    private static var handlers: [String: @Sendable (URLRequest) -> String] = [:]
    private static var log: [String: [(path: String, authorization: String?)]] = [:]

    static func register(_ host: String, _ handler: @escaping @Sendable (URLRequest) -> String) {
        lock.withLock { handlers[host] = handler }
    }

    static func unregister(_ host: String) {
        lock.withLock {
            handlers[host] = nil
            log[host] = nil
        }
    }

    override class func canInit(with request: URLRequest) -> Bool {
        true
    }

    override class func canonicalRequest(for request: URLRequest) -> URLRequest {
        request
    }

    /// Every request each host received: its path and the credentials it carried.
    static func received(_ host: String) -> [(path: String, authorization: String?)] {
        lock.withLock { log[host] ?? [] }
    }

    override func startLoading() {
        let host = request.url?.host ?? ""
        let handler = Self.lock.withLock {
            Self.log[host, default: []].append((request.url?.path ?? "", request.value(forHTTPHeaderField: "Authorization")))
            return Self.handlers[host]
        }
        guard let handler, let url = request.url,
              let response = HTTPURLResponse(
                  url: url,
                  statusCode: 200,
                  httpVersion: "HTTP/1.1",
                  headerFields: ["Content-Type": "application/json"]
              )
        else {
            client?.urlProtocol(self, didFailWithError: URLError(.cannotConnectToHost))
            return
        }
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(handler(request).utf8))
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}
