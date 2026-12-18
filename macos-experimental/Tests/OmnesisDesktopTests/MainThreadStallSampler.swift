// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// Watches a main-actor heartbeat from its own thread and, the first time the main actor stops beating for
/// longer than `stallAfter`, samples this process with `/usr/bin/sample` and prints the main thread's call
/// graph. A blocked main thread cannot report on itself, so the evidence has to be taken from outside it.
final class MainThreadStallSampler: @unchecked Sendable {
    private let lock = NSLock()
    private var lastBeat = ContinuousClock.now
    private var running = false
    /// Each start gets its own watcher; a watcher from an earlier start ends once a newer one exists.
    private var generation = 0
    private var reported = false
    private let label: String
    private let stallAfter: Duration

    init(label: String, stallAfter: Duration = .seconds(10)) {
        self.label = label
        self.stallAfter = stallAfter
    }

    /// Starts watching; the first stall of this sampler's lifetime is sampled and reported once.
    func start() {
        let watcher: Int = lock.withLock {
            lastBeat = .now
            running = true
            generation += 1
            return generation
        }
        Thread.detachNewThread { [self] in
            while true {
                Thread.sleep(forTimeInterval: 0.5)
                let (active, stalled) = lock.withLock {
                    (running && generation == watcher && !reported, ContinuousClock.now - lastBeat > stallAfter)
                }
                guard active else { return }
                if stalled {
                    lock.withLock { reported = true }
                    let threads = runTool("/bin/ps", ["-M", "-o", "%cpu,time,state", "-p", String(ProcessInfo.processInfo.processIdentifier)])
                    let before = Self.processCPUSeconds(), wall = ContinuousClock.now
                    let sample = sampleMainThread()
                    report(Self.cpuLine(cpu: Self.processCPUSeconds() - before, over: ContinuousClock.now - wall) +
                        "\nthreads at the stall:\n" + threads + "\n" + sample)
                    return
                }
            }
        }
    }

    func beat() {
        lock.withLock { lastBeat = .now }
    }

    func stop() {
        lock.withLock { running = false }
    }

    /// User plus system CPU time this process has used, in seconds. `sample` runs in its own process, so the
    /// difference across a sample is this process's own work: near one core per second means a busy loop on
    /// some thread, near zero means every thread is waiting.
    private static func processCPUSeconds() -> Double {
        var usage = rusage()
        getrusage(RUSAGE_SELF, &usage)
        func seconds(_ time: timeval) -> Double { Double(time.tv_sec) + Double(time.tv_usec) / 1_000_000 }
        return seconds(usage.ru_utime) + seconds(usage.ru_stime)
    }

    private static func cpuLine(cpu: Double, over wall: Duration) -> String {
        let elapsed = Double(wall.components.seconds) + Double(wall.components.attoseconds) / 1e18
        return String(format: "process CPU during the sample: %.2fs over %.2fs (%.0f%% of one core)", cpu, elapsed,
                      elapsed > 0 ? cpu / elapsed * 100 : 0)
    }

    private func runTool(_ path: String, _ arguments: [String]) -> String {
        let process = Process(), pipe = Pipe()
        process.executableURL = URL(fileURLWithPath: path)
        process.arguments = arguments
        process.standardOutput = pipe
        process.standardError = pipe
        do { try process.run() } catch { return "\(path) could not start: \(error)" }
        let data = pipe.fileHandleForReading.readDataToEndOfFile()
        process.waitUntilExit()
        return String(decoding: data, as: UTF8.self)
    }

    private func report(_ text: String) {
        let lines = text.split(separator: "\n", omittingEmptySubsequences: false).map { "\(label) main-thread \($0)" }
        try? FileHandle.standardError.write(contentsOf: Data((lines.joined(separator: "\n") + "\n").utf8))
    }

    /// The main thread's section of a three-second sample. Its stack starts with dozens of run-loop and XCTest
    /// frames, so the section is kept long enough to reach the frames that block.
    private func sampleMainThread() -> String {
        let output = FileManager.default.temporaryDirectory.appendingPathComponent("main-stall-\(UUID().uuidString).txt")
        defer { try? FileManager.default.removeItem(at: output) }
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/sample")
        process.arguments = [String(ProcessInfo.processInfo.processIdentifier), "3", "-mayDie", "-file", output.path]
        process.standardOutput = FileHandle.nullDevice
        process.standardError = FileHandle.nullDevice
        do {
            try process.run()
        } catch {
            return "stalled for more than \(stallAfter); sample could not start: \(error)"
        }
        process.waitUntilExit()
        guard let text = try? String(contentsOf: output, encoding: .utf8) else {
            return "stalled for more than \(stallAfter); sample exited \(process.terminationStatus) without output"
        }
        let lines = text.split(separator: "\n", omittingEmptySubsequences: false)
        guard let start = lines.firstIndex(where: { $0.contains("Main Thread") || $0.contains("com.apple.main-thread") }) else {
            return "stalled for more than \(stallAfter); no main thread in the sample:\n" + lines.prefix(400).joined(separator: "\n")
        }
        var section = [lines[start]]
        for line in lines[(start + 1)...] {
            if line.range(of: #"^\s{4}\d+ Thread_"#, options: .regularExpression) != nil || line.isEmpty { break }
            section.append(line)
        }
        return "stalled for more than \(stallAfter):\n" + section.prefix(400).joined(separator: "\n")
    }
}
