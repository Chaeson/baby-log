package com.twinlog.api.formula

import com.twinlog.api.auth.FamilyAccess
import com.twinlog.api.common.DomainConflictException
import com.twinlog.api.common.ResourceNotFoundException
import com.twinlog.api.event.infrastructure.FeedingEventJpaRepository
import com.twinlog.api.family.domain.FamilyEntity
import com.twinlog.api.family.infrastructure.FamilyJpaRepository
import jakarta.persistence.*
import jakarta.validation.Valid
import jakarta.validation.constraints.*
import org.springframework.data.jpa.repository.JpaRepository
import org.springframework.data.jpa.repository.Lock
import org.springframework.data.jpa.repository.Query
import org.springframework.data.repository.query.Param
import org.springframework.http.HttpStatus
import org.springframework.stereotype.Service
import org.springframework.transaction.annotation.Transactional
import org.springframework.web.bind.annotation.*
import java.math.BigDecimal
import java.math.RoundingMode
import java.time.Clock
import java.time.Instant
import java.time.ZoneId
import java.time.temporal.ChronoUnit
import java.util.UUID

@Entity
@Table(name = "formula_products")
class FormulaProductEntity(
    @ManyToOne(fetch = FetchType.LAZY, optional = false) @JoinColumn(name = "family_id") val family: FamilyEntity,
    @Column(nullable = false, length = 100) val name: String,
    @Column(name = "can_weight_g", nullable = false, precision = 10, scale = 3) val canWeightG: BigDecimal,
    @Column(name = "scoop_weight_g", nullable = false, precision = 10, scale = 3) val scoopWeightG: BigDecimal,
    @Column(name = "water_ml_per_scoop", nullable = false) val waterMlPerScoop: Int,
    @Column(name = "created_at", nullable = false, updatable = false) val createdAt: Instant,
    @Id @GeneratedValue(strategy = GenerationType.UUID) var id: UUID? = null,
)

@Entity
@Table(name = "formula_cans")
class FormulaCanEntity(
    @ManyToOne(fetch = FetchType.LAZY, optional = false) @JoinColumn(name = "family_id") val family: FamilyEntity,
    @ManyToOne(fetch = FetchType.LAZY, optional = false) @JoinColumn(name = "product_id") val product: FormulaProductEntity,
    @Column(name = "started_at", nullable = false) val startedAt: Instant,
    @Column(name = "starting_weight_g", nullable = false, precision = 10, scale = 3) val startingWeightG: BigDecimal,
    @Column(name = "closed_at") var closedAt: Instant? = null,
    @Column(name = "created_by_user_id") val createdByUserId: UUID? = null,
    @Column(name = "created_at", nullable = false, updatable = false) val createdAt: Instant,
    @Id @GeneratedValue(strategy = GenerationType.UUID) var id: UUID? = null,
)

@Entity
@Table(name = "formula_inventory_adjustments")
class FormulaInventoryAdjustmentEntity(
    @ManyToOne(fetch = FetchType.LAZY, optional = false) @JoinColumn(name = "formula_can_id") val formulaCan: FormulaCanEntity,
    @Column(name = "delta_g", nullable = false, precision = 10, scale = 3) val deltaG: BigDecimal,
    @Column(nullable = false, length = 200) val reason: String,
    @Column(name = "created_by_user_id") val createdByUserId: UUID? = null,
    @Column(name = "created_at", nullable = false, updatable = false) val createdAt: Instant,
    @Id @GeneratedValue(strategy = GenerationType.UUID) var id: UUID? = null,
)

interface FormulaProductRepository : JpaRepository<FormulaProductEntity, UUID> {
    fun findByIdAndFamilyId(id: UUID, familyId: UUID): FormulaProductEntity?
}

interface FormulaCanRepository : JpaRepository<FormulaCanEntity, UUID> {
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("select c from FormulaCanEntity c where c.family.id = :familyId and c.closedAt is null")
    fun findActiveForUpdate(@Param("familyId") familyId: UUID): FormulaCanEntity?

    @Query("select c from FormulaCanEntity c join fetch c.product where c.family.id = :familyId and c.closedAt is null")
    fun findActive(@Param("familyId") familyId: UUID): FormulaCanEntity?

    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("select c from FormulaCanEntity c join fetch c.product where c.id = :id")
    fun findForUpdate(@Param("id") id: UUID): FormulaCanEntity?
}

