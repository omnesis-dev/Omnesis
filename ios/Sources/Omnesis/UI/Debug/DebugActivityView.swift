// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// The performance figures. The scheduler and the process can fail to answer without costing the rest.
struct PerformanceReading {
    let metrics: GatewayActivity.Metrics
    var scheduler: GatewayActivity.Scheduler?
    var vitals: ProcessVitals?
}

/// What the gateway is busy with, and how fast it answers.
struct DebugActivityView: View {
    enum Tab: Hashable {
        case jobs, performance
    }

    private struct Shown: Hashable {
        let tab: Tab
        let window: Int
    }

    @Environment(AppStore.self) private var store
    @State var tab = Tab.jobs
    /// Seconds the performance figures cover.
    @State var window = 300
    @State var jobs = DebugLoader<[GatewayActivity.Job]>()
    @State var performance = DebugLoader<PerformanceReading>()

    var body: some View {
        DebugScreen(title: DebugText.activity, refresh: load) {
            Choices(options: [(.jobs, DebugText.jobs), (.performance, DebugText.performance)], selection: $tab)
            switch tab {
            case .jobs:
                DebugLoaded(load: jobs, what: "load the background jobs", retry: load, content: {
                    let list = jobs.value ?? []
                    if list.isEmpty { EmptyNote(DebugText.noJobs) }
                    ForEach(list) { JobCard(job: $0) }
                })
            case .performance:
                Choices(
                    options: [
                        (60, DebugText.win1m), (300, DebugText.win5m), (900, DebugText.win15m), (3600, DebugText.win1h),
                    ],
                    selection: $window
                )
                DebugLoaded(load: performance, what: "load the performance figures", retry: load, content: {
                    if let reading = performance.value { PerformanceFigures(reading: reading) }
                })
            }
        }
        .pollWhileVisible(every: .seconds(5), key: Shown(tab: tab, window: window), load)
    }

    private func load() async {
        switch tab {
        case .jobs:
            await jobs.load { try await store.debug { try await $0.backgroundJobs().sortedForAttention } }
        case .performance:
            let window = window
            await performance.load {
                try await store.debug { client in
                    async let scheduler = try? client.schedulerMetrics(window: window)
                    async let vitals = try? client.processVitals(window: window)
                    return try await PerformanceReading(
                        metrics: client.metrics(window: window),
                        scheduler: scheduler,
                        vitals: vitals
                    )
                }
            }
        }
    }
}

private struct JobCard: View {
    let job: GatewayActivity.Job

    var body: some View {
        let seen = job.observation
        DebugCard {
            CardTitle(job.displayName.filled ?? job.id) { pill }
            if let description = job.description.filled { Secondary(description).lineLimit(3) }
            if let error = seen.lastError?.message.filled { Notice(error, tint: Theme.danger) }
            if let progress = seen.progress?.summary { Fact(DebugText.progress, progress) }
            Disclosure(DebugText.details) {
                Fact(DebugText.cadence, job.cadence.summary)
                Fact(DebugText.lastTick, DebugFormat.instant(seen.lastTickAt))
                Fact(DebugText.avgMs, DebugFormat.decimal(seen.avgTickMs))
                Fact(DebugText.p99Ms, DebugFormat.decimal(seen.p99TickMs))
                Fact(DebugText.ticksHour, DebugFormat.number(seen.ticksLastHour))
                if let processed = seen.progress?.processedSinceBoot {
                    Secondary(DebugText.processedN(DebugFormat.number(processed)))
                }
            }
        }
    }

    private var pill: TonePill {
        switch job.standing {
        case .failing: TonePill(DebugText.stateErroring, .bad)
        case .running: TonePill(DebugText.stateRunning, .active)
        case .idle: TonePill(DebugText.stateIdle, .neutral)
        case .off: TonePill(DebugText.stateDisabled, .neutral)
        case .unknown: TonePill(DebugFormat.humanized(job.observation.state).filled ?? DebugText.unknown, .neutral)
        }
    }
}

extension GatewayActivity.Cadence {
    fileprivate var summary: String {
        switch mode {
        case "periodic": DebugText.cadenceEvery(DebugFormat.duration(ms: intervalMs ?? nominalIntervalMs))
        case "drip": DebugText.cadenceDrip(DebugFormat.duration(ms: activeMs), DebugFormat.duration(ms: idleMs))
        case "wake-driven": DebugText.cadenceWake
        case "continuous": DebugText.cadenceContinuous
        case "on-demand": DebugText.cadenceOnDemand
        default: DebugFormat.humanized(mode)
        }
    }
}

extension GatewayActivity.Progress {
    fileprivate var summary: String? {
        switch kind {
        case "queue":
            guard let remaining else { return nil }
            if remaining == 0 { return DebugText.caughtUp }
            let oldest = oldestPendingMs.map { DebugText.oldestN(DebugFormat.duration(ms: $0)) }
            return [DebugText.backlogN(DebugFormat.number(remaining)), oldest].compactMap(\.self).joined(separator: " · ")
        case "watermark":
            return lagDocs.map { $0 == 0 ? DebugText.caughtUp : DebugText.lagN(DebugFormat.number($0)) }
        case "scan":
            if let coverage { return DebugText.coverageN(DebugFormat.percent(coverage)) }
            return lastSweepCompletedAt == nil ? DebugText.firstSweep : nil
        default:
            return nil
        }
    }
}

