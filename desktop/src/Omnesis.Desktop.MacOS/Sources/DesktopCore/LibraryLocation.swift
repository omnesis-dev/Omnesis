// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Darwin
import Foundation

/// The anchor stays on the Mac. The matching identity sits outside both trees
/// that restore, retirement and generation changes can replace.
public enum DesktopLibraryLocation {
    public enum Failure: LocalizedError {
        case unavailable
        case reachable
        public var errorDescription: String? {
            switch self {
            case .unavailable:
                "Omnesis can’t open the library folder. Reconnect the original disk and check folder permissions, then retry."
            case .reachable: "Omnesis can reach your library again, so nothing was changed."
            }
        }
    }

    private static func anchor(_ home: URL) -> URL {
        home.appendingPathComponent("Library/Application Support/Omnesis Desktop", isDirectory: true)
    }

    /// The folder itself, for one that can hold a library. A folder reached through a link counts as the
    /// one it leads to, which is what gets recorded.
    public static func resolveParent(_ chosen: URL) throws -> URL {
        guard chosen.isFileURL, let path = try? DesktopCanonicalPath.resolve(chosen.path) else { throw Failure.unavailable }
        let folder = URL(fileURLWithPath: path, isDirectory: true)
        try validateParent(folder)
        return folder
    }

    public static func validateParent(_ parent: URL) throws {
        var fs = statfs()
        var info = stat()
        guard parent.isFileURL, lstat(parent.path, &info) == 0, info.st_mode & S_IFMT == S_IFDIR,
              access(parent.path, W_OK | X_OK) == 0 else { throw Failure.unavailable }
        guard statfs(parent.path, &fs) == 0, fs.f_flags & UInt32(MNT_LOCAL) != 0 else { throw Failure.unavailable }
        let format = withUnsafeBytes(of: fs.f_fstypename) { String(decoding: $0.prefix(while: { $0 != 0 }), as: UTF8.self) }
        guard format == "apfs" else { throw Failure.unavailable }
        guard try DesktopCanonicalPath.resolve(parent.path) == parent.path else { throw Failure.unavailable }
    }

    public static func selectedParent(home: URL = FileManager.default.homeDirectoryForCurrentUser) throws -> URL? {
        do {
            let pointer = anchor(home).appendingPathComponent("library-location.json")
            guard let value = try DesktopBackgroundManagedProfile.record(pointer) else { return nil }
            guard value["version"] as? Int == 1, value.count == 3,
                  let path = value["path"] as? String, let id = value["id"] as? String,
                  UUID(uuidString: id)?.uuidString.lowercased() == id else { throw Failure.unavailable }
            let wrapper = URL(fileURLWithPath: path, isDirectory: true)
            guard wrapper.lastPathComponent == "Omnesis Library", wrapper.path == path,
                  let marker = try DesktopBackgroundManagedProfile.record(wrapper.appendingPathComponent("identity.json")),
                  NSDictionary(dictionary: marker).isEqual(to: value) else { throw Failure.unavailable }
            return wrapper.deletingLastPathComponent()
        } catch { throw Failure.unavailable }
    }

    /// The folder of a library that was put elsewhere and is not there now, as when its disk is unplugged.
    public static func missing(home: URL = FileManager.default.homeDirectoryForCurrentUser) -> URL? {
        let pointer = anchor(home).appendingPathComponent("library-location.json")
        guard let value = try? DesktopBackgroundManagedProfile.record(pointer), value["version"] as? Int == 1,
              let path = value["path"] as? String else { return nil }
        let wrapper = URL(fileURLWithPath: path, isDirectory: true)
        var info = stat()
        guard wrapper.lastPathComponent == "Omnesis Library", lstat(path, &info) != 0, errno == ENOENT else { return nil }
        return wrapper
    }

    /// Returns once no library is away: at once when there is none, or when its disk is back.
    public static func waitWhileMissing(
        home: URL = FileManager.default.homeDirectoryForCurrentUser, checking interval: Duration = .seconds(2)
    ) async throws {
        while missing(home: home) != nil { try await Task.sleep(for: interval) }
    }

    /// Lets go of a library whose disk is gone, so that Omnesis can be set up again here. The record of
    /// where it was is kept beside the new one: a disk that turns up again is as it was left.
    public static func leaveMissing(home: URL = FileManager.default.homeDirectoryForCurrentUser) throws {
        guard missing(home: home) != nil else { throw Failure.reachable }
        let local = anchor(home).path
        guard renamex_np(local, "\(local).missing-\(UUID().uuidString.lowercased())", UInt32(RENAME_EXCL)) == 0
        else { throw Failure.unavailable }
    }

    static func configPath(home: URL) throws -> String {
        if let parent = try selectedParent(home: home) {
            return parent.appendingPathComponent("Omnesis Library/Data").path
        }
        return try DesktopCanonicalPath.resolve(anchor(home).path, allowMissing: true)
    }

    /// An erased installation still owns its default location through its generation record.
    public static func canSelect(home: URL = FileManager.default.homeDirectoryForCurrentUser) -> Bool {
        let local = anchor(home)
        var info = stat()
        return lstat(local.path, &info) != 0 && errno == ENOENT &&
            lstat(local.path + ".bootstrap/generation.json", &info) != 0 && errno == ENOENT
    }

    /// Publish an entire nonempty directory exclusively. A concurrent default
    /// install either creates its directory first or sees an occupied profile.
    public static func select(parent: URL, home: URL = FileManager.default.homeDirectoryForCurrentUser) throws {
        try validateParent(parent)
        let local = anchor(home)
        let support = local.deletingLastPathComponent()
        let wrapper = parent.appendingPathComponent("Omnesis Library", isDirectory: true)
        let id = UUID().uuidString.lowercased()
        let staging = support.appendingPathComponent(".library-" + id, isDirectory: true)
        try FileManager.default.createDirectory(at: support, withIntermediateDirectories: true)
        guard canSelect(home: home), mkdir(staging.path, 0o700) == 0 else { throw Failure.unavailable }
        let pointer = staging.appendingPathComponent("library-location.json")
        defer { unlink(pointer.path)
            rmdir(staging.path)
        }
        let bytes = try JSONSerialization.data(withJSONObject: ["version": 1, "path": wrapper.path, "id": id])
        guard bytes.count <= 4096, mkdir(wrapper.path, 0o700) == 0 else { throw Failure.unavailable }
        let marker = wrapper.appendingPathComponent("identity.json")
        do {
            for url in [marker, pointer] {
                let fd = Darwin.open(url.path, O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC, 0o600)
                guard fd >= 0 else { throw Failure.unavailable }
                let file = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
                try file.write(contentsOf: bytes)
                try file.synchronize()
                try file.close()
                guard try DesktopBackgroundManagedProfile.record(url)?["id"] as? String == id else { throw Failure.unavailable }
            }
            guard renamex_np(staging.path, local.path, UInt32(RENAME_EXCL)) == 0 else { throw Failure.unavailable }
        } catch {
            unlink(marker.path)
            rmdir(wrapper.path)
            throw error
        }
    }
}
