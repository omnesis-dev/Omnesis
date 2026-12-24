// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

#if DEBUG
/// Invented sources and devices for the previews of managing a source.
enum SourceAdminPreviewData {
    static let devices: [DeviceRecord] = decode("""
    [{"id":"dev_studio","name":"studio-mac","kind":"collector","pairedAt":0,"online":true},
     {"id":"dev_travel","name":"travel-laptop","kind":"collector","pairedAt":0,"online":true},
     {"id":"dev_home","name":"home-server","kind":"collector","pairedAt":0,"online":false}]
    """)

    static let partitioned: SourceRecord = record("partitioned", members: ["dev_studio", "dev_travel"])
    static let exclusive: SourceRecord = record("exclusive", members: ["dev_studio"])

    static let descriptor: SerializedDescriptor = decode("""
    {"id":"notes","name":"Notes","description":"Notes kept on a computer.","authType":"none","singleInstance":false,
     "hasAuthFlow":false,"hasDiscover":true,
     "provider":{"id":"notes","name":"Notes"},
     "devices":[{"id":"dev_studio"},{"id":"dev_travel"},{"id":"dev_home"}],"setupGuide":"browser-extension",
     "historyImport":{"label":"Import full history",
       "description":"Reads an unencrypted backup once and adds the messages that are missing.",
       "fields":[{"key":"kind","label":"Backup type","type":"select","required":true,
         "options":[{"value":"folder","label":"Backup folder"},{"value":"export","label":"Exported archive"}]},
        {"key":"path","label":"Backup folder","type":"directory","required":true,
         "help":"The folder that holds the backup, for example /Users/maya/Backups/phone."},
        {"key":"password","label":"Backup password","type":"secret"}]}}
    """)

    static let partitionedOptions = SourceAdminOptions(
        source: partitioned, descriptor: descriptor, devices: devices, thisDeviceId: nil
    )
    static let exclusiveOptions = SourceAdminOptions(
        source: exclusive, descriptor: descriptor, devices: devices, thisDeviceId: nil
    )

    static let status: SourceSyncStatus = decode("""
    {"sourceId":"notes:local","deviceId":"dev_studio","state":"needs-auth","providerId":"notes:maya","lastSyncAt":"2026-01-06T09:00:00Z",
     "members":[{"sourceId":"notes:local","deviceId":"dev_studio","state":"synced","lastSyncAt":"2026-01-06T09:00:00Z"},
                {"sourceId":"notes:local","deviceId":"dev_travel","state":"needs-auth"}]}
    """)

    static let watermark: SourceWatermark = decode("""
    {"sourceId":"notes:local","guarantee":"change-cut","semanticTimeThrough":"2026-01-06T08:55:00Z",
     "observedAt":"2026-01-06T09:00:00Z","committedAt":"2026-01-06T09:00:01Z"}
    """)

    private static func record(_ mode: String, members: [String]) -> SourceRecord {
        SourceRecord(
            id: "notes:local",
            type: "notes",
            accountId: "local",
            deviceId: "dev_studio",
            members: members,
            multiDeviceMode: mode,
            resyncModes: ["in-place", "from-scratch"]
        )
    }

    private static func decode<T: Decodable>(_ json: String) -> T {
        do {
            return try JSONDecoder().decode(T.self, from: Data(json.utf8))
        } catch {
            fatalError("Invalid preview data: \(error)")
        }
    }
}
#endif
