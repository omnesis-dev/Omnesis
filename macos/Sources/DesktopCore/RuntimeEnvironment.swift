// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

public enum DesktopRuntimeEnvironment {
    /// Isolation begins before Node starts, so its loader cannot read a
    /// headless installation's custom trust roots, preload code or credentials.
    public static func child(parent: [String: String], runtime: URL) -> [String: String] {
        let blocked = Set([
            "NODE_OPTIONS", "NODE_EXTRA_CA_CERTS", "NODE_TLS_REJECT_UNAUTHORIZED", "NODE_PATH", "NODE_USE_ENV_PROXY", "NODE_USE_SYSTEM_CA",
            "OPENSSL_CONF", "OPENSSL_MODULES", "NODE_COMPILE_CACHE",
            "CODEX_HOME", "CLAUDE_CONFIG_DIR", "CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_AUTH_TOKEN",
            "NODE_REPL_EXTERNAL_MODULE", "SSL_CERT_FILE", "SSL_CERT_DIR", "LD_PRELOAD", "LD_LIBRARY_PATH",
        ])
        var env = parent.filter { key, _ in
            !key.hasPrefix("OMNESIS_") && !key.hasPrefix("DYLD_") && !blocked.contains(key)
                && !key.hasSuffix("_API_KEY")
        }
        #if DEBUG
        // Development shells and helpers keep telemetry non-production even with an installed runtime.
        // NODE_ENV survives the runtime and CLI environment isolation; explicit test mode stays a test.
        env["NODE_ENV"] = parent["NODE_ENV"]?.lowercased() == "test" ? "test" : "development"
        #endif
        // The one inherited Omnesis setting is a log file in the app's private log directory.
        if let log = parent["OMNESIS_LOG_FILE"], isPrivateLog(log) { env["OMNESIS_LOG_FILE"] = log }
        let existing = env["PATH"] ?? "/usr/bin:/bin:/usr/sbin:/sbin"
        env["PATH"] = runtime.appendingPathComponent("bin", isDirectory: true).path + ":" + runtime.path + ":" + existing
        return env
    }

    public enum Log: String { case bridge, background, gateway, collector }

    static func logDirectory(home: URL = FileManager.default.homeDirectoryForCurrentUser) -> URL {
        home.appendingPathComponent("Library/Logs/Omnesis Desktop", isDirectory: true)
    }

    /// Mirrors `isDesktopPrivateLog` in the runtime: a `.log` file directly inside the private directory.
    static func isPrivateLog(_ path: String, home: URL = FileManager.default.homeDirectoryForCurrentUser) -> Bool {
        let file = URL(fileURLWithPath: path)
        return file.deletingLastPathComponent().path == logDirectory(home: home).path
            && Log(rawValue: file.deletingPathExtension().lastPathComponent) != nil && file.pathExtension == "log"
    }

    /// A size-rotated log private to this user. Returns nil when the directory
    /// cannot be made private, so logging never blocks the process that writes it.
    public static func logFile(_ log: Log, home: URL = FileManager.default.homeDirectoryForCurrentUser) -> URL? {
        let directory = logDirectory(home: home)
        do {
            try FileManager.default.createDirectory(
                at: directory,
                withIntermediateDirectories: true,
                attributes: [.posixPermissions: 0o700]
            )
            try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: directory.path)
        } catch { return nil }
        return directory.appendingPathComponent("\(log.rawValue).log")
    }
}
