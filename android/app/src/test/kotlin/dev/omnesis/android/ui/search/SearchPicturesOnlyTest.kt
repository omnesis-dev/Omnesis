// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.search

import dev.omnesis.android.transport.dto.SearchResponse
import dev.omnesis.android.transport.dto.SearchResultItem
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** When a search offers its matching pictures alone, and how long it keeps to them. */
class SearchPicturesOnlyTest {
    private fun response(imageMatches: Int?, vararg matchedByImage: Boolean) = SearchResponse(
        results = matchedByImage.mapIndexed { i, matched ->
            SearchResultItem(
                documentId = "$i", sourceId = "photos:local", documentType = "photo", title = "Photo $i",
                sourceCreatedAt = "2026-03-04T07:00:00Z", chunkText = "", score = 0.5, imageMatch = matched,
            )
        },
        imageMatches = imageMatches,
    )

    @Test
    fun `pictures are offered only when more match than the top of the list shows`() {
        assertEquals(4, picturesToOffer(response(4, true, false)))
        assertNull(picturesToOffer(response(1, true, false)))
        assertNull(picturesToOffer(response(0, false)))
        assertNull("a gateway that does not count them", picturesToOffer(response(null, true)))
        val belowTheTop = BooleanArray(11) { it == 10 }
        assertEquals(1, picturesToOffer(response(1, *belowTheTop)))
    }

    @Test
    fun `other words start again from every kind of result`() {
        val state = SearchViewModel.State(query = " harbour ", lastQuery = "harbour", imagesOnly = true)
        assertTrue(state.keepsImagesOnly())
        assertFalse(state.copy(query = "receipt").keepsImagesOnly())
        assertFalse(state.copy(imagesOnly = false).keepsImagesOnly())
    }
}