interface FormulaAdjustmentRepository : JpaRepository<FormulaInventoryAdjustmentEntity, UUID> {
    @Query("select sum(a.deltaG) from FormulaInventoryAdjustmentEntity a where a.formulaCan.id = :canId")
    fun sumForCan(@Param("canId") canId: UUID): BigDecimal?
}

data class CreateFormulaProductRequest(
    @field:NotBlank @field:Size(max = 100) val name: String,
    @field:DecimalMin("1.0") @field:DecimalMax("10000.0") val canWeightG: BigDecimal,
    @field:DecimalMin("0.001") @field:DecimalMax("100.0") val scoopWeightG: BigDecimal,
    @field:Min(1) @field:Max(1000) val waterMlPerScoop: Int,
)
data class FormulaProductResponse(
    val id: UUID, val name: String, val canWeightG: BigDecimal,
    val scoopWeightG: BigDecimal, val waterMlPerScoop: Int,
)
data class OpenFormulaCanRequest(@field:NotNull val productId: UUID, @field:DecimalMin("0.001") val startingWeightG: BigDecimal? = null)
data class AdjustFormulaCanRequest(
    @field:DecimalMin("0.0") @field:DecimalMax("10000.0") val targetRemainingG: BigDecimal,
    @field:NotBlank @field:Size(max = 200) val reason: String,
)
data class FormulaCanResponse(
    val id: UUID, val product: FormulaProductResponse, val startedAt: Instant,
    val startingWeightG: BigDecimal, val estimatedUsedG: BigDecimal,
    val estimatedRemainingG: BigDecimal, val todayEstimatedUsedG: BigDecimal,
)
data class FormulaInventoryResponse(val activeCan: FormulaCanResponse?)
data class FormulaUsage(val formulaCan: FormulaCanEntity, val powderUsedG: BigDecimal)

