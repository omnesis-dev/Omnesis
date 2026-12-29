// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.search

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import dev.omnesis.android.designsystem.theme.OmnesisTheme
import dev.omnesis.android.screenshots.DrawnPictures
import dev.omnesis.android.transport.ws.DeviceSocket.ConnectionState
import dev.omnesis.android.sources.SourceCatalog
import dev.omnesis.android.transport.dto.SearchResponse
import dev.omnesis.android.transport.dto.SearchResultItem
import dev.omnesis.android.ui.document.DocumentPictures
import dev.omnesis.android.ui.document.LocalDocumentPictures
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** When a search offers its matching pictures alone, and how long it keeps to them. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class SearchPicturesOnlyTest {
    @get:Rule val compose = createComposeRule()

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
    fun `the offer is made only where documents show their pictures`() {
        val found = response(4, true, false)
        val state = SearchViewModel.State(
            query = "harbour", lastQuery = "harbour", hasSearched = true,
            status = SearchViewModel.Status.Results(found.results, 12.0, found),
        )
        var pictures by mutableStateOf<DocumentPictures?>(null)
        compose.setContent {
            CompositionLocalProvider(LocalDocumentPictures provides pictures) {
                OmnesisTheme(darkTheme = false) {
                    SearchContent(
                        state = state, connection = ConnectionState.Connected("d1", "Studio Northstar", listOf("read")),
                        onOpenMenu = {}, onQueryChange = {}, onSearch = {}, onOpenDocument = {}, catalog = SourceCatalog(), onClear = {},
                    )
                }
            }
        }
        compose.onNodeWithTag("search.imageMatches").assertDoesNotExist()
        compose.runOnIdle { pictures = DrawnPictures() }
        compose.onNodeWithTag("search.imageMatches").assertExists()
    }

    @Test
    fun `other words start again from every kind of result`() {
        val state = SearchViewModel.State(query = " harbour ", lastQuery = "harbour", imagesOnly = true)
        assertTrue(state.keepsImagesOnly())
        assertFalse(state.copy(query = "receipt").keepsImagesOnly())
        assertFalse(state.copy(imagesOnly = false).keepsImagesOnly())
    }
}
