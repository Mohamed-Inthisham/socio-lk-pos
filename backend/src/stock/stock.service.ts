import {
  Injectable,
  NotFoundException,
  ConflictException,
  BadRequestException,
  Inject,
  forwardRef,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, IsNull, QueryFailedError, Repository } from 'typeorm';
import { Stock } from './entities/stock.entity';
import { StockMovement } from './entities/stock-movement.entity';
import { Product } from '../products/entities/product.entity';
import { CreateStockDto } from './dto/create-stock.dto';
import { UpdateStockDto } from './dto/update-stock.dto';
import { StockOverviewQueryDto } from './dto/stock-overview-query.dto';
import { StockMovementsQueryDto } from './dto/stock-movements-query.dto';
import {
  StockMovementHistoryResponseDto,
  StockMovementHistoryRowDto,
} from './dto/stock-movement-history.dto';
import {
  OVERVIEW_BRANCHES_SQL,
  OVERVIEW_BREAKDOWN_SQL,
  OVERVIEW_PAGE_SQL,
  OVERVIEW_SUMMARY_SQL,
  StockOverviewBranchRecord,
  StockOverviewBreakdownRecord,
  StockOverviewBreakdownResponse,
  StockOverviewProductRecord,
  StockOverviewResponse,
  StockOverviewSummaryRecord,
  toStockOverview,
} from './stock-overview';
import { ProductsService } from '../products/products.service';
import { BranchesService } from '../branches/branches.service';
import { ProductUnitStatus } from '../product-units/enums/product-unit-status.enum';
import { insertStockMovement, StockMovementInput } from './stock-movements';
import {
  ManualStockAdjustmentReason,
  StockMovementReferenceType,
  StockMovementType,
} from './enums/stock-movement-type.enum';
import { randomUUID } from 'crypto';
import {
  StockWriteOffDto,
  StockWriteOffReason,
} from './dto/stock-write-off.dto';
import { TrackingMethod } from '../products/enums/tracking-method.enum';

const WRITE_OFF_REQUEST_INDEX = 'uq_stock_movements_event_quantity';

const isWriteOffRequestDuplicate = (error: unknown): boolean =>
  error instanceof QueryFailedError &&
  (error.driverError as { constraint?: string } | undefined)?.constraint ===
    WRITE_OFF_REQUEST_INDEX;

/**
 * A stock purchase line's movement (Phase 1 T1): one PURCHASE row per
 * received unit (each created IN_STOCK) and one for the rest of the
 * quantity, which has no per-unit identifier.
 */
export type PurchaseMovementInput = Omit<StockMovementInput, 'unit'> & {
  unitIds?: readonly string[];
};

/** A status-only change of one unit: its quantity_delta is 0. */
export type UnitEventInput = StockMovementInput & {
  unit: NonNullable<StockMovementInput['unit']>;
};

/**
 * Response shape helper — adds the computed low_stock_alert flag to
 * every returned Stock row. Never touches the DB.
 */
export type StockWithAlert = Stock & { low_stock_alert: boolean };

const STOCK_RELATIONS = ['product', 'branch'] as const;

@Injectable()
export class StockService {
  constructor(
    @InjectRepository(Stock)
    private readonly stockRepository: Repository<Stock>,
    @InjectRepository(StockMovement)
    private readonly stockMovementRepository: Repository<StockMovement>,
    @Inject(forwardRef(() => ProductsService))
    private readonly productsService: ProductsService,
    private readonly branchesService: BranchesService,
  ) {}

  /** Read-only, branch-aware movement history with an explicit safe DTO. */
  async getMovementHistory(
    query: StockMovementsQueryDto,
  ): Promise<StockMovementHistoryResponseDto> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 50;
    if (query.startDate && query.endDate && query.startDate > query.endDate) {
      throw new BadRequestException('startDate must be on or before endDate.');
    }

    const qb = this.stockMovementRepository
      .createQueryBuilder('movement')
      // Historical product/user names remain available after soft deletion.
      // Only explicitly selected, non-sensitive columns leave this query.
      .withDeleted()
      .leftJoinAndSelect('movement.product', 'product')
      .leftJoinAndSelect('movement.branch', 'branch')
      .leftJoinAndSelect('movement.product_unit', 'product_unit')
      .leftJoinAndSelect('movement.created_by', 'performed_by')
      .leftJoinAndSelect('movement.approved_by', 'approved_by')
      .select([
        'movement.id',
        'movement.seq',
        'movement.movement_type',
        'movement.product_id',
        'movement.branch_id',
        'movement.product_unit_id',
        'movement.quantity_delta',
        'movement.quantity_before',
        'movement.quantity_after',
        'movement.stock_managed',
        'movement.unit_status_from',
        'movement.unit_status_to',
        'movement.reason_code',
        'movement.note',
        'movement.reference_type',
        'movement.reference_id',
        'movement.reverses_movement_id',
        'movement.created_by_id',
        'movement.approved_by_id',
        'movement.created_at',
        'product.id',
        'product.name',
        'branch.id',
        'branch.name',
        'product_unit.id',
        'product_unit.unit_code',
        'performed_by.id',
        'performed_by.full_name',
        'approved_by.id',
        'approved_by.full_name',
      ]);

