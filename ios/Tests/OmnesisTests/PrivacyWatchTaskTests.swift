// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
@testable import Omnesis
import XCTest

/// The Claude scheduled task an agent supplied as its watch's destination, as
/// a watch request carries it: read by its trigger id, an unknown or malformed
/// one read as none, and approved together with the watch in one decision.
final class PrivacyWatchTaskTests: PrivacyClientTestCase {
    func testGetSubscriptionApprovalReadsTheClaudeTaskAnAgentSupplied() async throws {
        let detail = try await connectionApproval(deliverTo: """
        ,"deliverTo":{"kind":"claude_task","watchId":"watch-example","triggerId":"trig_01Example",
        "awaitingOwner":true,"askGrantId":"grant-example","askConnectionName":"Stellar Assistant"}
        """)
        XCTAssertEqual(
            detail.deliverTo,
            PrivacyWatchTaskDestination(
                watchId: "watch-example",
                triggerId: "trig_01Example",
                awaitingOwner: true,
                askGrantId: "grant-example",
                askConnectionName: "Stellar Assistant"
            )
        )
        let copy = try PrivacyWatchTaskCopy(XCTUnwrap(detail.deliverTo))
        XCTAssertTrue(copy.explanation.contains("only the watch and firing IDs"))
        XCTAssertEqual(copy.asker, "Asks Omnesis through Stellar Assistant.")
        XCTAssertNil(detail.deliverTo?.hookId)
    }

    func testGetSubscriptionApprovalReadsTheWaitingTasksHookId() async throws {
        let detail = try await connectionApproval(deliverTo: """
        ,"deliverTo":{"kind":"claude_task","watchId":"watch-example","triggerId":"trig_01Example",
        "hookId":"whook_example","awaitingOwner":true}
        """)
        XCTAssertEqual(detail.deliverTo?.hookId, "whook_example")
        let unreadable = try await connectionApproval(deliverTo: """
        ,"deliverTo":{"kind":"claude_task","watchId":"watch-example","triggerId":"trig_01Example",
        "hookId":7,"awaitingOwner":true}
        """)
        XCTAssertEqual(unreadable.deliverTo?.triggerId, "trig_01Example")
        XCTAssertNil(unreadable.deliverTo?.hookId)
    }

    func testGetSubscriptionApprovalReadsAnUnknownOrMalformedDestinationAsNone() async throws {
        for deliverTo in [
            "",
            #","deliverTo":null"#,
            #","deliverTo":{"kind":"carrier_pigeon","watchId":"watch-example"}"#,
            #","deliverTo":{"kind":"claude_task","watchId":"watch-example"}"#,
            #","deliverTo":{"kind":"claude_task","watchId":" ","triggerId":"trig_x","awaitingOwner":true}"#,
        ] {
            let detail = try await connectionApproval(deliverTo: deliverTo)
            XCTAssertNil(detail.deliverTo, deliverTo)
            XCTAssertEqual(detail.connection?.grantId, "grant-example")
        }
    }

    func testGetSubscriptionApprovalReadsTheWatchInstructions() async throws {
        let detail = try await connectionApproval(deliverTo: """
        ,"instructions":{"instructions":"File the fictional invoice under Bills.","prefer":"fresh_run"}
        """)
        XCTAssertEqual(
            detail.instructions,
            PrivacyWatchInstructions(instructions: "File the fictional invoice under Bills.", prefer: .freshRun)
        )
        XCTAssertEqual(detail.instructions?.prefer?.text, "When it fires: start a fresh run.")
    }

    func testGetSubscriptionApprovalReadsInstructionsThatSayNothingAsNone() async throws {
        for instructions in [
            "",
            #","instructions":null"#,
            #","instructions":{"instructions":" ","prefer":null}"#,
            #","instructions":{"instructions":null,"prefer":"whenever"}"#,
            #","instructions":"File it""#,
        ] {
            let detail = try await connectionApproval(deliverTo: instructions)
            XCTAssertNil(detail.instructions, instructions)
            XCTAssertEqual(detail.connection?.grantId, "grant-example")
        }
        let unknownStart = try await connectionApproval(deliverTo: """
        ,"instructions":{"instructions":"File it.","prefer":"whenever"}
        """)
        XCTAssertEqual(unknownStart.instructions, PrivacyWatchInstructions(instructions: "File it.", prefer: nil))
    }

    func testApprovingWithTheTaskSendsOneDecisionThatConfirmsIt() async throws {
        let session = MockSession()
        session.responder = { [weak self] request in self!.response(request, body: "{}") }
        let client = PrivacyClient(baseURL: baseURL, token: "omn_test", session: session)

        try await client.approveSubscription(id: "approval-example", confirmTask: true)
        try await client.approveSubscription(id: "approval-example")
        try await client.approveSubscription(id: "approval-example", confirmTask: true, askGrantId: "grant-selected")
        try await client.approveSubscription(id: "approval-example", askGrantId: "grant-selected")

        let bodies = try session.requests.map {
            try XCTUnwrap(JSONSerialization.jsonObject(with: XCTUnwrap($0.httpBody)) as? NSDictionary)
        }
        XCTAssertEqual(bodies, [
            ["decision": "approve", "confirmTask": NSDictionary()],
            ["decision": "approve"],
            ["decision": "approve", "confirmTask": ["askGrantId": "grant-selected"]],
            ["decision": "approve"],
        ])
    }

    private func connectionApproval(deliverTo: String) async throws -> PrivacySubscriptionApprovalDetail {
        let session = MockSession()
        session.responder = { [weak self] request in
            self!.response(request, body: """
            {"approval":{"id":"approval-example","subscriptionId":"subscription-example",
            "workflowHandle":"review-fictional-project",
            "integration":{"displayName":"Stellar Assistant","source":"token"},"status":"pending",
            "interpretedCondition":{"summary":"A fictional invoice arrives",
            "pushDetail":"existence"},
            "interpretation":{"summary":"A fictional invoice arrives",
            "pushDetail":"existence"},"workflowId":"workflow-example",
            "integrationDeviceId":null,"integrationDevice":null,
            "connection":{"grantId":"grant-example","name":"Stellar Assistant"},
            "workflow":{"id":"workflow-example","name":"Watch workflow",
            "purpose":"Tell the connected app"},
            "revisionId":"revision-example","revision":1,
            "createdAt":100,"expiresAt":200,"resolvedAt":null,
            "condition":{"kind":"natural-language","description":"A fictional invoice arrives"},
            "reaction":{"kind":"agent-workflow",
            "instruction":"Tell the connected app that asked for this watch that it fired."},
            "categories":["documents"],"policyRevision":"policy-example"\(deliverTo)}}
            """)
        }
        let client = PrivacyClient(baseURL: baseURL, token: "omn_test", session: session)
        return try await client.getSubscriptionApproval(id: "approval-example")
    }
}
