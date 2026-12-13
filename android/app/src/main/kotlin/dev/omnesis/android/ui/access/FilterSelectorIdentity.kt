// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
package dev.omnesis.android.ui.access

import dev.omnesis.android.transport.dto.*

/**
 * The identity of a filter entry: an item by its field, device and id; a person by the exact set of addresses captured
 * for them. Names are hints only, so a renamed item is the same entry and a new captured address is a new one.
 */
internal fun filterRefKey(ref: FilterRef): String = buildString {
    fun field(value: String) { append(value.length); append(':'); append(value) }
    if (ref.isPerson) {
        append("person:")
        val values = ref.identifiers.orEmpty().distinct().sortedWith(compareBy<FilterIdentifier> { it.type }.thenBy { it.value })
        append(values.size); append(':')
        values.forEach { field(it.type); field(it.value) }
    } else {
        append("item:")
        field(ref.capability); field(ref.field.orEmpty()); field(ref.device.orEmpty()); field(ref.id.orEmpty())
    }
}

/** Later page metadata replaces an earlier hint without changing its selector or row position. */
internal fun mergeFilterOptions(previous: List<FilterOption>, incoming: List<FilterOption>): List<FilterOption> =
    (previous + incoming).associateBy { filterRefKey(it.ref) }.values.toList()

/** A displayed group changes only on an explicit toggle; merely opening it preserves legacy selectors. */
internal val FilterOption.selectionRefs: List<FilterRef> get() = (listOf(ref) + relatedRefs.orEmpty().filter {
    ref.capability == FilterRef.MEMBERSHIP && it.capability == ref.capability && it.field == ref.field && it.device == ref.device
}).distinctBy(::filterRefKey)
internal fun FilterOption.selectedCount(selection: List<FilterRef>): Int {
    val keys = selection.mapTo(mutableSetOf(), ::filterRefKey)
    return selectionRefs.count { filterRefKey(it) in keys }
}
internal fun toggleFilterOption(selection: List<FilterRef>, option: FilterOption): List<FilterRef> {
    val group = option.selectionRefs
    val keys = group.mapTo(mutableSetOf(), ::filterRefKey)
    return if (option.selectedCount(selection) == group.size) selection.filterNot { filterRefKey(it) in keys }
    else selection + group.filter { ref -> selection.none { filterRefKey(it) == filterRefKey(ref) } }
}

/** Parent names disambiguate tree search results unless the main label already names the full path. */
internal fun FilterOption.ancestorHint(): String? {
    val names = path.orEmpty()
    val parents = names.dropLast(1)
    if (parents.isEmpty()) return null
    if (listOf("/", " / ", " › ").any { label == names.joinToString(it) } || label.endsWith("/" + names.joinToString("/"))) return null
    return parents.joinToString(" › ")
}