    if (query.productId)
      qb.andWhere('movement.product_id = :productId', {
        productId: query.productId,
      });
    if (query.branchId)
      qb.andWhere('movement.branch_id = :branchId', {
        branchId: query.branchId,
      });
    if (query.movementType)
      qb.andWhere('movement.movement_type = :movementType', {
        movementType: query.movementType,
      });
    if (query.referenceType)
      qb.andWhere('movement.reference_type = :referenceType', {
        referenceType: query.referenceType,
      });
    if (query.referenceId)
      qb.andWhere('movement.reference_id = :referenceId', {
        referenceId: query.referenceId,
      });
    if (query.performedBy)
      qb.andWhere('movement.created_by_id = :performedBy', {
        performedBy: query.performedBy,
      });
    if (query.startDate) {
      qb.andWhere(
        `movement.created_at >= (CAST(:startDate AS date)::timestamp AT TIME ZONE 'Asia/Colombo')`,
        { startDate: query.startDate },
      );
    }
    if (query.endDate) {
      qb.andWhere(
        `movement.created_at < ((CAST(:endDate AS date) + 1)::timestamp AT TIME ZONE 'Asia/Colombo')`,
        { endDate: query.endDate },
      );
    }

    const [rows, total] = await qb
      .orderBy('movement.created_at', 'DESC')
      .addOrderBy('movement.seq', 'DESC')
      .skip((page - 1) * limit)
      .take(limit)
      .getManyAndCount();

