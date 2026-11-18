package com.twinlog.api.health

import com.twinlog.api.auth.FamilyAccess
import com.twinlog.api.common.InvalidRequestException
import com.twinlog.api.common.ResourceNotFoundException
import com.twinlog.api.family.domain.ChildEntity
import com.twinlog.api.family.domain.FamilyEntity
import com.twinlog.api.family.infrastructure.ChildJpaRepository
import jakarta.persistence.*
import jakarta.validation.Valid
import jakarta.validation.constraints.*
import org.springframework.data.jpa.repository.JpaRepository
import org.springframework.data.jpa.repository.Query
import org.springframework.data.repository.query.Param
import org.springframework.http.HttpStatus
import org.springframework.stereotype.Service
import org.springframework.transaction.annotation.Transactional
import org.springframework.web.bind.annotation.*
import java.math.BigDecimal
import java.time.Clock
import java.time.Duration
import java.time.Instant
import java.util.UUID

enum class HealthRecordType { TEMPERATURE, MEDICATION, SYMPTOM }
enum class TemperatureSite { EAR, FOREHEAD, ARMPIT, ORAL, RECTAL, OTHER }
enum class DoseUnit { ML, MG, TABLET, DROP, OTHER }

@Entity
@Table(name = "health_records")
class HealthRecordEntity(
    @ManyToOne(fetch = FetchType.LAZY, optional = false) @JoinColumn(name = "family_id") val family: FamilyEntity,
    @ManyToOne(fetch = FetchType.LAZY, optional = false) @JoinColumn(name = "child_id") val child: ChildEntity,
    @Enumerated(EnumType.STRING) @Column(name = "record_type", nullable = false, length = 20) val type: HealthRecordType,
    @Column(name = "occurred_at", nullable = false) val occurredAt: Instant,
    @Column(name = "temperature_c", precision = 4, scale = 1) val temperatureC: BigDecimal? = null,
    @Enumerated(EnumType.STRING) @Column(name = "temperature_site", length = 20) val temperatureSite: TemperatureSite? = null,
    @Column(name = "medication_name", length = 100) val medicationName: String? = null,
    @Column(precision = 10, scale = 3) val dose: BigDecimal? = null,
    @Enumerated(EnumType.STRING) @Column(name = "dose_unit", length = 20) val doseUnit: DoseUnit? = null,
    @Column(name = "symptom_category", length = 100) val symptomCategory: String? = null,
    @Column(length = 1000) val memo: String? = null,
    @Column(name = "created_by_user_id") val createdByUserId: UUID? = null,
    @Column(name = "created_at", nullable = false, updatable = false) val createdAt: Instant,
    @Id @GeneratedValue(strategy = GenerationType.UUID) var id: UUID? = null,
)

interface HealthRecordRepository : JpaRepository<HealthRecordEntity, UUID> {
    @Query(
        """
        select r from HealthRecordEntity r join fetch r.child
        where r.family.id = :familyId and r.occurredAt >= :from and r.occurredAt < :to
          and (:childId is null or r.child.id = :childId)
        order by r.occurredAt desc, r.createdAt desc
        """,
    )
    fun findHistory(
        @Param("familyId") familyId: UUID, @Param("from") from: Instant,
        @Param("to") to: Instant, @Param("childId") childId: UUID?,
    ): List<HealthRecordEntity>
}

data class RecordTemperatureRequest(
    @field:NotNull val childId: UUID,
    @field:DecimalMin("30.0") @field:DecimalMax("45.0") val temperatureC: BigDecimal,
    @field:NotNull val site: TemperatureSite,
    val occurredAt: Instant? = null,
    @field:Size(max = 1000) val memo: String? = null,
)
data class RecordMedicationRequest(
    @field:NotNull val childId: UUID,
    @field:NotBlank @field:Size(max = 100) val name: String,
    @field:DecimalMin("0.001") @field:DecimalMax("100000.0") val dose: BigDecimal,
    @field:NotNull val doseUnit: DoseUnit,
    val occurredAt: Instant? = null,
    @field:Size(max = 1000) val memo: String? = null,
)
data class RecordSymptomRequest(
    @field:NotNull val childId: UUID,
    @field:NotBlank @field:Size(max = 100) val category: String,
    val occurredAt: Instant? = null,
    @field:Size(max = 1000) val memo: String? = null,
)
data class HealthRecordResponse(
    val id: UUID, val childId: UUID, val childName: String, val type: HealthRecordType,
    val occurredAt: Instant, val temperatureC: BigDecimal? = null, val site: TemperatureSite? = null,
    val name: String? = null, val dose: BigDecimal? = null, val doseUnit: DoseUnit? = null,
    val category: String? = null, val memo: String? = null,
)
data class HealthHistoryResponse(val familyId: UUID, val from: Instant, val to: Instant, val records: List<HealthRecordResponse>)

