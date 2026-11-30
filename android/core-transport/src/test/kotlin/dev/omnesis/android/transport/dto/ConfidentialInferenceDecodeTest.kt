// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.dto

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The confidential-inference signals of `GET /admin/models`: a provider
 * preset's `confidential` block, a backend's `confidential` attestation and a
 * model display's `confidential` flag. Each is optional; an older gateway
 * omits them all and everything reads as not confidential.
 */
class ConfidentialInferenceDecodeTest {

    private val confidentialOverview = """
        {
          "presets": [
            {
              "id": "tinfoil",
              "name": "Tinfoil",
              "kind": "cloud",
              "defaultUrl": "https://inference.example.com",
              "confidential": {
                "provider": "tinfoil",
                "enclaveUrl": "https://enclave.example.com",
                "configRepo": "example/confidential-router"
              }
            },
            { "id": "openai", "name": "OpenAI", "kind": "cloud", "defaultUrl": "https://api.openai.com" }
          ],
          "decisionProviders": [
            { "id": "sealed-decide", "name": "Sealed Decide", "confidential": { "provider": "tinfoil" } }
          ],
          "inference": {
            "backends": {
              "tinfoil": {
                "type": "http",
                "status": "ok",
                "url": "https://inference.example.com",
                "confidential": { "provider": "tinfoil", "state": "verified", "measurement": "ignored" }
              },
              "northstar": { "type": "http", "status": "ok", "url": "https://ocr.example/v1" }
            }
          },
          "assignmentDisplays": {
            "agent": {
              "providerId": "tinfoil",
              "providerLabel": "Tinfoil",
              "modelName": "deepseek-v4-1-flash",
              "available": true,
              "configured": true,
              "confidential": true
            },
            "ocr": {
              "providerId": "northstar",
              "providerLabel": "Studio Northstar",
              "modelName": "dots-ocr",
              "available": true,
              "configured": true
            }
          },
          "recentModels": {
            "agent": [
              {
                "assignment": "tinfoil/deepseek-v4-1-flash",
                "providerId": "tinfoil",
                "providerLabel": "Tinfoil",
                "modelName": "deepseek-v4-1-flash",
                "apply": { "type": "assign", "value": "tinfoil/deepseek-v4-1-flash" },
                "confidential": true
              }
            ]
          }
        }
    """.trimIndent()

    @Test
    fun decodesAConfidentialPreset() {
        val overview = OmnesisJson.decodeFromString<ModelsOverview>(confidentialOverview)
        val tinfoil = overview.presets.first { it.id == "tinfoil" }
        assertTrue(tinfoil.isConfidential)
        assertEquals(
            ConfidentialPreset(
                provider = "tinfoil",
                enclaveUrl = "https://enclave.example.com",
                configRepo = "example/confidential-router",
            ),
            tinfoil.confidential,
        )
        assertTrue(overview.decisionProviders.single().isConfidential)
        assertEquals("tinfoil", overview.decisionProviders.single().confidential?.provider)
    }

    @Test
    fun aPresetWithoutTheBlockIsNotConfidential() {
        val overview = OmnesisJson.decodeFromString<ModelsOverview>(confidentialOverview)
        val openai = overview.presets.first { it.id == "openai" }
        assertFalse(openai.isConfidential)
        assertNull(openai.confidential)
    }

    @Test
    fun decodesAConfidentialBackendWithItsAttestationState() {
        val backends = OmnesisJson.decodeFromString<ModelsOverview>(confidentialOverview).inference.backends
        val tinfoil = backends.getValue("tinfoil")
        assertTrue(tinfoil.isConfidential)
        assertEquals(BackendConfidentialStatus(provider = "tinfoil", state = "verified"), tinfoil.confidential)
        assertFalse(backends.getValue("northstar").isConfidential)
    }

    @Test
    fun keepsAnUnknownAttestationStateAsSent() {
        val status = OmnesisJson.decodeFromString<BackendStatus>(
            """{"type":"http","status":"ok","confidential":{"provider":"tinfoil","state":"revalidating"}}""",
        )
        assertTrue(status.isConfidential)
        assertEquals("revalidating", status.confidential?.state)
    }

    @Test
    fun decodesTheModelDisplayFlag() {
        val overview = OmnesisJson.decodeFromString<ModelsOverview>(confidentialOverview)
        assertTrue(overview.assignmentDisplays.getValue("agent").confidential)
        assertFalse(overview.assignmentDisplays.getValue("ocr").confidential)
        assertTrue(overview.recentModels.getValue("agent").single().confidential)
    }

    @Test
    fun theAgentModelRouteCarriesTheFlagToo() {
        val display = OmnesisJson.decodeFromString<ModelDisplay>(
            """{"providerId":"tinfoil","providerLabel":"Tinfoil","modelName":"nomic-embed-text","configured":true,"confidential":true}""",
        )
        assertTrue(display.confidential)
    }

    @Test
    fun anOlderGatewayWithoutAnySignalReadsAsNotConfidential() {
        val overview = OmnesisJson.decodeFromString<ModelsOverview>(
            """
            {
              "presets": [{ "id": "openai", "name": "OpenAI", "defaultUrl": "https://api.openai.com" }],
              "inference": { "backends": { "northstar": { "type": "http", "status": "ok", "url": "https://ocr.example/v1" } } },
              "assignmentDisplays": {
                "agent": { "providerId": "northstar", "providerLabel": "Studio Northstar", "modelName": "llama-vision-8b" }
              },
              "recentModels": {
                "agent": [{ "assignment": "northstar/llama-vision-8b", "apply": { "type": "assign", "value": "northstar/llama-vision-8b" } }]
              }
            }
            """.trimIndent(),
        )
        assertFalse(overview.presets.single().isConfidential)
        assertFalse(overview.inference.backends.getValue("northstar").isConfidential)
        assertFalse(overview.assignmentDisplays.getValue("agent").confidential)
        assertFalse(overview.recentModels.getValue("agent").single().confidential)
    }
}
