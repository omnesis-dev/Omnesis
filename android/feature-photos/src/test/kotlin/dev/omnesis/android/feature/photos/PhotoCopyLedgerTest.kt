// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.feature.photos

import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class PhotoCopyLedgerTest {
    @get:Rule val folder = TemporaryFolder()

    private lateinit var file: File

    @Before fun setUp() { file = File(folder.root, "sub/copies") }

    private fun asset(id: String, modified: Long = 100) = PhotoAssetRef(id, 100, modified, false, "content://media/$id")

    private fun opened(scope: String = "phone|1|0") = PhotoCopyLedger(file).also { it.open(scope) }

    @Test
    fun what_was_sent_is_remembered_by_the_next_launch() {
        opened().settle(asset("1"))
        val next = opened()
        assertFalse(next.needsCopy(asset("1"), 0))
        assertTrue(next.needsCopy(asset("2"), 0))
    }

    @Test
    fun an_edited_photo_needs_a_new_copy_unless_its_document_was_deleted_for_good() {
        val ledger = opened()
        ledger.settle(asset("1"))
        ledger.settleForGood(asset("2"))
        assertTrue(ledger.needsCopy(asset("1", modified = 200), 0))
        assertFalse(ledger.needsCopy(asset("2", modified = 200), 0))
        assertFalse(opened().needsCopy(asset("2", modified = 200), 0))
    }

    @Test
    fun a_postponed_photo_comes_back_at_its_time() {
        opened().postpone(asset("1"), retryAtSec = 500)
        val next = opened()
        assertFalse(next.needsCopy(asset("1"), 499))
        assertTrue(next.needsCopy(asset("1"), 500))
        assertTrue(next.needsCopy(asset("1", modified = 200), 0))
    }

    @Test
    fun each_photo_stands_somewhere() {
        val ledger = opened()
        ledger.settle(asset("1"))
        ledger.postpone(asset("2"), retryAtSec = 500)
        ledger.refuse(asset("3"))
        ledger.settleForGood(asset("4"))
        for (known in listOf(ledger, opened())) {
            assertEquals(PhotoCopyLedger.Standing.SENT, known.standing(asset("1"), 0))
            assertEquals(PhotoCopyLedger.Standing.LATER, known.standing(asset("2"), 0))
            assertEquals(PhotoCopyLedger.Standing.REFUSED, known.standing(asset("3"), Long.MAX_VALUE - 1))
            assertEquals(PhotoCopyLedger.Standing.NEEDED, known.standing(asset("3", modified = 200), 0))
            assertEquals(PhotoCopyLedger.Standing.REFUSED, known.standing(asset("4", modified = 200), 0))
            assertEquals(PhotoCopyLedger.Standing.NEEDED, known.standing(asset("5"), 0))
        }
    }

    @Test
    fun another_scope_starts_over() {
        opened("phone|1|0").settle(asset("1"))
        val next = PhotoCopyLedger(file)
        assertFalse(next.open("phone|2|0"))
        assertTrue(next.needsCopy(asset("1"), 0))
        assertTrue(PhotoCopyLedger(file).open("phone|2|0"))
    }

    @Test
    fun a_line_cut_short_costs_only_itself() {
        opened().settle(asset("1"))
        file.appendText("\n2")
        opened().settle(asset("3"))
        val next = opened()
        assertFalse(next.needsCopy(asset("1"), 0))
        assertTrue(next.needsCopy(asset("2"), 0))
        assertFalse(next.needsCopy(asset("3"), 0))
    }

    @Test
    fun clearing_forgets_and_drops_what_a_running_pass_still_reports() {
        val ledger = opened()
        ledger.settle(asset("1"))
        ledger.clear()
        ledger.settle(asset("2"))
        assertFalse(file.exists())
        val next = opened()
        assertTrue(next.needsCopy(asset("1"), 0))
        assertTrue(next.needsCopy(asset("2"), 0))
    }
}