@Service
class FormulaInventoryService(
    private val access: FamilyAccess,
    private val families: FamilyJpaRepository,
    private val products: FormulaProductRepository,
    private val cans: FormulaCanRepository,
    private val adjustments: FormulaAdjustmentRepository,
    private val feedings: FeedingEventJpaRepository,
    private val clock: Clock,
) {
    @Transactional
    fun createProduct(familyId: UUID, request: CreateFormulaProductRequest): FormulaProductResponse {
        access.requireMember(familyId)
        val family = families.findById(familyId).orElseThrow { ResourceNotFoundException("Family not found") }
        return products.save(FormulaProductEntity(
            family, request.name.trim(), request.canWeightG, request.scoopWeightG,
            request.waterMlPerScoop, clock.instant(),
        )).toResponse()
    }

    @Transactional
    fun openCan(familyId: UUID, request: OpenFormulaCanRequest): FormulaCanResponse {
        access.requireMember(familyId)
        val family = families.findForUpdate(familyId) ?: throw ResourceNotFoundException("Family not found")
        val product = products.findByIdAndFamilyId(request.productId, familyId)
            ?: throw ResourceNotFoundException("Formula product not found")
        val now = clock.instant()
        cans.findActiveForUpdate(familyId)?.closedAt = now
        val starting = request.startingWeightG ?: product.canWeightG
        if (starting > product.canWeightG) throw DomainConflictException("Starting weight cannot exceed can weight")
        val canEntity = cans.save(FormulaCanEntity(
            family, product, now, starting, createdByUserId = access.userId(), createdAt = now,
        ))
        return summary(canEntity, ZoneId.of("Asia/Seoul"))
    }

    @Transactional(readOnly = true)
    fun inventory(familyId: UUID, zoneId: ZoneId): FormulaInventoryResponse {
        access.requireMember(familyId)
        families.findById(familyId).orElseThrow { ResourceNotFoundException("Family not found") }
        return FormulaInventoryResponse(cans.findActive(familyId)?.let { summary(it, zoneId) })
    }

    @Transactional
    fun adjust(familyId: UUID, canId: UUID, request: AdjustFormulaCanRequest): FormulaCanResponse {
        access.requireMember(familyId)
        families.findForUpdate(familyId) ?: throw ResourceNotFoundException("Family not found")
        val canEntity = cans.findForUpdate(canId)
            ?.takeIf { it.family.id == familyId && it.closedAt == null }
            ?: throw ResourceNotFoundException("Active formula can not found")
        val current = rawRemaining(canEntity)
        adjustments.save(FormulaInventoryAdjustmentEntity(
            canEntity, request.targetRemainingG.subtract(current), request.reason.trim(),
            access.userId(), clock.instant(),
        ))
        return summary(canEntity, ZoneId.of("Asia/Seoul"))
    }

    @Transactional
    fun close(familyId: UUID, canId: UUID) {
        access.requireMember(familyId)
        families.findForUpdate(familyId) ?: throw ResourceNotFoundException("Family not found")
        val canEntity = cans.findForUpdate(canId)
            ?.takeIf { it.family.id == familyId && it.closedAt == null }
            ?: throw ResourceNotFoundException("Active formula can not found")
        canEntity.closedAt = clock.instant()
    }

    @Transactional
    fun usageForFeeding(familyId: UUID, amountMl: Int): FormulaUsage? {
        families.findForUpdate(familyId) ?: throw ResourceNotFoundException("Family not found")
        val canEntity = cans.findActiveForUpdate(familyId) ?: return null
        val used = BigDecimal(amountMl).multiply(canEntity.product.scoopWeightG)
            .divide(BigDecimal(canEntity.product.waterMlPerScoop), 3, RoundingMode.HALF_UP)
        return FormulaUsage(canEntity, used)
    }

    private fun rawRemaining(canEntity: FormulaCanEntity): BigDecimal {
        val canId = requireNotNull(canEntity.id)
        val used = feedings.sumPowderUsedForCan(canId) ?: BigDecimal.ZERO
        val adjusted = adjustments.sumForCan(canId) ?: BigDecimal.ZERO
        return canEntity.startingWeightG.subtract(used).add(adjusted)
    }

    private fun summary(canEntity: FormulaCanEntity, zone: ZoneId): FormulaCanResponse {
        val canId = requireNotNull(canEntity.id)
        val now = clock.instant()
        val from = now.atZone(zone).toLocalDate().atStartOfDay(zone).toInstant()
        val to = now.truncatedTo(ChronoUnit.MICROS).plusNanos(1000)
        val used = feedings.sumPowderUsedForCan(canId) ?: BigDecimal.ZERO
        return FormulaCanResponse(
            canId, canEntity.product.toResponse(), canEntity.startedAt,
            oneDecimal(canEntity.startingWeightG), oneDecimal(used), oneDecimal(rawRemaining(canEntity)),
            oneDecimal(feedings.sumPowderUsedForCanBetween(canId, from, to) ?: BigDecimal.ZERO),
        )
    }

    private fun oneDecimal(value: BigDecimal) = value.setScale(1, RoundingMode.HALF_UP)
    private fun FormulaProductEntity.toResponse() = FormulaProductResponse(
        requireNotNull(id), name, canWeightG, scoopWeightG, waterMlPerScoop,
    )
}

@RestController
@RequestMapping("/api/v1/families/{familyId}")
class FormulaInventoryController(private val service: FormulaInventoryService) {
    @PostMapping("/formula-products") @ResponseStatus(HttpStatus.CREATED)
    fun createProduct(@PathVariable familyId: UUID, @Valid @RequestBody body: CreateFormulaProductRequest) = service.createProduct(familyId, body)

    @PostMapping("/formula-cans") @ResponseStatus(HttpStatus.CREATED)
    fun openCan(@PathVariable familyId: UUID, @Valid @RequestBody body: OpenFormulaCanRequest) = service.openCan(familyId, body)

    @GetMapping("/formula-inventory")
    fun inventory(@PathVariable familyId: UUID, @RequestParam(defaultValue = "Asia/Seoul") zoneId: ZoneId) = service.inventory(familyId, zoneId)

    @PostMapping("/formula-cans/{canId}/adjustments") @ResponseStatus(HttpStatus.CREATED)
    fun adjust(
        @PathVariable familyId: UUID, @PathVariable canId: UUID,
        @Valid @RequestBody body: AdjustFormulaCanRequest,
    ) = service.adjust(familyId, canId, body)

    @PostMapping("/formula-cans/{canId}/close") @ResponseStatus(HttpStatus.NO_CONTENT)
    fun close(@PathVariable familyId: UUID, @PathVariable canId: UUID) = service.close(familyId, canId)
}
