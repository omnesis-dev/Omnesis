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

    /// The second of the devices once its access is gone, and what the gateway then says of the source it read.
    static let lostDevice: DeviceRecord = decode("""
    {"id":"dev_travel","name":"travel-laptop","kind":"collector","pairedAt":0,"revokedAt":1,"online":false,"needsPairing":true}
    """)
    static let lostDeviceStatus: SourceSyncStatus = decode("""
    {"sourceId":"notes:local","deviceId":"dev_studio","state":"synced","lastSyncAt":"2026-01-06T09:00:00Z",
     "members":[{"sourceId":"notes:local","deviceId":"dev_studio","state":"synced","lastSyncAt":"2026-01-06T09:00:00Z"},
                {"sourceId":"notes:local","deviceId":"dev_travel","state":"error",
                 "errorMessage":"This device needs to be paired again",
                 "remediation":{"summary":"This device needs to be paired again","steps":["Open Devices"]}}]}
    """)

    /// A source nothing was heard from for too long, with a watch waiting for it.
    static let stoppedStatus: SourceSyncStatus = decode("""
    {"sourceId":"notes:local","deviceId":"dev_studio","state":"synced","lastSyncAt":"2026-01-02T09:00:00Z",
     "currency":{"standard":"vouched","checkedThrough":"2026-01-02T09:00:00Z","vouchedThrough":"2026-01-02T09:00:00Z",
       "stopped":true,"heldWatches":[{"id":"w1","name":"Reply from Maya","dueAt":"2026-01-05T18:00:00Z"}]},
     "notices":[
       {"kind":"holding-watches","severity":"warning","title":"Holding up 1 watch","since":"2026-01-05T18:00:00Z",
        "detail":"“Reply from Maya” has passed a deadline and waits to hear from this source before deciding."},
       {"kind":"stopped","severity":"warning","title":"It has stopped reporting","since":"2026-01-02T09:00:00Z",
        "detail":"Nothing has been read from it for much longer than is usual, so newer data may be missing."}]}
    """)

    /// A shared source one of whose devices went quiet.
    static let quietDeviceStatus: SourceSyncStatus = decode("""
    {"sourceId":"notes:local","deviceId":"dev_studio","state":"synced","lastSyncAt":"2026-01-20T09:00:00Z",
     "currency":{"standard":"vouched","stopped":true},
     "members":[
       {"sourceId":"notes:local","deviceId":"dev_studio","state":"synced","lastSyncAt":"2026-01-20T09:00:00Z","notices":[],
        "currency":{"standard":"vouched","checkedThrough":"2026-01-20T09:00:00Z","vouchedThrough":"2026-01-20T08:00:00Z"}},
       {"sourceId":"notes:local","deviceId":"dev_travel","state":"synced","lastSyncAt":"2026-01-05T09:00:00Z",
        "currency":{"standard":"read","checkedThrough":"2026-01-05T09:00:00Z","stopped":true,"quiet":true},
        "notices":[{"kind":"quiet-device","severity":"warning","title":"Is this device still in use?",
          "detail":"It has sent nothing for two weeks. Omnesis still waits for it, so nothing that depends on this source \
    can be sure that everything has arrived.",
          "steps":["Open Omnesis on the device to let it catch up.",
            "Or choose in Sources to stop waiting for it. Unpairing the device does the same."],
          "since":"2026-01-05T09:00:00Z","actions":["keep-waiting","stop-waiting"]}]}]}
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
