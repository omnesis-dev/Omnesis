// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Darwin
import Foundation

/// hdiutil attaches the device. Only diskutil mount accepts the filesystem restrictions.
/// Never let Disk Arbitration mount a volume first with default options.
enum DesktopUpdateVolume {
    typealias Failure = DesktopUpdateInstaller.Failure

    static func attach(artifact: URL, point: URL, home: URL, onFailedMountDetached: () throws -> Void = {}) throws -> String {
        try Task.checkCancellation()
        // Once started, consume the device identity even if the caller cancels. Otherwise
        // a successful -nomount attach leaves no mount point by which to recover it.
        let data = try DesktopUpdatePlatformCommand.run(
            "/usr/bin/hdiutil", ["attach", "-readonly", "-nomount", "-noautoopen", "-plist", artifact.path],
            home: home, finishDespiteCancellation: true
        )
        let device = try volumeDevice(data)
        do {
            try Task.checkCancellation()
            try requireDevice(device, artifact: artifact, point: nil, home: home)
            try DesktopUpdatePlatformCommand.run(
                "/usr/sbin/diskutil",
                ["mount", "readOnly", "nobrowse", "-mountOptions", "noexec,nodev,nosuid", "-mountPoint", point.path, device],
                home: home
            )
            try requireDevice(device, artifact: artifact, point: point, home: home)
            var info = statfs()
            let required = UInt32(MNT_RDONLY | MNT_NODEV | MNT_NOSUID | MNT_NOEXEC)
            guard statfs(point.path, &info) == 0, info.f_flags & required == required else { throw Failure.untrusted }
            return device
        } catch {
            // Never detach a reused device or another mount of the same image.
            try detach(device, artifact: artifact, point: point, home: home, allowUnmounted: true)
            try onFailedMountDetached()
            throw error
        }
    }

    static func volumeDevice(_ data: Data) throws -> String {
        guard let plist = try PropertyListSerialization.propertyList(from: data, format: nil) as? [String: Any],
              let entities = plist["system-entities"] as? [[String: Any]],
              entities.allSatisfy({ $0["mount-point"] == nil }) else { throw Failure.cleanupPending }
        // APFS images also expose a mountable EFI partition.
        let volumes = entities.filter {
            $0["potentially-mountable"] as? Bool == true && $0["content-hint"] as? String != "EFI"
        }
        guard volumes.count == 1, let device = volumes[0]["dev-entry"] as? String,
              device.range(of: #"^/dev/disk[0-9]+(s[0-9]+)*$"#, options: .regularExpression) != nil
        else { throw Failure.cleanupPending }
        return device
    }

    /// Each attempt has its own private point. An unrelated mount of the same installer
    /// gives us no authority to detach it, even when a prior attempt left an intent.
    static func recoveryDevice(_ images: [[String: Any]], artifact: String, point: String) throws -> String? {
        var result: String?
        for image in images {
            guard let entities = image["system-entities"] as? [[String: Any]] else { throw Failure.cleanupPending }
            let sameImage = image["image-path"] as? String == artifact
            if sameImage, !entities.contains(where: { $0["mount-point"] != nil }) {
                // The device is attached without a point. Do not reuse or detach an uncertain device.
                throw Failure.cleanupPending
            }
            for entity in entities where entity["mount-point"] as? String == point {
                guard sameImage, result == nil, let device = entity["dev-entry"] as? String,
                      device.range(of: #"^/dev/disk[0-9]+(s[0-9]+)*$"#, options: .regularExpression) != nil
                else { throw Failure.cleanupPending }
                result = device
            }
        }
        return result
    }

    static func detach(_ device: String, artifact: URL, point: URL, home: URL, allowUnmounted: Bool = false) throws {
        try requireDevice(device, artifact: artifact, point: point, home: home, allowUnmounted: allowUnmounted)
        try DesktopUpdatePlatformCommand.run("/usr/bin/hdiutil", ["detach", device], home: home, finishDespiteCancellation: true)
    }

    private static func requireDevice(
        _ device: String, artifact: URL, point: URL?, home: URL, allowUnmounted: Bool = false
    ) throws {
        let data = try DesktopUpdatePlatformCommand.run(
            "/usr/bin/hdiutil", ["info", "-plist"], home: home, finishDespiteCancellation: true
        )
        guard let plist = try PropertyListSerialization.propertyList(from: data, format: nil) as? [String: Any],
              let images = plist["images"] as? [[String: Any]],
              images.contains(where: { image in
                  guard image["image-path"] as? String == artifact.path, image["writeable"] as? Bool == false,
                        let entities = image["system-entities"] as? [[String: Any]],
                        let volume = entities.first(where: { $0["dev-entry"] as? String == device }),
                        entities.allSatisfy({ $0["mount-point"] == nil || $0["dev-entry"] as? String == device })
                  else { return false }
                  if volume["mount-point"] == nil { return point == nil || allowUnmounted }
                  return point != nil && volume["mount-point"] as? String == point?.path
              }) else { throw Failure.cleanupPending }
    }
}
