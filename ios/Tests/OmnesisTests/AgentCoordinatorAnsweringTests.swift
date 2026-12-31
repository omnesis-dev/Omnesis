// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

/// Which conversations in the list are marked as answering. All fixture data is invented.
@available(iOS 17.0, *)
@MainActor
final class AgentCoordinatorAnsweringTests: XCTestCase {
    override func tearDown() {
        RoutingStubProtocol.reset()
        super.tearDown()
    }

    private func makeClient() -> AgentClient {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [RoutingStubProtocol.self]
        return AgentClient(baseURL: URL(string: "https://stub.local")!, token: "test-token", session: URLSession(configuration: config))
    }

    /// conv_b was left while its answer was being written.
    private func leftAnswering() -> AgentCoordinator {
        let coord = AgentCoordinator()
        coord.attachForTesting(client: makeClient(), sessionId: "conv_a")
        coord.answeringConversations = ["conv_b"]
        return coord
    }

    private func controls(busy: Bool) -> Data {
        Data(#"{"busy":\#(busy),"queuedMessages":[]}"#.utf8)
    }

    func testAConversationLeftMidAnswerStaysMarkedUntilItsAnswerEnds() async {
        let coord = leftAnswering()
        defer { coord.stopForTesting() }
        RoutingStubProtocol.controlsBody = controls(busy: true)
        await coord.checkAnswersElsewhere()
        XCTAssertTrue(coord.isAnswering("conv_b"))
        XCTAssertFalse(coord.isAnswering("conv_a"))

        RoutingStubProtocol.controlsBody = controls(busy: false)
        await coord.checkAnswersElsewhere()
        XCTAssertFalse(coord.isAnswering("conv_b"))
        XCTAssertFalse(coord.hasAnswersElsewhere)
    }

    func testAConversationTheGatewayDroppedLosesItsMark() async {
        let coord = leftAnswering()
        defer { coord.stopForTesting() }
        RoutingStubProtocol.controlsBody = nil
        await coord.checkAnswersElsewhere()
        XCTAssertFalse(coord.isAnswering("conv_b"))
    }

    func testLeavingAnAnsweringConversationKeepsItsMark() {
        let coord = AgentCoordinator()
        coord.installPreviewState(
            sessionId: "conv_a",
            model: "m",
            backend: "b",
            title: "Q4 budget review",
            turns: [],
            citations: [],
            conversations: [],
            busy: true
        )
        XCTAssertTrue(coord.isAnswering("conv_a"))
        coord.newConversation()
        XCTAssertTrue(coord.isAnswering("conv_a"), "its answer goes on without it")
        XCTAssertTrue(coord.hasAnswersElsewhere)
    }
}
