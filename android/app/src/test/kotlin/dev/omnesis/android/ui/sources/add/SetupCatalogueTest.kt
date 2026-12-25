// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.sources.add

import dev.omnesis.android.R
import dev.omnesis.android.transport.dto.OmnesisJson
import dev.omnesis.android.transport.sourcesetup.HostDevice
import dev.omnesis.android.transport.sourcesetup.ListedSource
import dev.omnesis.android.transport.sourcesetup.SourceFormField
import dev.omnesis.android.transport.sourcesetup.SourceHost
import dev.omnesis.android.transport.sourcesetup.SourceOffer
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** What the catalogue says of a type that is there already, and what its page leaves to its setup. */
class SetupCatalogueTest {
    private val studio = HostDevice("studio", "Studio", "collector", online = true)
    private val laptop = HostDevice("laptop", "Laptop", "collector", online = true)
    private val mail = SourceOffer("mail", "Example Mail", SourceOffer.Provider("example", "Example"), hosts = listOf(SourceHost("studio", "Studio")))
    private val single = mail.copy(singleInstance = true)
    private val folder = SourceFormField("path", "Folder", "path", isMemberScoped = true, required = true)
    private val mine = ListedSource("mail:me", deviceId = "studio")

    private fun catalogue(offer: SourceOffer, vararg sources: ListedSource, devices: List<HostDevice> = listOf(studio, laptop)) =
        SetupCatalogue(listOf(offer), sources.toList(), devices)

    private fun SetupCatalogue.label() = tiles().single().label

    private fun SetupCatalogue.page(canMove: Boolean = false, hasSettings: Boolean = true) = pageSetup("mail", canMove, hasSettings)

    @Test
    fun `a type says how much of it there is`() {
        assertNull(catalogue(mail).label())
        assertEquals(words(R.string.add_source_tile_added), catalogue(mail, mine).label())
        val paused = mine.copy(enabled = false)
        assertEquals(words(R.string.add_source_tile_paused), catalogue(mail, paused).label())
        val team = ListedSource("mail:team", deviceId = "laptop")
        assertEquals(Words.Counted(R.plurals.add_source_tile_accounts, 2), catalogue(mail, paused, team).label())
        assertEquals(words(R.string.add_source_tile_paused), catalogue(mail, paused, team.copy(enabled = false)).label())
    }

    @Test
    fun `history alone does not count as added`() {
        val json = """{"id":"mail:me","type":"mail","accountId":"me","deviceId":"studio","enabled":false,"archived":true}"""
        val archived = checkNotNull(ListedSource.from(OmnesisJson.parseToJsonElement(json).jsonObject))
        for (offer in listOf(mail, single)) {
            assertEquals(emptyList<ListedSource>(), catalogue(offer, archived).tiles().single().sources)
            assertEquals(SourceSetupState.Add, catalogue(offer, archived).state(offer))
        }
    }

    @Test
    fun `another account is offered where a type takes several`() {
        assertEquals(SourcePageSetup(NextSetup.Account), catalogue(mail, mine).page())
    }

    @Test
    fun `a companion is set up on another device whatever is there`() {
        val web = single.copy(pushBased = true, hasSetupGuide = true, hosts = emptyList())
        val catalogue = catalogue(web, mine.copy(deviceId = "browser"))
        assertEquals(words(R.string.add_source_tile_added), catalogue.label())
        assertEquals(NextSetup.Device, catalogue.page().next)
    }

    @Test
    fun `a computer that is still free can be set up, which also joins the source there is`() {
        val hosts = listOf(SourceHost("studio", "Studio"), SourceHost("laptop", "Laptop"))
        assertEquals(SourcePageSetup(NextSetup.Device, coversJoin = true), catalogue(single.copy(hosts = hosts), mine).page())
    }

    @Test
    fun `a device joins through the setup only when it brings values of its own`() {
        val shared = mine.copy(multiDeviceMode = "partitioned", joinCandidates = listOf("laptop"))
        assertEquals(SourcePageSetup(), catalogue(single, shared).page())
        assertEquals(
            SourcePageSetup(NextSetup.Device, coversJoin = true),
            catalogue(single.copy(params = listOf(folder)), shared).page(),
        )
    }

    @Test
    fun `sharing a source its type allows several computers for goes through the setup`() {
        assertEquals(SourcePageSetup(NextSetup.Device, coversJoin = true), catalogue(single.copy(multiDeviceMode = "partitioned"), mine).page())
    }

    @Test
    fun `moving stays with the page, unless the page cannot`() {
        val movable = catalogue(single, mine)
        assertEquals(SourcePageSetup(), movable.page(canMove = true))
        assertEquals(SourcePageSetup(NextSetup.Device), movable.page(canMove = false))
    }

    @Test
    fun `each device's settings go through the setup for want of a settings page`() {
        val offer = single.copy(params = listOf(folder), multiDeviceMode = "partitioned")
        val catalogue = catalogue(offer, mine.copy(multiDeviceMode = "partitioned"), devices = listOf(studio))
        assertEquals(SourcePageSetup(), catalogue.page(hasSettings = true))
        assertEquals(SourcePageSetup(coversSettings = true), catalogue.page(hasSettings = false))
    }

    @Test
    fun `a source only its own app feeds offers no setup, and neither does one no computer describes`() {
        assertEquals(SourcePageSetup(), catalogue(mail.copy(pushBased = true), mine).page())
        assertEquals(SourcePageSetup(), SetupCatalogue(sources = listOf(mine)).page())
    }
}
