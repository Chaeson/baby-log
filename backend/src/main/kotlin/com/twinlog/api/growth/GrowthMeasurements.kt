package com.twinlog.api.growth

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
import java.time.LocalDate
import java.time.temporal.ChronoUnit
import java.util.UUID

@Entity
@Table(name = "growth_measurements")
class GrowthMeasurementEntity(
    @ManyToOne(fetch = FetchType.LAZY, optional = false) @JoinColumn(name = "family_id") val family: FamilyEntity,
    @ManyToOne(fetch = FetchType.LAZY, optional = false) @JoinColumn(name = "child_id") val child: ChildEntity,
    @Column(name = "measured_on", nullable = false) val measuredOn: LocalDate,
    @Column(name = "weight_kg", precision = 6, scale = 3) val weightKg: BigDecimal? = null,
    @Column(name = "height_cm", precision = 6, scale = 2) val heightCm: BigDecimal? = null,
    @Column(name = "head_circumference_cm", precision = 6, scale = 2) val headCircumferenceCm: BigDecimal? = null,
    @Column(name = "created_by_user_id") val createdByUserId: UUID? = null,
    @Column(name = "created_at", nullable = false, updatable = false) val createdAt: java.time.Instant,
    @Id @GeneratedValue(strategy = GenerationType.UUID) var id: UUID? = null,
)

interface GrowthMeasurementRepository : JpaRepository<GrowthMeasurementEntity, UUID> {
    @Query(
        """
        select g from GrowthMeasurementEntity g join fetch g.child
        where g.family.id = :familyId and g.child.id = :childId
        order by g.measuredOn desc, g.createdAt desc
        """,
    )
    fun findHistory(@Param("familyId") familyId: UUID, @Param("childId") childId: UUID): List<GrowthMeasurementEntity>
}

data class RecordGrowthMeasurementRequest(
    @field:NotNull val childId: UUID,
    @field:NotNull val measuredOn: LocalDate,
    @field:DecimalMin("0.1") @field:DecimalMax("50.0") val weightKg: BigDecimal? = null,
    @field:DecimalMin("20.0") @field:DecimalMax("150.0") val heightCm: BigDecimal? = null,
    @field:DecimalMin("20.0") @field:DecimalMax("80.0") val headCircumferenceCm: BigDecimal? = null,
)
data class GrowthMeasurementResponse(
    val id: UUID, val childId: UUID, val childName: String, val measuredOn: LocalDate,
    val ageDays: Long?, val weightKg: BigDecimal?, val heightCm: BigDecimal?, val headCircumferenceCm: BigDecimal?,
)
data class GrowthHistoryResponse(val familyId: UUID, val childId: UUID, val measurements: List<GrowthMeasurementResponse>)

@Service
class GrowthMeasurementService(
    private val access: FamilyAccess,
    private val children: ChildJpaRepository,
    private val measurements: GrowthMeasurementRepository,
    private val clock: Clock,
) {
    @Transactional
    fun record(familyId: UUID, request: RecordGrowthMeasurementRequest): GrowthMeasurementResponse {
        access.requireMember(familyId)
        val child = child(familyId, request.childId)
        if (request.weightKg == null && request.heightCm == null && request.headCircumferenceCm == null)
            throw InvalidRequestException("At least one growth measurement is required")
        val today = LocalDate.now(clock)
        if (request.measuredOn.isAfter(today)) throw InvalidRequestException("Measurement date cannot be in the future")
        if (child.birthDate?.let(request.measuredOn::isBefore) == true)
            throw InvalidRequestException("Measurement date cannot be before birth date")
        return measurements.save(GrowthMeasurementEntity(
            child.family, child, request.measuredOn, request.weightKg, request.heightCm,
            request.headCircumferenceCm, access.userId(), clock.instant(),
        )).toResponse()
    }

    @Transactional(readOnly = true)
    fun history(familyId: UUID, childId: UUID): GrowthHistoryResponse {
        access.requireMember(familyId)
        child(familyId, childId)
        return GrowthHistoryResponse(familyId, childId, measurements.findHistory(familyId, childId).map { it.toResponse() })
    }

    private fun child(familyId: UUID, childId: UUID): ChildEntity = children.findById(childId).orElse(null)
        ?.takeIf { it.family.id == familyId } ?: throw ResourceNotFoundException("Child not found in family")

    private fun GrowthMeasurementEntity.toResponse(): GrowthMeasurementResponse {
        val ageDays = child.birthDate?.let { ChronoUnit.DAYS.between(it, measuredOn) + 1 }
        return GrowthMeasurementResponse(
            requireNotNull(id), requireNotNull(child.id), child.name, measuredOn,
            ageDays, weightKg, heightCm, headCircumferenceCm,
        )
    }
}

@RestController
@RequestMapping("/api/v1/families/{familyId}/growth-measurements")
class GrowthMeasurementController(private val service: GrowthMeasurementService) {
    @PostMapping @ResponseStatus(HttpStatus.CREATED)
    fun record(@PathVariable familyId: UUID, @Valid @RequestBody body: RecordGrowthMeasurementRequest) = service.record(familyId, body)

    @GetMapping
    fun history(@PathVariable familyId: UUID, @RequestParam childId: UUID) = service.history(familyId, childId)
}
