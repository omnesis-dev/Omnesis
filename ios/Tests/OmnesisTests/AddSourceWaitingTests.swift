// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

/// A source no connected computer can read yet: its page waits, and moves on
/// by itself once one can.
@MainActor
final class AddSourceWaitingTests: XCTestCase {
    private func offer(hosts: [SourceOffer.Host]) -> SourceOffer {
        var offer = SourceOffer(id: "notes", name: "Example Notes", provider: .init(id: "example", name: "Example"))
        offer.hosts = hosts
        offer.params = [SourceFormField(name: "path", label: "Folder", type: "path", required: true)]
        return offer
    }

    private func waiting() -> (AddSourceFlow, ScriptedAddSourceGateway) {
        let gateway = ScriptedAddSourceGateway(catalogue: SourceCatalogue(offers: [offer(hosts: [])]))
        let flow = AddSourceFlow(offer: gateway.catalogue.offers[0], catalogue: gateway.catalogue, gateway: gateway)
        flow.start()
        return (flow, gateway)
    }

    func testThePageWaitsAndGoesOnOnceAComputerComesOn() async {
        let (flow, gateway) = waiting()
        XCTAssertEqual(flow.stage, .noComputer)

        await flow.lookForComputer()
        XCTAssertEqual(flow.stage, .noComputer, "still none")

        gateway.catalogue.offers = [offer(hosts: [.init(id: "studio", name: "Studio"), .init(id: "laptop", name: "Laptop")])]
        await flow.lookForComputer()
        XCTAssertEqual(flow.stage, .pickComputer([.init(id: "studio", name: "Studio"), .init(id: "laptop", name: "Laptop")]))
    }

    func testAGatewayThatDoesNotAnswerOrDropsTheOfferLeavesThePageWaiting() async {
        let (flow, gateway) = waiting()
        gateway.failures["offers"] = URLError(.timedOut)
        await flow.lookForComputer()
        XCTAssertEqual(flow.stage, .noComputer)

        gateway.failures = [:]
        gateway.catalogue.offers = []
        await flow.lookForComputer()
        XCTAssertEqual(flow.stage, .noComputer)
    }

    func testAPageThatWasLeftDoesNotGoOn() async {
        let (flow, gateway) = waiting()
        gateway.catalogue.offers = [offer(hosts: [.init(id: "studio", name: "Studio")])]
        flow.leave()
        await flow.lookForComputer()
        XCTAssertEqual(flow.stage, .noComputer)
    }

    func testLookingStopsOnceAComputerIsThere() async {
        var looks = 0
        await ComputerWatch.run(every: .milliseconds(1), while: { looks < 3 }, look: { looks += 1 })
        XCTAssertEqual(looks, 3)
        await ComputerWatch.run(every: .milliseconds(1), while: { false }, look: { looks += 1 })
        XCTAssertEqual(looks, 3)
    }

    func testLookingStopsWithThePage() async {
        let looking = Task { @MainActor in
            await ComputerWatch.run(every: .seconds(60), while: { true }, look: { XCTFail("the page was left") })
        }
        looking.cancel()
        await looking.value
    }
}