    return {
      data: rows.map((movement) => this.toMovementHistoryRow(movement)),
      meta: {
        total,
        page,
        limit,
        totalPages: total === 0 ? 0 : Math.ceil(total / limit),
        hasNext: page < (total === 0 ? 0 : Math.ceil(total / limit)),
        hasPrev: page > 1,
      },
    };
  }

  private toMovementHistoryRow(
    movement: StockMovement,
  ): StockMovementHistoryRowDto {
    return {
      id: movement.id,
      movement_type: movement.movement_type,
      product_id: movement.product_id,
      product_name: movement.product?.name ?? 'Unknown product',
      branch_id: movement.branch_id,
      branch_name: movement.branch?.name ?? 'Unknown branch',
      product_unit_id: movement.product_unit_id,
      product_unit_code: movement.product_unit?.unit_code ?? null,
      quantity_delta: movement.quantity_delta,
      quantity_before: movement.quantity_before,
      quantity_after: movement.quantity_after,
      stock_managed: movement.stock_managed,
      unit_status_from: movement.unit_status_from,
      unit_status_to: movement.unit_status_to,
      reason_code: movement.reason_code,
      note: movement.note,
      reference_type: movement.reference_type,
      reference_id: movement.reference_id,
      reverses_movement_id: movement.reverses_movement_id,
      performed_by: movement.created_by
        ? {
            id: movement.created_by.id,
            full_name: movement.created_by.full_name,
          }
        : null,
      approved_by: movement.approved_by
        ? {
            id: movement.approved_by.id,
            full_name: movement.approved_by.full_name,
          }
        : null,
      created_at: movement.created_at,
    };
  }

  /**
   * Create a stock row. Enforces:
   *  - product and branch exist and are active
   *  - product+branch pair is unique (also DB-enforced)
   *
   * POST /stock (admin). A starting quantity above 0 is the row's
   * OPENING_BALANCE in the stock ledger (Phase 1 T1), by `actor`, written
   * in the same transaction as the row.
   */
  async create(
    dto: CreateStockDto,
    actor: { id: string },
  ): Promise<StockWithAlert> {
    // Validate references — clean errors instead of raw FK failures
    const product = await this.productsService
      .findOne(dto.product_id)
      .catch(() => null);
    if (!product) {
      throw new BadRequestException(`Product ${dto.product_id} not found`);
    }
    if (!product.is_active) {
      throw new BadRequestException(`Product "${product.name}" is not active`);
    }

    const branch = await this.branchesService
      .findOne(dto.branch_id)
      .catch(() => null);
    if (!branch) {
      throw new BadRequestException(`Branch ${dto.branch_id} not found`);
    }
    if (!branch.is_active) {
      throw new BadRequestException(`Branch "${branch.name}" is not active`);
    }

    // Uniqueness check — one row per product+branch pair
    const existing = await this.stockRepository.findOne({
      where: { product_id: dto.product_id, branch_id: dto.branch_id },
    });
    if (existing) {
      throw new ConflictException(
        `Stock row for this product+branch already exists`,
      );
    }

    const savedId = await this.stockRepository.manager.transaction(
      async (manager) => {
        const saved = await manager.save(
          manager.create(Stock, {
            product_id: dto.product_id,
            branch_id: dto.branch_id,
            quantity: dto.quantity ?? 0,
            min_quantity: dto.min_quantity ?? 0,
            manage_stock: dto.manage_stock ?? true,
          }),
        );
        if (saved.quantity > 0) {
          await insertStockMovement(manager, {
            productId: saved.product_id,
            branchId: saved.branch_id,
            quantityDelta: saved.quantity,
            quantityBefore: 0,
            stockManaged: saved.manage_stock,
            movement: {
              type: StockMovementType.OPENING_BALANCE,
              referenceType: StockMovementReferenceType.STOCK,
              referenceId: saved.id,
              createdById: actor.id,
            },
          });
        }
        return saved.id;
      },
    );
    return this.findOne(savedId);
  }

  /**
   * List all stock rows with nested product and branch data.
   * Includes computed low_stock_alert flag on each row.
   *
   * Branch scoping (Phase 2 P2-4) is resolved by the controller before
   * this runs: branchId is then a manager's or cashier's own branch, and
   * an admin's choice (or none: every branch).
   */
  async findAll(options: {
    productId?: string;
    branchId?: string;
    lowStockOnly?: boolean;
  }): Promise<StockWithAlert[]> {
    const where: Record<string, unknown> = {};
    if (options.productId) where.product_id = options.productId;
    if (options.branchId) where.branch_id = options.branchId;

    const rows = await this.stockRepository.find({
      where,
      relations: [...STOCK_RELATIONS],
      order: { updated_at: 'DESC' },
    });

    const withAlerts = rows.map((r) => this.attachLowStockAlert(r));

    if (options.lowStockOnly) {
      return withAlerts.filter((r) => r.low_stock_alert && r.manage_stock);
    }
    return withAlerts;
  }

  /**
   * GET /stock/overview (INV-F4): one row per product with its stock in the
   * scope, the cards, and the page's metadata. See stock-overview.ts.
   *
   * Branch scoping is resolved by the controller before this runs, as for
   * findAll. A branch that doesn't exist is 404: with no stock rows to find,
   * it would otherwise show every product as out of stock.
   *
   * One read-only REPEATABLE READ transaction, so a sale completing
   * meanwhile can't make the rows disagree with the cards or the page count.
   */
  async getOverview(
    query: StockOverviewQueryDto,
  ): Promise<StockOverviewResponse> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 50;
    const offset = (page - 1) * limit;
    const branchId = query.branchId ?? null;
    const status = query.stockStatus ?? null;
    const brandId = query.brandId ?? null;
    const categoryId = query.categoryId ?? null;
    const trackingMethod = query.trackingMethod ?? null;
    const pattern = query.search
      ? `%${query.search.replace(/[\\%_]/g, '\\$&')}%`
      : null;

    if (query.branchId) await this.branchesService.findOne(query.branchId);

    const scope = [
      branchId,
      query.includeInactive ?? false,
      pattern,
      brandId,
      categoryId,
      trackingMethod,
      status,
    ];
    return this.stockRepository.manager.transaction(
      'REPEATABLE READ',
      async (manager) => {
        await manager.query('SET TRANSACTION READ ONLY');
        const [summary]: StockOverviewSummaryRecord[] = await manager.query(
          OVERVIEW_SUMMARY_SQL,
          scope,
        );
        // Past the last row there is nothing to read, and a huge page's
        // offset wouldn't fit the query's int.
        const products: StockOverviewProductRecord[] =
          offset < summary.matching
            ? await manager.query(OVERVIEW_PAGE_SQL, [...scope, limit, offset])
            : [];
        const branches: StockOverviewBranchRecord[] = products.length
          ? await manager.query(OVERVIEW_BRANCHES_SQL, [
              products.map((product) => product.id),
              branchId,
            ])
          : [];
        return toStockOverview(summary, products, branches, page, limit);
      },
    );
  }

  /**
   * Returns current category and brand totals using the same product-level
   * stock scope and classification as getOverview. The table's stockStatus
   * filter is intentionally ignored so every group retains all status counts.
   */
  async getOverviewBreakdown(
    query: StockOverviewQueryDto,
  ): Promise<StockOverviewBreakdownResponse> {
    const branchId = query.branchId ?? null;
    const pattern = query.search
      ? `%${query.search.replace(/[\\%_]/g, '\\$&')}%`
      : null;

    if (query.branchId) await this.branchesService.findOne(query.branchId);

    const params = [
      branchId,
      query.includeInactive ?? false,
      pattern,
      query.brandId ?? null,
      query.categoryId ?? null,
      query.trackingMethod ?? null,
    ];

    return this.stockRepository.manager.transaction(
      'REPEATABLE READ',
      async (manager) => {
        await manager.query('SET TRANSACTION READ ONLY');
        const records: StockOverviewBreakdownRecord[] = await manager.query(
          OVERVIEW_BREAKDOWN_SQL,
          params,
        );
        const toRow = ({
          breakdown_type: _breakdownType,
          ...row
        }: StockOverviewBreakdownRecord) => row;
        return {
          category: records
            .filter((record) => record.breakdown_type === 'category')
            .map(toRow),
          brand: records
            .filter((record) => record.breakdown_type === 'brand')
            .map(toRow),
        };
      },
    );
  }

  /**
   * Get one stock row by id.
   *
   * scope.branchId (Phase 2 P2-4): only GET /stock/:id passes it, for a
   * manager or cashier: a row at another branch is then not found, the
   * same 404 as a missing id. create() and update() re-read without one.
   */
  async findOne(
    id: string,
    scope?: { branchId?: string },
  ): Promise<StockWithAlert> {
    const stock = await this.stockRepository.findOne({
      where: {
        id,
        ...(scope?.branchId !== undefined && { branch_id: scope.branchId }),
      },
      relations: [...STOCK_RELATIONS],
    });
    if (!stock) {
      throw new NotFoundException('Stock row not found');
    }
    return this.attachLowStockAlert(stock);
  }

  /**
   * Get all stock rows for a given product (across all branches, or at
   * branchId only: a manager's or cashier's own branch, Phase 2 P2-4).
   * Convenience method — used by the product detail page.
   */
  async findByProduct(
    productId: string,
    branchId?: string,
  ): Promise<StockWithAlert[]> {
    return this.findAll({ productId, branchId });
  }

  /**
   * Update quantity, min_quantity, or manage_stock. product_id and
   * branch_id cannot change after creation.
   *
   * PATCH /stock/:id (admin), Phase 1 T1: one transaction holding the row
   * FOR UPDATE, so a sale completing meanwhile is never overwritten.
   *
   *   - expected_quantity, when sent, must equal the row's quantity under
   *     the lock, or 409 STOCK_QUANTITY_CHANGED with the current quantity
   *     and nothing is written: the admin was looking at an older figure.
   *   - A changed quantity requires an approved reason and is recorded in
   *     the stock ledger as ADJUSTMENT_IN / ADJUSTMENT_OUT by
   *     `actor`, untracked rows included, with stock_managed as the row
   *     is after this update.
   *   - min_quantity and manage_stock alone record no movement.
   */
  async update(
    id: string,
    dto: UpdateStockDto,
    actor: { id: string },
  ): Promise<StockWithAlert> {
    await this.stockRepository.manager.transaction(async (manager) => {
      const stock = await manager
        .createQueryBuilder(Stock, 'stock')
        .setLock('pessimistic_write')
        .where('stock.id = :id', { id })
        .getOne();
      if (!stock) {
        throw new NotFoundException('Stock row not found');
      }
      if (
        dto.expected_quantity !== undefined &&
        dto.expected_quantity !== stock.quantity
      ) {
        throw new ConflictException({
          message:
            `The stock for this product changed to ${stock.quantity} while ` +
            `you were editing. Check the new quantity and save again.`,
          code: 'STOCK_QUANTITY_CHANGED',
          stock_id: id,
          expected_quantity: dto.expected_quantity,
          current_quantity: stock.quantity,
        });
      }

      const delta =
        dto.quantity === undefined ? 0 : dto.quantity - stock.quantity;
      if (delta !== 0 && !this.isManualAdjustmentReason(dto.reasonCode)) {
        throw new BadRequestException(
          'Choose a valid reason for the stock quantity adjustment.',
        );
      }

      const changes: Partial<Stock> = {};
      if (dto.quantity !== undefined) changes.quantity = dto.quantity;
      if (dto.min_quantity !== undefined)
        changes.min_quantity = dto.min_quantity;
      if (dto.manage_stock !== undefined)
        changes.manage_stock = dto.manage_stock;
      if (Object.keys(changes).length === 0) return;
      await manager.update(Stock, id, changes);

      if (delta === 0) return;
      await insertStockMovement(manager, {
        productId: stock.product_id,
        branchId: stock.branch_id,
        quantityDelta: delta,
        quantityBefore: stock.quantity,
        stockManaged: dto.manage_stock ?? stock.manage_stock,
        movement: {
          type:
            delta > 0
              ? StockMovementType.ADJUSTMENT_IN
              : StockMovementType.ADJUSTMENT_OUT,
          referenceType: StockMovementReferenceType.STOCK_ADJUSTMENT,
          referenceId: randomUUID(),
          createdById: actor.id,
          reasonCode: dto.reasonCode,
          note: dto.note?.trim() || null,
        },
      });
    });
    return this.findOne(id);
  }

  /** Permanently remove quantity-tracked stock through the movement ledger. */
  async writeOff(id: string, dto: StockWriteOffDto, actor: { id: string }) {
    const note = dto.note?.trim() || null;
    if (dto.reasonCode === StockWriteOffReason.OTHER && !note) {
      throw new BadRequestException(
        'Add a note explaining an Other write-off.',
      );
    }
    const findRequest = (manager: EntityManager) =>
      manager.findOne(StockMovement, {
        where: {
          movement_type: StockMovementType.WRITE_OFF,
          reference_type: StockMovementReferenceType.STOCK_ADJUSTMENT,
          reference_id: dto.client_request_id,
          product_unit_id: IsNull(),
        },
      });
    const resolveReplay = async (
      movement: StockMovement | null,
      target?: Pick<Stock, 'product_id' | 'branch_id'>,
    ) => {
      if (!movement) return null;
      const samePayload =
        movement.product_id === target?.product_id &&
        movement.branch_id === target?.branch_id &&
        movement.created_by_id === actor.id &&
        movement.quantity_delta === -dto.quantity &&
        movement.quantity_before === dto.expected_quantity &&
        movement.reason_code === dto.reasonCode &&
        (movement.note ?? null) === note;
      if (!samePayload) {
        throw new ConflictException({
          message:
            'This client request ID was already used for another write-off.',
          code: 'CLIENT_REQUEST_ID_CONFLICT',
        });
      }
      return this.findOne(id);
    };
    try {
      await this.stockRepository.manager.transaction(async (manager) => {
        const stock = await manager
          .createQueryBuilder(Stock, 'stock')
          .setLock('pessimistic_write')
          .where('stock.id = :id', { id })
          .getOne();
        if (!stock) throw new NotFoundException('Stock row not found');
        const recorded = await resolveReplay(await findRequest(manager), stock);
        if (recorded) return;
        const product = await manager.findOne(Product, {
          where: { id: stock.product_id },
          select: { id: true, tracking_method: true },
        });
        if (product?.tracking_method !== TrackingMethod.QUANTITY) {
          throw new BadRequestException(
            'Quantity write-off is only available for quantity-tracked products.',
          );
        }
        if (!stock.manage_stock) {
          throw new BadRequestException(
            'Write-off is unavailable while stock tracking is disabled.',
          );
        }
        if (dto.expected_quantity !== stock.quantity) {
          throw new ConflictException({
            message:
              'Stock changed while you were reviewing it. Refresh and try again.',
            code: 'STOCK_QUANTITY_CHANGED',
            stock_id: id,
            expected_quantity: dto.expected_quantity,
            current_quantity: stock.quantity,
          });
        }
        if (stock.quantity < dto.quantity) {
          throw new ConflictException({
            message: `Only ${stock.quantity} units are available to write off.`,
            code: 'INSUFFICIENT_STOCK',
            available_quantity: stock.quantity,
          });
        }
        await manager.update(Stock, id, {
          quantity: stock.quantity - dto.quantity,
        });
        await insertStockMovement(manager, {
          productId: stock.product_id,
          branchId: stock.branch_id,
          quantityDelta: -dto.quantity,
          quantityBefore: stock.quantity,
          stockManaged: true,
          movement: {
            type: StockMovementType.WRITE_OFF,
            referenceType: StockMovementReferenceType.STOCK_ADJUSTMENT,
            referenceId: dto.client_request_id,
            createdById: actor.id,
            reasonCode: dto.reasonCode,
            note,
          },
        });
      });
    } catch (error) {
      if (!isWriteOffRequestDuplicate(error)) throw error;
      const target = await this.stockRepository.findOne({ where: { id } });
      const replay = await resolveReplay(
        await findRequest(this.stockRepository.manager),
        target ?? undefined,
      );
      if (replay) return replay;
      throw error;
    }
    return this.findOne(id);
  }

  private isManualAdjustmentReason(
    reason: unknown,
  ): reason is ManualStockAdjustmentReason {
    return Object.values(ManualStockAdjustmentReason).includes(
      reason as ManualStockAdjustmentReason,
    );
  }

  /**
   * Called by ProductsService when a new Product is created.
   * Auto-creates a stock row with quantity=0 for the product's branch.
   * Silently no-ops if a row already exists (idempotent).
   */
  async createForNewProduct(
    productId: string,
    branchId: string,
  ): Promise<Stock> {
    const existing = await this.stockRepository.findOne({
      where: { product_id: productId, branch_id: branchId },
    });
    if (existing) return existing;

    const stock = this.stockRepository.create({
      product_id: productId,
      branch_id: branchId,
      quantity: 0,
      min_quantity: 0,
      manage_stock: true,
    });
    return this.stockRepository.save(stock);
  }

  /**
   * Add received units to a branch stock balance inside the caller's
   * transaction. Creates a row for a new catalog product and uses an atomic
   * upsert so concurrent receipts cannot lose quantity increments.
   *
   * Records the receipt in the ledger (Phase 1 T1): one PURCHASE row of +1
   * per received unit, chained in the order given, then one for the rest
   * of the quantity. The units must already be saved (the ledger row
   * references them). The caller holds the row's lock (lockInventoryRows),
   * so the quantity the upsert returns, less this receipt, is the
   * quantity before it.
   */
  async receivePurchase(
    manager: EntityManager,
    productId: string,
    branchId: string,
    quantity: number,
    movement: PurchaseMovementInput,
  ): Promise<void> {
    const rows: { quantity: number }[] = await manager.query(
      `INSERT INTO "stock" ("product_id", "branch_id", "quantity", "min_quantity", "manage_stock")
       VALUES ($1, $2, $3, 0, true)
       ON CONFLICT ("product_id", "branch_id") DO UPDATE
       SET "quantity" = "stock"."quantity" + EXCLUDED."quantity",
           "manage_stock" = true,
           "updated_at" = now()
       RETURNING "quantity"`,
      [productId, branchId, quantity],
    );

    const { unitIds = [], ...base } = movement;
    if (unitIds.length > quantity) {
      throw new Error(
        `Stock purchase of ${quantity} for product ${productId} names ` +
          `${unitIds.length} units. The caller should have refused it.`,
      );
    }
    let before = rows[0].quantity - quantity;
    for (const unitId of unitIds) {
      await insertStockMovement(manager, {
        productId,
        branchId,
        quantityDelta: 1,
        quantityBefore: before,
        stockManaged: true,
        movement: {
          ...base,
          unit: { id: unitId, from: null, to: ProductUnitStatus.IN_STOCK },
        },
      });
      before += 1;
    }
    const untracked = quantity - unitIds.length;
    if (untracked > 0) {
      await insertStockMovement(manager, {
        productId,
        branchId,
        quantityDelta: untracked,
        quantityBefore: before,
        stockManaged: true,
        movement: base,
      });
    }
  }

  /**
   * Record a unit's status change that moves no stock (Phase 1 T1), such
   * as a returned phone going SOLD → INSPECTION: one ledger row with
   * quantity_delta 0 and the stock row's quantity as both before and
   * after. Locks the stock row (the caller already holds it, in the
   * global lock order) so the row sits in its place in the stock row's
   * chain. Must be called inside a transaction.
   *
   * A missing stock row is an integrity error (500): the unit was taken in
   * through that row.
   */
  async recordUnitEvent(
    manager: EntityManager,
    productId: string,
    branchId: string,
    movement: UnitEventInput,
  ): Promise<string> {
    const stock = await manager
      .createQueryBuilder(Stock, 'stock')
      .setLock('pessimistic_write')
      .where('stock.product_id = :productId', { productId })
      .andWhere('stock.branch_id = :branchId', { branchId })
      .getOne();
    if (!stock) {
      throw new Error(
        `Stock row missing for product ${productId} at branch ${branchId}. ` +
          `This indicates a data integrity issue — unit ${movement.unit.id} ` +
          `came into stock through this row.`,
      );
    }
    return insertStockMovement(manager, {
      productId,
      branchId,
      quantityDelta: 0,
      quantityBefore: stock.quantity,
      stockManaged: stock.manage_stock,
      movement,
    });
  }

  /** Apply one supplier-return quantity or unit movement in the caller's transaction. */
  async applySupplierReturn(
    manager: EntityManager,
    productId: string,
    branchId: string,
    quantityDelta: number,
    movement: StockMovementInput,
  ): Promise<void> {
    if (
      movement.type !== StockMovementType.SUPPLIER_RETURN ||
      movement.referenceType !== StockMovementReferenceType.SUPPLIER_RETURN
    ) {
      throw new BadRequestException('Invalid supplier-return movement.');
    }
    if (quantityDelta > 0 || (quantityDelta === 0 && !movement.unit)) {
      throw new BadRequestException(
        'A supplier return must remove stock or transition a unit.',
      );
    }

    const stock = await manager
      .createQueryBuilder(Stock, 'stock')
      .setLock('pessimistic_write')
      .where('stock.product_id = :productId', { productId })
      .andWhere('stock.branch_id = :branchId', { branchId })
      .getOne();
    if (!stock)
      throw new NotFoundException('Stock row not found for this return.');
    if (!stock.manage_stock) {
      throw new BadRequestException({
        message:
          'Supplier returns are unavailable while stock tracking is disabled.',
        code: 'STOCK_TRACKING_DISABLED',
      });
    }
    if (stock.quantity + quantityDelta < 0) {
      throw new ConflictException({
        message: 'There is not enough managed stock available for this return.',
        code: 'INSUFFICIENT_STOCK',
        available_quantity: stock.quantity,
      });
    }

    if (quantityDelta !== 0) {
      await manager.update(Stock, stock.id, {
        quantity: stock.quantity + quantityDelta,
      });
    }
    await insertStockMovement(manager, {
      productId,
      branchId,
      quantityDelta,
      quantityBefore: stock.quantity,
      stockManaged: true,
      movement,
    });
  }

  /** Apply a write-off transition to an already locked unit and stock row. */
  async writeOffUnit(
    manager: EntityManager,
    productId: string,
    branchId: string,
    quantityDelta: number,
    movement: UnitEventInput,
  ): Promise<void> {
    const stock = await manager
      .createQueryBuilder(Stock, 'stock')
      .setLock('pessimistic_write')
      .where('stock.product_id = :productId', { productId })
      .andWhere('stock.branch_id = :branchId', { branchId })
      .getOne();
    if (!stock)
      throw new NotFoundException('Stock row not found for this unit.');
    const delta = stock.manage_stock ? quantityDelta : 0;
    if (stock.quantity + delta < 0) {
      throw new ConflictException({
        message: 'No managed stock quantity is available for this unit.',
        code: 'INSUFFICIENT_STOCK',
        available_quantity: stock.quantity,
      });
    }
    if (delta !== 0) {
      await manager.update(Stock, stock.id, {
        quantity: stock.quantity + delta,
      });
    }
    await insertStockMovement(manager, {
      productId,
      branchId,
      quantityDelta: delta,
      quantityBefore: stock.quantity,
      stockManaged: stock.manage_stock,
      movement,
    });
  }

  /**
   * Record a change StockService just made to a locked stock row (Phase 1
   * T1). `stock` is the row as read under the lock, before the change. An
   * untracked row (manage_stock false) doesn't move: its unit's status
   * change is still recorded, with quantity_delta 0 and stock_managed
   * false; without a unit there's nothing to record.
   */
  private async recordChange(
    manager: EntityManager,
    stock: Stock,
    quantityDelta: number,
    movement: StockMovementInput,
  ): Promise<void> {
    if (!stock.manage_stock && !movement.unit) return;
    await insertStockMovement(manager, {
      productId: stock.product_id,
      branchId: stock.branch_id,
      quantityDelta: stock.manage_stock ? quantityDelta : 0,
      quantityBefore: stock.quantity,
      stockManaged: stock.manage_stock,
      movement,
    });
  }

  /**
   * Decrement stock for a sold line as part of a larger transaction
   * (typically SalesService.completeSale). Enlists in the caller's
   * EntityManager so that if the outer transaction rolls back — for
   * any reason, including a later line failing — this decrement rolls
   * back with it. Never opens its own transaction.
   *
   * Behavior:
   *   - If no stock row exists for (product, branch): the insufficient-
   *     stock 409 below with available 0. Products are a global catalog
   *     (MakeProductsCatalogGlobal), so a product never brought in at
   *     this branch has no row: the branch simply has none to sell.
   *   - If stock.manage_stock is false: silent no-op. Untracked
   *     products (services, unlimited SIMs, etc.) don't move inventory.
   *   - If stock.quantity < qty: throw 409 Conflict with the product
   *     name and current available quantity, so the frontend can show
   *     "Only 3 of iPhone 15 Pro left" instead of a generic error. The
   *     body is { message, product_id }.
   *   - Otherwise: UPDATE stock SET quantity = quantity - qty.
   *
   * Concurrency:
   *   We SELECT ... FOR UPDATE the stock row first to serialize
   *   concurrent decrements of the same (product, branch). Without
   *   the lock, two cashiers ringing up the last unit at the same
   *   moment could both pass the quantity >= qty check and both
   *   decrement, leaving quantity = -1. The DB CHK_stock_quantity_nonneg
   *   would catch it as a 500, but we want a clean 409 for the loser
   *   of the race, not a check violation.
   *
   * Why productNameForError is passed in rather than looked up:
   *   The caller (SalesService.completeSale) already has the product
   *   name from the sale line's product_name_snapshot column. Passing
   *   it in saves a join and keeps this method single-purpose.
   *
   * Must be called inside a transaction; will throw if `manager` is
   * outside one (TypeORM's setLock enforces this).
   */
  async decrementForSale(
    manager: EntityManager,
    productId: string,
    branchId: string,
    qty: number,
    productNameForError: string,
    movement: StockMovementInput,
  ): Promise<void> {
    // Lock the stock row for this (product, branch) pair. Serializes
    // concurrent completeSale calls on the same product at the same branch.
    const stock = await manager
      .createQueryBuilder(Stock, 'stock')
      .setLock('pessimistic_write')
      .where('stock.product_id = :productId', { productId })
      .andWhere('stock.branch_id = :branchId', { branchId })
      .getOne();

    // Untracked products (services, reloads, etc.) don't move inventory.
    if (stock && !stock.manage_stock) {
      await this.recordChange(manager, stock, -qty, movement);
      return;
    }

    const available = stock?.quantity ?? 0;
    if (!stock || available < qty) {
      // product_id lets the till find the line(s) (Phase 6.4 P5-2);
      // completeSale adds the sale_line_id.
      throw new ConflictException({
        message:
          `Insufficient stock for "${productNameForError}": ` +
          `requested ${qty}, available ${available}`,
        product_id: productId,
      });
    }

    await manager
      .createQueryBuilder()
      .update(Stock)
      .set({ quantity: () => `quantity - ${qty}` })
      .where('id = :id', { id: stock.id })
      .execute();
    await this.recordChange(manager, stock, -qty, movement);
  }

  /**
   * Re-increment stock for a line on a voided sale, as part of a larger
   * transaction (typically SalesService.voidSale). Enlists in the caller's
   * EntityManager so that if the outer transaction rolls back — for any
   * reason, including a later line failing — this increment rolls back
   * with it. Never opens its own transaction.
   *
   * The mirror of decrementForSale, with two deliberate asymmetries:
   *
   *   1. No upper bound to check. Adding stock back can't fail on
   *      business grounds — inventory can go arbitrarily high on
   *      reversal. That means no 409 path here; the method has fewer
   *      branches than its twin.
   *
   *   2. Missing stock row is still a 500-level integrity error. A
   *      COMPLETED sale had this line's stock decremented at complete
   *      time — the row MUST exist by the time we're voiding. If it
   *      doesn't, something is very wrong with the data, not with
   *      this business flow.
   *
   * Behavior:
   *   - If no stock row exists for (product, branch): raw Error → 500.
   *   - If stock.manage_stock is false: silent no-op. Symmetric to
   *     decrement — we never touched it going in, don't touch it coming
   *     out. Services, reloads, unlimited SIMs, etc.
   *   - Otherwise: UPDATE stock SET quantity = quantity + qty.
   *
   * Concurrency:
   *   We SELECT ... FOR UPDATE the stock row before mutating, same as
   *   decrementForSale. Serializes against concurrent decrements or
   *   increments of the same (product, branch). Without the lock, a
   *   void racing against another cashier's completeSale on the same
   *   product could interleave reads and produce a lost update.
   *
   * Must be called inside a transaction; will throw if `manager` is
   * outside one (TypeORM's setLock enforces this).
   */
  async incrementForReversal(
    manager: EntityManager,
    productId: string,
    branchId: string,
    qty: number,
    movement: StockMovementInput,
  ): Promise<void> {
    const stock = await manager
      .createQueryBuilder(Stock, 'stock')
      .setLock('pessimistic_write')
      .where('stock.product_id = :productId', { productId })
      .andWhere('stock.branch_id = :branchId', { branchId })
      .getOne();

    if (!stock) {
      // Data integrity failure — if we're voiding a sale, this line's
      // stock row was here when we decremented at complete time. Its
      // absence now indicates the row was deleted out from under us,
      // which should never happen.
      throw new Error(
        `Stock row missing for product ${productId} at branch ${branchId}. ` +
          `This indicates a data integrity issue — stock rows for voided ` +
          `sale lines must exist at void time.`,
      );
    }

    // Untracked products don't move inventory in either direction.
    if (!stock.manage_stock) {
      await this.recordChange(manager, stock, qty, movement);
      return;
    }

    await manager
      .createQueryBuilder()
      .update(Stock)
      .set({ quantity: () => `quantity + ${qty}` })
      .where('id = :id', { id: stock.id })
      .execute();
    await this.recordChange(manager, stock, qty, movement);
  }

  /**
   * Decrement stock as part of voiding a sale that had a TRADE_IN
   * payment. Enlists in the caller's EntityManager (typically
   * SalesService.voidSale) so any downstream failure rolls it back
   * with the rest of the void transaction. Never opens its own
   * transaction.
   *
   * Semantically distinct from decrementForSale — this is not a sale,
   * it's the REVERSAL of a trade-in intake. The mechanics are identical
   * (lock the stock row, guard manage_stock, subtract quantity via
   * SQL-side arithmetic), but the error surface and framing are
   * different enough to warrant its own method rather than reusing
   * decrementForSale with a "for-void" flag:
   *
   *   1. The sufficient-stock guard is defensive here, not business
   *      logic. Every trade-in we're voiding was intook via createForTradeIn
   *      inside the same-numbered sale's completeSale — the Stock row
   *      was incremented in that transaction. Insufficient stock at
   *      void time means either data corruption or a concurrent
   *      decrement racing us that shouldn't be possible. We still
   *      throw ConflictException (like decrementForSale) so
   *      the outer transaction rolls back cleanly; the error message
   *      names the void context explicitly.
   *
   *   2. No productName needed — an insufficient-stock error here is
   *      an integrity condition, not a cashier-facing UX message. The
   *      caller reports the IMEI in its own error path if needed.
   *
   * See createForTradeIn (the forward direction) and markReturnedForVoid
   * on ProductUnitsService (the paired PU state transition on void).
   *
   * A FOLLOWUP could unify these three siblings (decrementForSale,
   * incrementForReversal, decrementForVoidedTradeIn) into a single
   * adjustStock(direction, reason) primitive. Slice G keeps them
   * separate to preserve semantic clarity at the call sites.
   */
  async decrementForVoidedTradeIn(
    manager: EntityManager,
    productId: string,
    branchId: string,
    qty: number,
    movement: StockMovementInput,
  ): Promise<void> {
    const stock = await manager
      .createQueryBuilder(Stock, 'stock')
      .setLock('pessimistic_write')
      .where('stock.product_id = :productId', { productId })
      .andWhere('stock.branch_id = :branchId', { branchId })
      .getOne();

    if (!stock) {
      // Data integrity failure. See docstring rationale (1).
      throw new Error(
        `Stock row missing for product ${productId} at branch ${branchId}. ` +
          `This indicates a data integrity issue — a trade-in being voided ` +
          `should have a stock row from its createForTradeIn increment.`,
      );
    }

    // Untracked products don't move inventory. Symmetric to the sibling
    // methods, though a trade-in phone should always be a serialized
    // product (which always has manage_stock = true), so this branch is
    // defensive.
    if (!stock.manage_stock) {
      await this.recordChange(manager, stock, -qty, movement);
      return;
    }

    if (stock.quantity < qty) {
      // Defensive; see docstring rationale (1).
      throw new ConflictException(
        `Insufficient stock for voided trade-in at product ${productId}, ` +
          `branch ${branchId}: requested ${qty}, available ${stock.quantity}. ` +
          `This indicates a data integrity issue — a trade-in intake should ` +
          `have left this stock row incrementable-then-decrementable.`,
      );
    }

    await manager
      .createQueryBuilder()
      .update(Stock)
      .set({ quantity: () => `quantity - ${qty}` })
      .where('id = :id', { id: stock.id })
      .execute();
    await this.recordChange(manager, stock, -qty, movement);
  }

  /**
   * Attach the computed low_stock_alert flag to a Stock row.
   * Rule: alert fires when tracking is enabled AND quantity is at or
   * below the minimum threshold.
   */
  private attachLowStockAlert(stock: Stock): StockWithAlert {
    const low_stock_alert =
      stock.manage_stock && stock.quantity <= stock.min_quantity;
    return Object.assign(stock, { low_stock_alert });
  }
}
