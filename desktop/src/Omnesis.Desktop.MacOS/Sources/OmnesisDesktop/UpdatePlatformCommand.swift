// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Darwin
import Foundation
import os

enum DesktopUpdatePlatformCommand {
    private static let log = Logger(subsystem: "dev.omnesis.desktop", category: "update")
    static let outputLimit = 1024 * 1024
    static let errorExcerptLimit = 512

    /// A system tool the updater relies on did not succeed. The owner sees the tool and how it
    /// ended; the tool's own error text, which can name paths, stays in `description` and the log.
    struct Failure: LocalizedError, CustomStringConvertible {
        enum Outcome: Equatable {
            case exited(Int32), signalled(Int32), outputTooLarge
        }

        let command: String
        let outcome: Outcome
        let errorOutput: String

        var ending: String {
            switch outcome {
            case .exited(let code): "exited with code \(code)"
            case .signalled(let signal): "was stopped by signal \(signal)"
            case .outputTooLarge: "printed more than 1 MB"
            }
        }

        var errorDescription: String? {
            "\(DesktopUpdateInstaller.Failure.untrusted.errorDescription ?? "") (\(command) \(ending).)"
        }

        var description: String {
            errorOutput.isEmpty ? "\(command) \(ending)" : "\(command) \(ending): \(errorOutput)"
        }
    }

    @discardableResult static func run(
        _ executable: String, _ arguments: [String], home: URL, finishDespiteCancellation: Bool = false
    ) throws -> Data {
        if !finishDespiteCancellation { try Task.checkCancellation() }
        let process = Process()
        let pipe = Pipe()
        let errorPipe = Pipe()
        process.executableURL = URL(fileURLWithPath: executable)
        process.arguments = arguments
        process.environment = ["HOME": home.path, "PATH": "/usr/bin:/bin:/usr/sbin:/sbin", "LANG": "en_US.UTF-8"]
        process.standardOutput = pipe
        process.standardError = errorPipe
        let timeout = DispatchWorkItem { if process.isRunning { process.terminate() } }
        let forcedTimeout = DispatchWorkItem { if process.isRunning { Darwin.kill(process.processIdentifier, SIGKILL) } }
        try process.run()
        let errors = ErrorOutput(errorPipe.fileHandleForReading)
        DispatchQueue.global().asyncAfter(deadline: .now() + 120, execute: timeout)
        DispatchQueue.global().asyncAfter(deadline: .now() + 125, execute: forcedTimeout)
        defer { timeout.cancel()
            forcedTimeout.cancel()
            try? pipe.fileHandleForReading.close()
        }
        func failure(_ outcome: Failure.Outcome) -> Failure {
            let failure = Failure(command: commandName(executable, arguments), outcome: outcome, errorOutput: errors.excerpt())
            let ending = "\(failure.command) \(failure.ending)"
            log.error("\(ending, privacy: .public): \(failure.errorOutput, privacy: .private)")
            return failure
        }
        var output = Data()
        while let chunk = try pipe.fileHandleForReading.read(upToCount: 65536), !chunk.isEmpty {
            output.append(chunk)
            if output.count > outputLimit { process.terminate()
                process.waitUntilExit()
                throw failure(.outputTooLarge)
            }
        }
        process.waitUntilExit()
        if !finishDespiteCancellation { try Task.checkCancellation() }
        guard process.terminationReason == .exit else { throw failure(.signalled(process.terminationStatus)) }
        guard process.terminationStatus == 0 else { throw failure(.exited(process.terminationStatus)) }
        return output
    }

    /// The tool and its subcommand (`hdiutil attach`), never its operands, which name paths.
    static func commandName(_ executable: String, _ arguments: [String]) -> String {
        let tool = URL(fileURLWithPath: executable).lastPathComponent
        guard let verb = arguments.first, verb.range(of: "^[a-z]+$", options: .regularExpression) != nil else { return tool }
        return "\(tool) \(verb)"
    }

    /// Drains standard error on its own queue so a chatty tool never blocks on a full pipe,
    /// keeping only the first bytes for the failure.
    private final class ErrorOutput: @unchecked Sendable {
        private let done = DispatchSemaphore(value: 0)
        private var kept = Data()

        init(_ handle: FileHandle) {
            DispatchQueue.global().async { [self] in
                while let chunk = try? handle.read(upToCount: 65536), !chunk.isEmpty {
                    if kept.count < DesktopUpdatePlatformCommand.errorExcerptLimit { kept.append(chunk) }
                }
                try? handle.close()
                done.signal()
            }
        }

        /// Waits briefly for the tool's last words; a grandchild holding the pipe open must not hang the updater.
        func excerpt() -> String {
            guard done.wait(timeout: .now() + 2) == .success else { return "" }
            let text = String(decoding: kept.prefix(DesktopUpdatePlatformCommand.errorExcerptLimit), as: UTF8.self)
            let lines = text.split(whereSeparator: \.isNewline).map { $0.trimmingCharacters(in: .whitespaces) }
            return String(lines.filter { !$0.isEmpty }.joined(separator: " | ").prefix(DesktopUpdatePlatformCommand.errorExcerptLimit))
        }
    }
}
