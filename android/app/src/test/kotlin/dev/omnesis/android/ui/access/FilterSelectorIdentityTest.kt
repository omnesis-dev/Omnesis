// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
package dev.omnesis.android.ui.access

import dev.omnesis.android.transport.dto.*
import org.junit.Assert.*
import org.junit.Test

class FilterSelectorIdentityTest {
    private fun folder(id: String, device: String? = null) = FilterRef.item(FilterRef.TREE, "extra.projectDir", id, device)
    @Test fun renamingAHintNeverChangesAStableEntry() {
        val option = FilterOption(folder("~/work"), "~/work", "work", 1)
        assertEquals(filterRefKey(option.ref), filterRefKey(option.copy(label = "Renamed", shortLabel = "renamed").ref))
        assertNotEquals(filterRefKey(option.ref), filterRefKey(option.ref.copy(field = "extra.folderId")))
    }
    @Test fun theSamePathOnTwoDevicesIsTwoEntriesAndAWholeDeviceIsItsOwn() {
        assertNotEquals(filterRefKey(folder("~/work", "dev_studio")), filterRefKey(folder("~/work", "dev_travel")))
        assertNotEquals(filterRefKey(folder("", "dev_studio")), filterRefKey(folder("~/work", "dev_studio")))
        assertTrue(folder("", "dev_studio").isDevice)
        assertFalse(folder("~/work", "dev_studio").isDevice)
    }
    @Test fun capturedIdentifiersAreAnExactSetAndNeverFollowAPersonOrSuperset() {
        val first = FilterIdentifier("email", "reader@example.org")
        val second = FilterIdentifier("phone", "+15550100123")
        val ref = FilterRef.person("Reader", listOf(first, second))
        assertEquals(filterRefKey(ref), filterRefKey(ref.copy(label = "Renamed", identifiers = listOf(second, first, first))))
        assertNotEquals(filterRefKey(ref), filterRefKey(ref.copy(identifiers = listOf(first, second, FilterIdentifier("email", "other@example.org")))))
    }
    @Test fun opaqueIdContentsCannotCollideWithKeySeparators() {
        assertNotEquals(filterRefKey(FilterRef.item(FilterRef.MEMBERSHIP, "a", "1:b")), filterRefKey(FilterRef.item(FilterRef.MEMBERSHIP, "a:1", "b")))
    }
    @Test fun pageDedupKeepsLatestHintsAndDistinctIdsWithEqualNames() {
        val original = FilterOption(folder("first"), "Before", count = 1)
        val renamed = original.copy(label = "Workspace", count = 2)
        val different = renamed.copy(ref = renamed.ref.copy(id = "second"))
        assertEquals(listOf(renamed, different), mergeFilterOptions(listOf(original), listOf(renamed, different)))
    }
    @Test fun explicitGroupToggleCompletesPartialLegacySelectionAndThenRemovesWholeGroup() {
        val old = FilterRef.item(FilterRef.MEMBERSHIP, "extra.labelIds", "old-id")
        val newer = old.copy(id = "new-id")
        val untouched = folder("another-device", "dev_travel")
        val group = FilterOption(newer, "Workspace", relatedRefs = listOf(old, newer))
        val saved = listOf(old, untouched)
        assertEquals(1, group.selectedCount(saved))
        assertEquals(listOf(old, untouched), saved) // Listing alone never rewrites the saved selectors.
        val completed = toggleFilterOption(saved, group)
        assertEquals(listOf(old, untouched, newer), completed)
        assertEquals(2, group.selectedCount(completed))
        assertEquals(listOf(untouched), toggleFilterOption(completed, group))
        assertEquals(listOf(newer, old), toggleFilterOption(emptyList(), group))
    }
    @Test fun aliasesNeverBroadenToAnotherFieldDeviceOrCapability() {
        val ref = FilterRef.item(FilterRef.MEMBERSHIP, "extra.labelIds", "main", "dev_studio")
        val alias = ref.copy(id = "alias")
        val row = FilterOption(ref, "Workshop", relatedRefs = listOf(alias, alias, ref.copy(field = "extra.chatId"),
            ref.copy(device = "dev_travel"), FilterRef.person("Maya", listOf(FilterIdentifier("email", "maya@example.org"))),
            ref.copy(capability = FilterRef.TREE)))
        assertEquals(listOf(ref, alias), row.selectionRefs)
        assertEquals(listOf(ref, alias), toggleFilterOption(emptyList(), row))
        val tree = FilterOption(folder("primary"), "Folder", relatedRefs = listOf(folder("alias")))
        assertEquals(listOf(tree.ref), tree.selectionRefs)
    }
    @Test fun ancestryDoesNotRepeatAFullPathLabel() {
        val row = FilterOption(folder("folder"), "Reports", path = listOf("Workspace", "Reports"))
        assertEquals("Workspace", row.ancestorHint())
        assertNull(row.copy(label = "Workspace / Reports").ancestorHint())
        assertNull(row.copy(label = "/Workspace/Reports").ancestorHint())
    }
}
