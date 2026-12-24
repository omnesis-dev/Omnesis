// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.sources

import dev.omnesis.android.transport.SettingDraft
import dev.omnesis.android.transport.SHARED_SETTINGS_SCOPE
import dev.omnesis.android.transport.SettingGroup
import dev.omnesis.android.transport.dto.SettingValue
import dev.omnesis.android.transport.dto.SourceSettingField
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** What the settings screen says about each setting, in the iOS app's words. */
class SourceSettingsCopyTest {
    private fun field(change: String? = null, readOnly: String? = null, kind: String = "string") =
        SourceSettingField(name = "x", kind = kind, label = "X", change = change, readOnly = readOnly)

    @Test fun origins() {
        assertEquals("Set for this source", SourceSettingsCopy.origin("source"))
        assertEquals("Inherited from all sources of this type", SourceSettingsCopy.origin("type"))
        assertEquals("Inherited from all sources", SourceSettingsCopy.origin("all-sources"))
        assertEquals("Inherited from data retention", SourceSettingsCopy.origin("retention"))
        assertEquals("Set on this device", SourceSettingsCopy.origin("device"))
        assertEquals("Default", SourceSettingsCopy.origin("default"))
        assertEquals("Default", SourceSettingsCopy.origin("something-new"))
    }

    @Test fun what_changing_does() {
        assertEquals("Applies from the next sync.", SourceSettingsCopy.change(field("next-sync")))
        assertEquals("Applies to new items; a resync updates the ones already here.", SourceSettingsCopy.change(field("resync")))
        assertEquals("Defines this source. To use another value, add another source.", SourceSettingsCopy.change(field("fixed", "fixed")))
        assertEquals("The source does not say what changing it does.", SourceSettingsCopy.change(field()))
        assertEquals("Update Omnesis to change this setting.", SourceSettingsCopy.change(field(readOnly = "unknown-kind", kind = "color")))
        assertEquals("Update the app to change this setting.", SourceSettingsCopy.change(field(kind = "color")))
        assertEquals("Connect a device that reads this source to change it.", SourceSettingsCopy.change(field(readOnly = "unavailable")))
    }

    @Test fun a_setting_says_only_what_the_owner_needs() {
        val plain = field("next-sync")
        assertEquals(null, SourceSettingsCopy.meta(plain, SettingValue(origin = "default"), draft = null, editable = true))
        assertEquals("Inherited from all sources", SourceSettingsCopy.meta(plain, SettingValue(origin = "all-sources"), draft = null, editable = true))
        assertTrue(
            SourceSettingsCopy.meta(plain, null, SettingDraft.Text("5"), editable = true).orEmpty().endsWith("Applies from the next sync."),
        )
    }

    @Test fun read_only_values() {
        assertEquals("Stored", SourceSettingsCopy.readOnlyValue(SettingValue(origin = "source", secretSet = true)))
        assertEquals("—", SourceSettingsCopy.readOnlyValue(SettingValue(origin = "default", secretSet = false)))
        assertEquals("—", SourceSettingsCopy.readOnlyValue(null))
        assertEquals("On", SourceSettingsCopy.readOnlyValue(SettingValue(JsonPrimitive(true))))
        assertEquals("a, b", SourceSettingsCopy.readOnlyValue(SettingValue(JsonArray(listOf(JsonPrimitive("a"), JsonPrimitive("b"))))))
        assertEquals("30", SourceSettingsCopy.readOnlyValue(SettingValue(JsonPrimitive(30))))
        assertEquals("true", SourceSettingsCopy.readOnlyValue(SettingValue(JsonPrimitive("true"))))
    }

    @Test fun an_unset_switch_names_what_it_inherits() {
        assertEquals("Inherited (On)", SourceSettingsCopy.unsetChoice(true))
        assertEquals("Inherited (Off)", SourceSettingsCopy.unsetChoice(false))
        assertEquals("Source default", SourceSettingsCopy.unsetChoice(null))
        assertEquals("The source was not read again: Its data is only pushed.", SourceSettingsCopy.resyncRefused("Its data is only pushed."))
    }

    @Test fun group_titles() {
        fun device(online: Boolean) = SettingGroup("device:d", "d", SettingGroup.Kind.DEVICE, "laptop-2", online, emptyList(), emptyMap())
        assertEquals("On laptop-2", SourceSettingsCopy.groupTitle(device(true)))
        assertEquals("On laptop-2 (offline)", SourceSettingsCopy.groupTitle(device(false)))
        assertEquals(
            "This source",
            SourceSettingsCopy.groupTitle(SettingGroup("shared:source", SHARED_SETTINGS_SCOPE, SettingGroup.Kind.SOURCE, fields = emptyList(), values = emptyMap())),
        )
        assertEquals(
            "Omnesis settings",
            SourceSettingsCopy.groupTitle(SettingGroup("shared:omnesis", SHARED_SETTINGS_SCOPE, SettingGroup.Kind.OMNESIS, fields = emptyList(), values = emptyMap())),
        )
    }
}
