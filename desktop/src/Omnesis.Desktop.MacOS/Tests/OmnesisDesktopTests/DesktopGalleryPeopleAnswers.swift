// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
@testable import OmnesisDesktop

/// The people of the pictured library, all invented, as it answers for them.
enum DesktopGalleryPeopleAnswers {
    typealias Answers = DesktopGalleryLibrary.Answers
    typealias Reply = PortalFixture.Reply

    static let refused = Reply.status(500, #"{"error":"unavailable"}"#)

    static func page(_ items: [String], next: String? = nil, extra: String = "") -> Reply {
        let more = next.map { #""hasMore":true,"nextCursor":"\#($0)""# } ?? #""hasMore":false"#
        return .json(#"{"items":[\#(items.joined(separator: ","))],"pageInfo":{"limit":60,\#(more)}\#(extra)}"#)
    }

    // MARK: The list

    static func person(_ id: String, _ name: String, documents: Int, me: Bool = false) -> String {
        #"""
        {"id":"\#(id)","canonicalName":"\#(name)","source":"extracted","isSelf":\#(me),"aliasCount":2,"documentCount":\#(documents),
         "lastSeen":"\#(SourceRenderFixtures.stamp(23 * 86400))","sourceIds":["mail:maya","calendar:maya"]}
        """#
    }

    static let maya = person("p1", "Maya Reeves", documents: 1)
    static let jamie = person("p2", "Jamie Lopez", documents: 1200)
    static let david = person("p3", "David Lin", documents: 48, me: true)

    static func stats(people: Int = 3, owner: Bool = true, duplicates: Int = 0) -> Reply {
        .json(#"""
        {"totalPeople":\#(people),"totalAliases":7,"totalLinks":1249,"selfDetected":\#(owner),"pendingMergeCandidates":\#(
            duplicates
        ),"mergeRules":2}
        """#)
    }

    static let people: Answers = ["GET /people": page([maya, jamie, david]), "GET /people/stats": stats()]

    /// The library before it knows whose it is, suggesting `address`.
    static func ownerless(suggesting address: String?) -> Answers {
        [
            "GET /people": page([maya, jamie]), "GET /people/stats": stats(owner: false),
            "GET /admin/self/candidate": .json(#"{"candidate":\#(address.map { #"{"email":"\#($0)"}"# } ?? "null")}"#),
            "PUT /admin/self": .json(#"{"personId":"p1","self":{"name":"Maya Reeves","emails":["maya@example.com"],"phones":[]}}"#),
        ]
    }

    // MARK: One person

    static let addresses = """
    {"id":"a1","alias":"Maya Reeves","aliasType":"name","sourceId":"calendar:maya"},
    {"id":"a2","alias":"maya@example.com","aliasType":"email","sourceId":"mail:maya"}
    """

    private static let merged =
        #"""
        ,"mergedFrom":[{"id":"p9","canonicalName":"M. Reeves","aliases":[],"inboundCount":3,"outboundCount":1,
         "appliedAt":"2026-03-01T09:00:00Z","sourceIds":["mail:maya"]}]
        """#

    static func record(me: Bool = false, aliases: String = addresses, merges: String = merged) -> Reply {
        .json(#"""
        {"id":"p1","canonicalName":"Maya Reeves","source":"extracted","isSelf":\#(me),"firstSeen":"2023-05-01T09:00:00Z",
         "lastSeen":"\#(SourceRenderFixtures.stamp(23 * 86400))","aliases":[\#(aliases)]\#(merges)}
        """#)
    }

    static func rules(kind: String = "user") -> Reply {
        .json(#"""
        {"rules":[{"id":"r1","kind":"\#(kind)","sideA":{"aliasType":"email","alias":"maya@example.com"},
          "sideB":{"aliasType":"name","alias":"Maya Reeves"},"winnerSide":"a","reason":"Same address","createdAt":"2026-03-01T09:00:00Z"}]}
        """#)
    }

    /// Everything Maya Reeves's page asks for.
    static let profile: Answers = people.merging([
        "GET /people/p1": record(),
        "GET /people/p1/annotations": .json(#"{"annotations":[],"pageInfo":{"hasMore":false,"limit":20}}"#),
        "GET /people/p1/merge-rules": rules(),
        "GET /people/p1/documents": page([#"{"id":"d1","roles":["from"]}"#, #"{"id":"d2","roles":["mentioned","to"]}"#]),
        "POST /documents/bulk": .json(#"""
        {"docs":{"d1":{"title":"Lunch on Friday","source_id":"mail:maya","source_created_at":"2026-03-01T09:00:00Z",
                       "metadata":{"documentType":"email"}},
                 "d2":{"title":"Planning call","source_id":"calendar:maya","source_created_at":"2026-02-24T09:00:00Z",
                       "metadata":{"documentType":"event"}}}}
        """#),
        "POST /documents/people-bulk": .json(#"""
        {"docs":{"d1":{"people":[{"personId":"p1","canonicalName":"Maya Reeves","isSelf":false},
                                 {"personId":"p2","canonicalName":"Jamie Lopez","isSelf":false}],"total":5}}}
        """#),
    ]) { $1 }

    static let merging = "POST /people/merge-candidates/merge-cluster"
    static let mergeSaved = Reply.json(#"{"rulesCreated":1,"anchorId":"p1","groupId":"g1"}"#)

    // MARK: Possible duplicates

    private static func side(_ id: String, _ name: String, _ type: String, _ alias: String) -> String {
        #"[{"id":"\#(id)","canonicalName":"\#(name)","aliases":[{"aliasType":"\#(type)","alias":"\#(alias)"}],"sourceIds":["mail:maya"]}]"#
    }

    static let same = #""judgement":{"lane":"merge","verdict":"pass","score":3.1,"threshold":3,"enforced":false}"#

    static func suggestion(_ opinion: String = same) -> String {
        #"""
        {"id":"c1","clusterId":"k1","status":"pending","resolvedSideA":\#(side("p1", "Maya Reeves", "email", "maya@example.com")),
         "resolvedSideB":\#(side("p2", "maya@example.org", "email", "maya@example.org")),\#(opinion)}
        """#
    }

    static let third = #"""
    {"id":"c2","clusterId":"k1","status":"pending","resolvedSideA":\#(side("p1", "Maya Reeves", "email", "maya@example.com")),
     "resolvedSideB":\#(side("p3", "M. R.", "phone", "+1 (555) 010-0123")),\#(same)}
    """#

    static func duplicates(_ suggestions: [String] = [suggestion(), third]) -> Answers {
        [
            "GET /people": page([maya, jamie]), "GET /people/stats": stats(duplicates: 2),
            "GET /people/merge-candidates": page(
                suggestions, extra: #","counts":{"pending":\#(suggestions.count),"accepted":0,"denied":4}"#
            ),
            merging: mergeSaved,
        ]
    }

    // MARK: Merge decisions

    private static func decision(_ key: String, _ name: String, _ address: String, _ sources: String) -> String {
        #"""
        {"key":"\#(key)","name":"\#(name)","canonicalEmail":"\#(address)","sourceIds":["mail:maya"],"kinds":["user"],"ruleIds":[],
         "groupIds":[],"latest":"\#(SourceRenderFixtures.stamp(23 * 86400))","sources":[\#(sources)]}
        """#
    }

    private static func merge(_ rule: String, _ alias: String, _ reason: String, group: String = "null") -> String {
        #"""
        {"ruleId":"\#(rule)","groupId":\#(group),"alias":"\#(alias)","aliasType":"email","sourceIds":["mail:maya"],"reason":"\#(reason)"}
        """#
    }

    static let decisions: Answers = people.merging([
        "GET /people/merge-rule-groups": page([
            decision("g1", "Maya Reeves", "maya@example.com", merge("r1", "maya@example.org", "Same number")),
            decision("g2", "Jamie Lopez", "jamie@example.com", [
                merge("r2", "j.lopez@example.org", "Same signature", group: #""whole""#),
                merge("r3", "jamie.l@example.net", "Same number", group: #""whole""#),
            ].joined(separator: ",")),
        ]),
    ]) { $1 }
}