private struct PerformanceFigures: View {
    private static let maxListed = 15
    /// Work waiting longer than this for a turn is worth the owner's attention.
    private static let starvedMs = 5000.0

    let reading: PerformanceReading

    var body: some View {
        if reading.scheduler == nil || reading.vitals == nil { Notice(DebugText.partialMetrics, tint: Theme.warning) }
        if let vitals = reading.vitals { process(vitals) }
        writerQueue(reading.metrics.writerQueue)
        if let scheduler = reading.scheduler {
            latency(scheduler.userSla)
            runners(scheduler.perRunner)
            tasks(scheduler.perTask)
        }
        SectionTitle(DebugText.routes)
        let routes = reading.metrics.routes.sorted { $0.totalP95 > $1.totalP95 }.prefix(Self.maxListed)
        if routes.isEmpty { EmptyNote(DebugText.noRequests) }
        ForEach(Array(routes.enumerated()), id: \.offset) { _, route in
            DebugCard {
                CardTitle(route.route) {
                    if route.errorCount > 0 { TonePill("\(DebugText.error) \(DebugFormat.number(route.errorCount))", .bad) }
                }
                Secondary("\(route.callerKind) · ×\(DebugFormat.number(route.count))")
                percentiles(route.totalP50, route.totalP95, route.totalP99)
            }
        }
    }

    private func percentiles(_ p50: Double, _ p95: Double, _ p99: Double) -> Figures {
        Figures(
            .init("P50", DebugFormat.duration(ms: p50)),
            .init("P95", DebugFormat.duration(ms: p95)),
            .init("P99", DebugFormat.duration(ms: p99))
        )
    }

    private func process(_ vitals: ProcessVitals) -> some View {
        DebugCard {
            CardTitle(DebugText.processHealth)
            Figures(
                .init(DebugText.eventLoop, DebugFormat.duration(ms: vitals.eventLoop.current?.p99Ms)),
                .init(DebugText.cpu, DebugFormat.percent(vitals.cpu.current.map { $0.totalPct / 100 }))
            )
            Bars(vitals.eventLoop.samples.map(\.p99Ms).downsampled(), label: DebugText.eventLoop)
            if let memory = vitals.memory.current {
                Fact(DebugText.rss, DebugFormat.bytes(memory.rssBytes))
                Fact(DebugText.heap, "\(DebugFormat.bytes(memory.heapUsedBytes)) / \(DebugFormat.bytes(memory.heapTotalBytes))")
            }
            Fact(
                DebugText.gcPauses,
                "\(DebugFormat.number(vitals.gc.windowCount)) · \(DebugFormat.duration(ms: vitals.gc.windowTotalMs))"
            )
        }
    }

    private func writerQueue(_ queue: GatewayActivity.WriterQueue) -> some View {
        DebugCard {
            CardTitle(DebugText.writerQueue)
            Figures(
                .init(DebugText.depthNow, DebugFormat.decimal(queue.currentDepth, digits: 0)),
                .init(DebugText.depthPeak, DebugFormat.decimal(queue.peakDepth, digits: 0)),
                .init(DebugText.depthMean, DebugFormat.decimal(queue.meanDepth))
            )
            Bars(queue.samples.map(\.depth).downsampled(), label: DebugText.writerQueue)
        }
    }

    private func latency(_ sla: GatewayActivity.UserSla) -> some View {
        DebugCard {
            CardTitle(DebugText.userSla)
            Secondary(DebugText.budgetMs(DebugFormat.decimal(sla.budgetMs, digits: 0)))
            percentiles(sla.p50, sla.p95, sla.p99)
            Fact(
                DebugText.violations,
                "\(DebugFormat.number(sla.violations)) / \(DebugFormat.number(sla.count))",
                tint: sla.violations > 0 ? Theme.danger : Theme.textPrimary
            )
        }
    }

    private func runners(_ runners: [GatewayActivity.Runner]) -> some View {
        DebugCard {
            CardTitle(DebugText.runners)
            ForEach(runners, id: \.runner) { runner in
                Fact(
                    runner.runner,
                    [
                        DebugFormat.percent(runner.utilization),
                        "\(DebugText.inFlight) \(DebugFormat.decimal(runner.inFlight, digits: 0))",
                        DebugText.backlogN(DebugFormat.decimal(runner.queueDepthByPriority.sum, digits: 0)),
                    ].joined(separator: " · ")
                )
                if runner.queueAgeMaxByPriority.longest > Self.starvedMs {
                    Secondary(
                        "\(DebugText.starved) · \(DebugFormat.duration(ms: runner.queueAgeMaxByPriority.longest))",
                        tint: Theme.warning
                    )
                }
            }
        }
    }

    @ViewBuilder
    private func tasks(_ timings: [GatewayActivity.TaskTiming]) -> some View {
        let slowest = timings.sorted { $0.p99 > $1.p99 }.prefix(Self.maxListed)
        if !slowest.isEmpty {
            DebugCard {
                Disclosure(DebugText.topTasks) {
                    ForEach(Array(slowest.enumerated()), id: \.offset) { _, task in
                        Fact(task.name, "\(DebugFormat.duration(ms: task.p99)) · ×\(DebugFormat.number(task.count))")
                    }
                }
            }
        }
    }
}
#endif
