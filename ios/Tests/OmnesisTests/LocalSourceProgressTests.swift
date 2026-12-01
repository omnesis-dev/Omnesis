// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(HealthKit)
import HealthKit
#endif
@testable import Omnesis
import XCTest

/// What Apple Health and Location Visits report while a pass goes through
/// their lists. Photos has its own suite (`PhotosSourceProgressTests`);
/// Activity Segments reads through CoreMotion and is iOS-only.
final class LocalSourceProgressTests: XCTestCase {
    private actor Reports {
        private(set) var all: [SourceProgress] = []
        func append(_ progress: SourceProgress) {
            all.append(progress)
        }
    }

    // MARK: - Location Visits

    func testVisitsCountEveryBufferedVisitIncludingOnesNotYetNamed() async throws {
        let base = Date(timeIntervalSince1970: 1_780_000_000)
        func visit(at coordinate: Double, arrivingAfter seconds: TimeInterval) -> RawVisit {
            RawVisit(
                latitude: coordinate,
                longitude: coordinate,
                horizontalAccuracy: 30,
                arrival: base.addingTimeInterval(seconds),
                departure: base.addingTimeInterval(seconds + 600)
            )
        }
        let provider = FakeVisitProvider(visits: [
            visit(at: 1, arrivingAfter: 0),
            visit(at: 2, arrivingAfter: 1200),
            visit(at: 3, arrivingAfter: 2400),
        ])
        // Only the first coordinate has a name; the others are gone through
        // and left for a later sync.
        let resolver = FakeVisitPlaceResolver(byCoordinate: [
            FakeVisitPlaceResolver.key(latitude: 1, longitude: 1):
                ResolvedPlace(name: "Rowan Park", locality: "Example City", country: "Exampleland"),
        ])
        let source = CoreLocationVisitsSource(provider: provider, resolver: resolver, now: { base.addingTimeInterval(3600) })
        let reports = Reports()

        let result = try await source.sync(cursor: nil, progress: SourceProgressReporter { await reports.append($0) })

        XCTAssertEqual(result.documents.count, 1)
        let all = await reports.all
        XCTAssertTrue(all.allSatisfy { $0.phase == CoreLocationVisitsSource.progressPhase })
        XCTAssertEqual(all.map(\.processed), [0, 1, 2, 3])
        XCTAssertEqual(Set(all.map(\.total)), [3])
    }

    func testVisitsWithNothingBufferedReportNothing() async throws {
        let source = CoreLocationVisitsSource(provider: FakeVisitProvider(), resolver: FakeVisitPlaceResolver())
        let reports = Reports()
        _ = try await source.sync(cursor: nil, progress: SourceProgressReporter { await reports.append($0) })
        let all = await reports.all
        XCTAssertTrue(all.isEmpty)
    }

    // MARK: - Apple Health

    #if canImport(HealthKit)
    @available(iOS 17.0, macOS 14.0, *)
    func testHealthReportsEachTierAsTypesCaughtUpOfTypesEnabled() async throws {
        let now = Date(timeIntervalSince1970: 1_780_000_000)
        let store = FakeHealthStore()
        let types = [FakeHealthStore.heartRate, FakeHealthStore.stepCount]
        for type in types {
            for hour in 1 ... 3 {
                _ = store.add(type, start: now.addingTimeInterval(-Double(hour) * 3600))
            }
            _ = store.add(type, start: now.addingTimeInterval(-400 * 86400))
        }
        let source = AppleHealthSource(client: store, catalog: TypeCatalog.entries(types), pageLimit: 2, now: { now })
        let reports = Reports()

        var cursor = source.beginPass(cursor: nil)
        for _ in 0 ..< 100 {
            let page = try await source.sync(cursor: cursor, progress: SourceProgressReporter { await reports.append($0) })
            cursor = page.cursor
            if !page.hasMore { break }
        }

        let all = await reports.all
        XCTAssertTrue(all.allSatisfy { $0.total == 2 }, "two types enabled")
        let phases = all.compactMap(\.phase).reduce(into: [String]()) { if $0.last != $1 { $0.append($1) } }
        XCTAssertEqual(phases, (0 ..< HealthRecency.tierCount).map(AppleHealthSource.progressPhase(forTier:)))
        for tier in 0 ..< HealthRecency.tierCount {
            let label = AppleHealthSource.progressPhase(forTier: tier)
            let counts = all.filter { $0.phase == label }.map(\.processed)
            XCTAssertEqual(counts.first, 0, "\(label) starts with no type caught up")
            XCTAssertEqual(counts.last, 2, "\(label) ends with every type caught up")
            XCTAssertEqual(counts, counts.sorted(), "\(label) only moves forward")
        }
    }
    #endif
}
