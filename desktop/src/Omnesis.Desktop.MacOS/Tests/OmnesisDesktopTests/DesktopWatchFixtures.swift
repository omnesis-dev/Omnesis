// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
@testable import Omnesis
@testable import OmnesisDesktop

/// Maya Reeves's invented watches, as a library lists and details them.
enum DesktopWatchFixtures {
    static let root = "/admin/watch/watches"
    static let path = root + "/w1"

    static var features: DesktopApprovalFeatures {
        let on = GatewayCapabilityRange(min: 1, max: 1)
        return DesktopApprovalFeatures(watches: true, capabilities: GatewayCapabilities(
            ownerActions: on, watchInstructionsDecide: on, watchTaskConfirm: on, watchOwnerPause: on
        ))
    }

    static let keeper = #""disclosure":{"authoredBy":"integration","subscriptionId":"s1","status":"active","integrationName":"Desk helper","#
        + #""externalAgent":{"displayName":"Desk helper","clientName":"claude-code","source":"principal"},"#
        + #""condition":"A message says the ferry times changed"}"#

    static func row(
        _ id: String = "w1", _ label: String = "Ferry times change", status: String = "active", matches: Int = 2,
        more: String = "," + keeper
    )
        -> String {
        #"""
        {"id":"\#(id)","name":"\#(id)-name","label":"\#(label)","status":"\#(status)","firings":\#(matches),"note":null,
         "request":"Tell me when the ferry timetable changes"\#(more)}
        """#
    }

    static func list(_ rows: String...) -> PortalFixture.Reply {
        .json(#"{"watches":[\#(rows.joined(separator: ","))]}"#)
    }

    /// One watch as its page reads it: named and explained only in its definition.
    static func detail(status: String = "active", delivery: String = route(), more: String = "," + keeper) -> PortalFixture.Reply {
        .json(#"""
        {"watch":{"id":"w1","name":"w1-name","status":"\#(status)","dsl":{"watch":{"nl_query":"Tell me when the ferry timetable changes",
          "delivery":{"kind":"agent-wake","label":"Ferry times change"}}},"delivery":\#(delivery)\#(more)}}
        """#)
    }

    /// A watch that stopped because one of its sources changed.
    static func drifted(validates: Bool = true) -> PortalFixture.Reply {
        detail(
            status: "paused",
            more: #","stoppedCause":"drifted","drift":{"validates":\#(validates),"changedEntries":["#
                + #"{"kind":"source","name":"Example Calendar","label":"Example Calendar changed.","added":["attachment"],"removed":[]}]},"#
                + keeper
        )
    }

    /// A watch of the owner's own, which only notifies.
    static func own(notifies: Bool) -> PortalFixture.Reply {
        let kind = notifies ? "\"omnesis-notify\"" : "null"
        return .json(#"""
        {"watch":{"id":"w1","name":"w1-name","status":"active","disclosure":null,"delivery":null,
          "dsl":{"watch":{"nl_query":"Tell me when the ferry timetable changes",
            "delivery":{"kind":\#(kind),"label":"Ferry times change"}}}}}
        """#)
    }

    static func route(_ route: String = #"{"kind":"poll"}"#, hook: String = "null") -> String {
        #"{"route":\#(route),"hook":\#(hook),"grantId":"c1"}"#
    }

    static func task(_ trigger: String = "t1") -> String {
        #"""
        {"id":"h1","format":"claude_task","host":"tasks.example.com","url":"https://tasks.example.com/t1","triggerId":"\#(trigger)",
         "awaitingOwner":true,"askGrantId":"c1"}
        """#
    }

    static let webhook = #"{"id":"h2","format":"signed","host":"hooks.example.com","url":"https://hooks.example.com/ferry"}"#

    static func hook(_ hook: String = "null") -> PortalFixture.Reply {
        .json(#"{"hook":\#(hook),"askConnections":[{"grantId":"c1","name":"Desk helper"},{"grantId":"c2","name":"Shell helper"}]}"#)
    }

    static let instructions = PortalFixture.Reply.json(
        #"{"instructions":"Say which crossing changed.","prefer":"same_conversation","change":null}"#
    )

    static func firings(_ rows: String...) -> PortalFixture.Reply {
        .json(#"{"firings":[\#(rows.joined(separator: ","))]}"#)
    }

    static func firing(_ seq: Int, at: Date, documents: [(id: String, title: String)] = [], delivery: String? = nil) -> String {
        let read = documents.map { #"{"id":"\#($0.id)","title":"\#($0.title)","sourceId":"mail:maya"}"# }.joined(separator: ",")
        let sent = delivery.map { #","delivery":\#($0)"# } ?? ""
        return #"{"seq":\#(seq),"firedAt":"\#(at.ISO8601Format())","documents":[\#(read)]\#(sent)}"#
    }

    static func received(_ state: String, _ more: String = "") -> String {
        #"{"kind":"agent-wake","delivered":1,"received":{"state":"\#(state)"\#(more)}}"#
    }
}