@Service
class HealthRecordService(
    private val access: FamilyAccess,
    private val children: ChildJpaRepository,
    private val records: HealthRecordRepository,
    private val clock: Clock,
) {
    @Transactional
    fun temperature(familyId: UUID, request: RecordTemperatureRequest) = save(
        familyId, request.childId, HealthRecordType.TEMPERATURE, request.occurredAt, request.memo,
        temperatureC = request.temperatureC, site = request.site,
    )

    @Transactional
    fun medication(familyId: UUID, request: RecordMedicationRequest) = save(
        familyId, request.childId, HealthRecordType.MEDICATION, request.occurredAt, request.memo,
        medicationName = request.name.trim(), dose = request.dose, doseUnit = request.doseUnit,
    )

    @Transactional
    fun symptom(familyId: UUID, request: RecordSymptomRequest) = save(
        familyId, request.childId, HealthRecordType.SYMPTOM, request.occurredAt, request.memo,
        symptomCategory = request.category.trim(),
    )

    @Transactional(readOnly = true)
    fun history(familyId: UUID, from: Instant, to: Instant, childId: UUID?): HealthHistoryResponse {
        access.requireMember(familyId)
        validateRange(from, to)
        if (childId != null) child(familyId, childId)
        return HealthHistoryResponse(familyId, from, to, records.findHistory(familyId, from, to, childId).map { it.toResponse() })
    }

    private fun save(
        familyId: UUID, childId: UUID, type: HealthRecordType, occurredAt: Instant?, memo: String?,
        temperatureC: BigDecimal? = null, site: TemperatureSite? = null,
        medicationName: String? = null, dose: BigDecimal? = null, doseUnit: DoseUnit? = null,
        symptomCategory: String? = null,
    ): HealthRecordResponse {
        access.requireMember(familyId)
        val child = child(familyId, childId)
        val now = clock.instant()
        val at = occurredAt ?: now
        if (at.isAfter(now.plus(Duration.ofMinutes(5)))) throw InvalidRequestException("Record time cannot be in the future")
        return records.save(HealthRecordEntity(
            child.family, child, type, at, temperatureC, site, medicationName, dose, doseUnit,
            symptomCategory, memo?.trim()?.takeIf(String::isNotEmpty), access.userId(), now,
        )).toResponse()
    }

    private fun child(familyId: UUID, childId: UUID): ChildEntity = children.findById(childId).orElse(null)
        ?.takeIf { it.family.id == familyId } ?: throw ResourceNotFoundException("Child not found in family")

    private fun validateRange(from: Instant, to: Instant) {
        if (!to.isAfter(from) || Duration.between(from, to) > Duration.ofDays(366))
            throw InvalidRequestException("Health record range must be between 1 second and 366 days")
    }

    private fun HealthRecordEntity.toResponse() = HealthRecordResponse(
        requireNotNull(id), requireNotNull(child.id), child.name, type, occurredAt,
        temperatureC, temperatureSite, medicationName, dose, doseUnit, symptomCategory, memo,
    )
}

@RestController
@RequestMapping("/api/v1/families/{familyId}")
class HealthRecordController(private val service: HealthRecordService) {
    @PostMapping("/health/temperatures") @ResponseStatus(HttpStatus.CREATED)
    fun temperature(@PathVariable familyId: UUID, @Valid @RequestBody body: RecordTemperatureRequest) = service.temperature(familyId, body)

    @PostMapping("/health/medications") @ResponseStatus(HttpStatus.CREATED)
    fun medication(@PathVariable familyId: UUID, @Valid @RequestBody body: RecordMedicationRequest) = service.medication(familyId, body)

    @PostMapping("/health/symptoms") @ResponseStatus(HttpStatus.CREATED)
    fun symptom(@PathVariable familyId: UUID, @Valid @RequestBody body: RecordSymptomRequest) = service.symptom(familyId, body)

    @GetMapping("/health-records")
    fun history(
        @PathVariable familyId: UUID, @RequestParam from: Instant, @RequestParam to: Instant,
        @RequestParam(required = false) childId: UUID?,
    ) = service.history(familyId, from, to, childId)
}
