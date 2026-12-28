// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

// Each wire shape sits inside the one thing that reads it.
// swiftlint:disable nesting

/// What a sign-in asks of the person right now, in the source's own words.
struct SignInChallenge: Decodable, Equatable {
    var kind: String
    var title: String
    var instructions: String?
    var url: String?
    /// Where the browser ends up: `loopback` is the collector's own machine,
    /// `gateway` the gateway's callback, `elsewhere` the provider's page.
    /// `page` a sign-in page that passes the sign-in on.
    var via: String?
    /// The return address of that sign-in page.
    var page: String?
    /// What to leave out to have the sign-in end another way, when it can.
    /// Only the gateway knows what the entries mean.
    var otherWay: [String]?
    /// Every way the sign-in could come back, when there are several.
    var ways: [ReturnWay] = []
    /// The gateway lets this sign-in come back to the device that opens it.
    /// Without it the page opens in the phone's browser and nothing listens.
    var catchable = false
    var data: String?
    var pattern: String?
    var patternHint: String?
    var fields: [SourceFormField] = []
    var prefill: [String: String] = [:]
    var renderer: String?
    var payload: [String: String] = [:]

    init(kind: String, title: String) {
        self.kind = kind
        self.title = title
    }

    private enum CodingKeys: String, CodingKey {
        case kind, title, instructions, url, via, page, otherWay, ways, catchable, data, pattern, patternHint, fields
        case prefill, renderer, payload
    }

    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        kind = try values.decode(String.self, forKey: .kind)
        title = values.readable(String.self, .title) ?? ""
        instructions = values.readable(String.self, .instructions)
        url = values.readable(String.self, .url)
        via = values.readable(String.self, .via)
        page = values.readable(String.self, .page)
        otherWay = values.readable([String].self, .otherWay).flatMap { $0.isEmpty ? nil : $0 }
        ways = values.readableList(ReturnWay.self, .ways)
        catchable = values.readable(Bool.self, .catchable) ?? false
        data = values.readable(String.self, .data)
        pattern = values.readable(String.self, .pattern)
        patternHint = values.readable(String.self, .patternHint)
        fields = values.readableList(SourceFormField.self, .fields)
        prefill = values.readable([String: String].self, .prefill) ?? [:]
        renderer = values.readable(String.self, .renderer)
        payload = values.readable([String: String].self, .payload) ?? [:]
    }
}

/// A running sign-in as the gateway keeps it, from `GET /admin/auth-flows/:id`.
///
/// The app reads the whole record instead of following events, so a sign-in
/// looks the same after the app was in the background as if it never left.
struct SignInRecord: Decodable, Equatable {
    struct Widget: Decodable, Equatable {
        var kind: String
        var payload: [String: String]
    }

    struct Pending: Decodable, Equatable {
        var id: String
        var challenge: SignInChallenge
        var expectsAnswer: Bool

        init(id: String, challenge: SignInChallenge, expectsAnswer: Bool = true) {
            self.id = id
            self.challenge = challenge
            self.expectsAnswer = expectsAnswer
        }

        private enum CodingKeys: String, CodingKey { case id, challenge, expectsAnswer }

        init(from decoder: Decoder) throws {
            let values = try decoder.container(keyedBy: CodingKeys.self)
            id = try values.decode(String.self, forKey: .id)
            challenge = try values.decode(SignInChallenge.self, forKey: .challenge)
            expectsAnswer = values.readable(Bool.self, .expectsAnswer) ?? true
        }
    }

    struct Notice: Decodable, Equatable {
        var title: String
        var detail: String?
    }

    struct Failure: Decodable, Equatable {
        var code: String?
        var fileKey: String?
        var remedy: String?
        var retryAfterMs: Double?
    }

    private struct AccountState: Decodable {
        let expiresAt: String?
    }

    var state = "starting"
    var authUrl: String?
    var qrData: String?
    var message: String?
    var widget: Widget?
    var pendingChallenge: Pending?
    var errorMessage: String?
    var errorDetail: Failure?
    /// Every account the finished sign-in covers.
    var accountIds: [String] = []
    var accessEndsAt: String?
    var notices: [Notice] = []

    init(state: String) {
        self.state = state
    }

    private enum CodingKeys: String, CodingKey {
        case state, authUrl, qrData, message, widget, pendingChallenge, errorMessage, errorDetail
        case resolvedAccountId, resolvedAccountIds, resolvedAccountStates, resolvedNotices
    }

    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        state = try values.decode(String.self, forKey: .state)
        authUrl = values.readable(String.self, .authUrl)
        qrData = values.readable(String.self, .qrData)
        message = values.readable(String.self, .message)
        widget = values.readable(Widget.self, .widget)
        pendingChallenge = values.readable(Pending.self, .pendingChallenge)
        errorMessage = values.readable(String.self, .errorMessage)
        errorDetail = values.readable(Failure.self, .errorDetail)
        let listed = values.readable([String].self, .resolvedAccountIds) ?? []
        let single = values.readable(String.self, .resolvedAccountId)
        var seen = Set<String>()
        accountIds = (listed.isEmpty ? [single].compactMap { $0 } : listed)
            .filter { !$0.isEmpty && seen.insert($0).inserted }
        if let first = accountIds.first {
            accessEndsAt = values.readable([String: AccountState].self, .resolvedAccountStates)?[first]?.expiresAt
        }
        notices = values.readableList(Notice.self, .resolvedNotices)
    }

    var isOver: Bool {
        state == "completed" || state == "error"
    }
}

