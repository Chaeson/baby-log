package com.twinlog.api.integration

import org.junit.jupiter.api.Test
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.test.context.SpringBootTest
import org.springframework.boot.test.context.TestConfiguration
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc
import org.springframework.context.annotation.Bean
import org.springframework.context.annotation.Import
import org.springframework.context.annotation.Primary
import org.springframework.http.MediaType
import org.springframework.test.web.servlet.MockMvc
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post
import org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath
import org.springframework.test.web.servlet.result.MockMvcResultMatchers.status
import tools.jackson.databind.ObjectMapper
import java.time.Clock
import java.time.Instant
import java.time.ZoneOffset

@SpringBootTest
@AutoConfigureMockMvc
@Import(NextScopeClockConfiguration::class)
class NextScopeIntegrationTest(
    @Autowired private val mvc: MockMvc,
    @Autowired private val mapper: ObjectMapper,
) {
    @Test
    fun `twins share formula inventory while feeding keeps burp and memo`() {
        val setup = setupFamily()
        val familyId = setup.familyId
        val firstChildId = setup.firstChildId
        val secondChildId = setup.secondChildId

        val productId = json(
            post("/api/v1/families/$familyId/formula-products"),
            """{"name":"테스트 분유","canWeightG":800.0,"scoopWeightG":4.3,"waterMlPerScoop":30}""",
        )["id"].asString()
        val canId = json(
            post("/api/v1/families/$familyId/formula-cans"),
            """{"productId":"$productId"}""",
        )["id"].asString()

        mvc.perform(
            post("/api/v1/events/feedings")
                .contentType(MediaType.APPLICATION_JSON)
                .content(
                    """{"childId":"$firstChildId","amountMl":120,"burped":true,"memo":"트림 잘함"}""",
                ),
        )
            .andExpect(status().isCreated)
            .andExpect(jsonPath("$.burped").value(true))
            .andExpect(jsonPath("$.memo").value("트림 잘함"))
            .andExpect(jsonPath("$.formulaCanId").value(canId))
            .andExpect(jsonPath("$.estimatedPowderUsedG").value(17.2))

        json(
            post("/api/v1/events/feedings"),
            """{"childId":"$secondChildId","amountMl":90,"burped":false}""",
        )

        mvc.perform(get("/api/v1/families/$familyId/formula-inventory"))
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.activeCan.id").value(canId))
            .andExpect(jsonPath("$.activeCan.estimatedUsedG").value(30.1))
            .andExpect(jsonPath("$.activeCan.estimatedRemainingG").value(769.9))
            .andExpect(jsonPath("$.activeCan.todayEstimatedUsedG").value(30.1))

        mvc.perform(
            post("/api/v1/families/$familyId/formula-cans/$canId/adjustments")
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"targetRemainingG":750.0,"reason":"실측 보정"}"""),
        )
            .andExpect(status().isCreated)
            .andExpect(jsonPath("$.estimatedRemainingG").value(750.0))

        mvc.perform(
            post("/api/v1/families/$familyId/formula-products")
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"name":"잘못된 제품","canWeightG":800,"scoopWeightG":0,"waterMlPerScoop":30}"""),
        ).andExpect(status().isBadRequest)

        mvc.perform(post("/api/v1/families/$familyId/formula-cans/$canId/close"))
            .andExpect(status().isNoContent)
        mvc.perform(get("/api/v1/families/$familyId/formula-inventory"))
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.activeCan").doesNotExist())
    }

    @Test
    fun `caregivers can record and read health and growth history`() {
        val setup = setupFamily()
        val familyId = setup.familyId
        val childId = setup.firstChildId

        mvc.perform(
            post("/api/v1/families/$familyId/health/temperatures")
                .contentType(MediaType.APPLICATION_JSON)
                .content(
                    """{"childId":"$childId","temperatureC":38.1,"site":"EAR","occurredAt":"2026-08-31T10:00:00Z","memo":"오른쪽 귀"}""",
                ),
        )
            .andExpect(status().isCreated)
            .andExpect(jsonPath("$.temperatureC").value(38.1))
            .andExpect(jsonPath("$.site").value("EAR"))
            .andExpect(jsonPath("$.memo").value("오른쪽 귀"))

        mvc.perform(
            post("/api/v1/families/$familyId/health/medications")
                .contentType(MediaType.APPLICATION_JSON)
                .content(
                    """{"childId":"$childId","name":"처방약","dose":2.5,"doseUnit":"ML","occurredAt":"2026-08-31T10:10:00Z","memo":"보호자 입력"}""",
                ),
        )
            .andExpect(status().isCreated)
            .andExpect(jsonPath("$.name").value("처방약"))
            .andExpect(jsonPath("$.dose").value(2.5))

        mvc.perform(
            post("/api/v1/families/$familyId/health/symptoms")
                .contentType(MediaType.APPLICATION_JSON)
                .content(
                    """{"childId":"$childId","category":"기침","occurredAt":"2026-08-31T10:20:00Z","memo":"보호자가 관찰한 내용"}""",
                ),
        ).andExpect(status().isCreated)

        mvc.perform(
            get("/api/v1/families/$familyId/health-records")
                .queryParam("from", "2026-08-31T00:00:00Z")
                .queryParam("to", "2026-09-01T00:00:00Z")
                .queryParam("childId", childId),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.records.length()").value(3))
            .andExpect(jsonPath("$.records[0].type").value("SYMPTOM"))
            .andExpect(jsonPath("$.records[1].type").value("MEDICATION"))
            .andExpect(jsonPath("$.records[2].type").value("TEMPERATURE"))

        mvc.perform(
            post("/api/v1/families/$familyId/growth-measurements")
                .contentType(MediaType.APPLICATION_JSON)
                .content(
                    """{"childId":"$childId","measuredOn":"2026-08-31","weightKg":8.2,"heightCm":68.5,"headCircumferenceCm":43.0}""",
                ),
        )
            .andExpect(status().isCreated)
            .andExpect(jsonPath("$.ageDays").value(243))
            .andExpect(jsonPath("$.weightKg").value(8.2))

        mvc.perform(get("/api/v1/families/$familyId/growth-measurements").queryParam("childId", childId))
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.measurements.length()").value(1))
            .andExpect(jsonPath("$.measurements[0].heightCm").value(68.5))

        mvc.perform(get("/api/v1/families/$familyId/insights").queryParam("days", "1"))
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.children[0].days[0].ageDays").value(243))
    }

    private fun setupFamily(): SetupIds {
        val setup = json(
            post("/api/v1/families/setup"),
            """
            {
              "name":"다음 범위 테스트",
              "children":[
                {"name":"첫째","birthOrder":1,"birthDate":"2026-01-01"},
                {"name":"둘째","birthOrder":2,"birthDate":"2026-01-01"}
              ]
            }
            """.trimIndent(),
        )
        return SetupIds(
            familyId = setup["family"]["id"].asString(),
            firstChildId = setup["children"][0]["id"].asString(),
            secondChildId = setup["children"][1]["id"].asString(),
        )
    }

    private fun json(request: org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder, body: String) =
        mapper.readTree(
            mvc.perform(request.contentType(MediaType.APPLICATION_JSON).content(body))
                .andExpect(status().isCreated)
                .andReturn().response.contentAsString,
        )

    private data class SetupIds(val familyId: String, val firstChildId: String, val secondChildId: String)
}

@TestConfiguration(proxyBeanMethods = false)
class NextScopeClockConfiguration {
    @Bean
    @Primary
    fun fixedNextScopeClock(): Clock = Clock.fixed(Instant.parse("2026-08-31T12:00:00Z"), ZoneOffset.UTC)
}