/// What the sign-in screen shows for a record.
enum SignInStep: Equatable {
    /// A page to open in a browser.
    struct Page: Equatable {
        var url: String
        var title: String?
        var instructions: String?
        /// Whether the address of the last page, or its code, can be pasted back.
        var acceptsPaste: Bool
        /// The last page loads only on the machine that runs the collector.
        var finishesOnCollector: Bool
        /// How the sign-in comes back by itself when it is opened on this phone.
        var route: SignInRoute?
        /// What to start over without, to have the sign-in end another way.
        var otherWay: [String]?
        /// Every way the sign-in could come back; empty when nobody listed them.
        var ways: [ReturnWay] = []
    }

    struct Code: Equatable {
        var data: String
        var title: String?
        var instructions: String?
    }

    struct Question: Equatable, Identifiable {
        var id: String
        var challenge: SignInChallenge
    }

    struct Widget: Equatable {
        var kind: String
        var payload: [String: String]
        var title: String?
        var instructions: String?
    }

    case starting
    /// Nothing to do; the provider's own words when it sent any.
    case waiting(String?)
    /// An answer went through and the sign-in is being completed.
    case finishing(String?)
    case page(Page)
    case scan(Code)
    case code(Question)
    case fields(Question)
    case widget(Widget)
    /// A step of a kind this app cannot draw.
    case unsupported(title: String, instructions: String?)

    /// The step for `record`. `acceptsAuthCode` is the source's own word on
    /// pasted codes, which a page from an older collector does not carry.
    /// `hasStartedOver` says that this sign-in took another way than its first.
    init(_ record: SignInRecord, acceptsAuthCode: Bool, hasStartedOver: Bool = false) {
        if let pending = record.pendingChallenge, record.state != "completing" {
            self = Self(pending, hasStartedOver: hasStartedOver)
        } else if record.state == "completing" {
            self = .finishing(record.message)
        } else if let widget = record.widget {
            self = .widget(Widget(kind: widget.kind, payload: widget.payload))
        } else if let data = record.qrData, !data.isEmpty {
            self = .scan(Code(data: data))
        } else if let url = record.authUrl, !url.isEmpty {
            self = .page(Page(
                url: url,
                acceptsPaste: acceptsAuthCode,
                finishesOnCollector: SignInAddress.returnsToLoopback(url)
            ))
        } else if record.message == nil, record.state == "starting" {
            self = .starting
        } else {
            self = .waiting(record.message)
        }
    }

    /// How the page shown comes back by itself, if one is shown and it does.
    var route: SignInRoute? {
        guard case .page(let page) = self else { return nil }
        return page.route
    }

    private init(_ pending: SignInRecord.Pending, hasStartedOver: Bool) {
        let challenge = pending.challenge
        let title = challenge.title.isEmpty ? nil : challenge.title
        let question = Question(id: pending.id, challenge: challenge)
        switch (challenge.kind, challenge.url, challenge.data) {
        case ("redirect", let url?, _):
            self = .page(Page(
                url: url,
                title: title,
                instructions: challenge.instructions,
                acceptsPaste: pending.expectsAnswer,
                finishesOnCollector: challenge.via == "loopback",
                route: SignInRoute(pending, url: url, hasStartedOver: hasStartedOver),
                otherWay: challenge.otherWay,
                ways: challenge.ways
            ))
        case ("qr", _, let data?):
            self = .scan(Code(data: data, title: title, instructions: challenge.instructions))
        case ("code", _, _):
            self = .code(question)
        case ("fields", _, _):
            self = .fields(question)
        case ("widget", _, _) where challenge.renderer != nil:
            self = .widget(Widget(
                kind: challenge.renderer ?? "",
                payload: challenge.payload,
                title: title,
                instructions: challenge.instructions
            ))
        case ("wait", _, _):
            self = .waiting(title)
        default:
            self = .unsupported(title: challenge.title, instructions: challenge.instructions)
        }
    }
}

extension SignInRoute {
    /// A sign-in that ends on the gateway and has no other way opens in the
    /// phone's browser, like any page that brings nothing back to the app.
    fileprivate init?(_ pending: SignInRecord.Pending, url: String, hasStartedOver: Bool) {
        let challenge = pending.challenge
        guard challenge.catchable else { return nil }
        switch (challenge.via, challenge.page) {
        case ("loopback", _) where pending.expectsAnswer:
            self.init(authorizationUrl: url)
        case ("page", let page?) where pending.expectsAnswer:
            self.init(page: page, authorizationUrl: url)
        case ("gateway", _) where hasStartedOver || challenge.otherWay != nil:
            guard SignInAddress.isWebPage(url), let address = URL(string: url) else { return nil }
            self = .endsOnGateway(url: address)
        default:
            return nil
        }
    }
}

// swiftlint:enable nesting
