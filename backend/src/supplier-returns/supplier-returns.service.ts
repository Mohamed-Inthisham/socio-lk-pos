import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { createHash, randomUUID } from 'crypto';
import {
  DataSource,
  EntityManager,
  In,
  Brackets,
  QueryFailedError,
  Repository,
} from 'typeorm';
import { AuditAction } from '../audit-log/enums/audit-action.enum';
import { writeAuditEntry } from '../audit-log/utils/write-audit-entry';
import { scopeBranch } from '../common/utils/branch-scope';
import {
  paginate,
  PaginatedResponse,
} from '../common/dto/paginated-response.dto';
import { Product } from '../products/entities/product.entity';
import { TrackingMethod } from '../products/enums/tracking-method.enum';
import { ProductUnitStatus } from '../product-units/enums/product-unit-status.enum';
import { ProductUnitsService } from '../product-units/product-units.service';
import { lockInventoryRows } from '../stock/lock-inventory-rows';
import { Stock } from '../stock/entities/stock.entity';
import { StockService } from '../stock/stock.service';
import {
  StockMovementReferenceType,
  StockMovementType,
} from '../stock/enums/stock-movement-type.enum';
import { StockPurchase } from '../stock-purchases/entities/stock-purchase.entity';
import { StockPurchaseItem } from '../stock-purchases/entities/stock-purchase-item.entity';
import { UserRole } from '../users/enums/user-role.enum';
import { CreateSupplierReturnDto } from './dto/create-supplier-return.dto';
import { ListSupplierReturnsQueryDto } from './dto/list-supplier-returns-query.dto';
import {
  ReturnablePurchaseItemsDto,
  ReturnableUnitDto,
  SupplierReturnCashierDto,
  SupplierReturnLineCashierDto,
  SupplierReturnLineCostDto,
  SupplierReturnProductDto,
  SupplierReturnPurchaseSummaryDto,
  SupplierReturnResponseDto,
  SupplierReturnSummaryDto,
  SupplierReturnUnitDto,
} from './dto/supplier-return-response.dto';
import { SupplierReturn } from './entities/supplier-return.entity';
import { SupplierReturnLine } from './entities/supplier-return-line.entity';
import { SupplierReturnLineUnit } from './entities/supplier-return-line-unit.entity';
import { SupplierReturnReason } from './enums/supplier-return-reason.enum';

const CLIENT_REQUEST_ID_CONSTRAINT = 'UQ_supplier_returns_client_request_id';
const UNIT_RETURN_CONSTRAINT = 'UQ_supplier_return_line_units_product_unit';

type SupplierReturnActor = {
  id: string;
  full_name: string;
  role: UserRole;
  branch_id: string | null;
};

type NormalizedLine = {
  stock_purchase_item_id: string;
  quantity: number;
  pooled_quantity: number;
  product_unit_ids: string[];
};

type NormalizedRequest = {
  client_request_id: string;
  stock_purchase_id: string;
  reason_code: SupplierReturnReason;
  note: string | null;
  items: NormalizedLine[];
};

type OriginUnit = {
  stock_purchase_item_id: string;
  product_unit_id: string;
  product_id: string;
  branch_id: string;
  imei_number: string | null;
  serial_number: string | null;
  status: ProductUnitStatus;
  already_returned: boolean;
};

type ExistingReturnTotals = {
  returned_quantity: number;
  pooled_quantity: number;
};

const CLIENT_ID_CLASH = (error: unknown): boolean =>
  error instanceof QueryFailedError &&
  (error.driverError as { constraint?: string }).constraint ===
    CLIENT_REQUEST_ID_CONSTRAINT;

const UNIT_RETURN_CLASH = (error: unknown): boolean =>
  error instanceof QueryFailedError &&
  (error.driverError as { constraint?: string }).constraint ===
    UNIT_RETURN_CONSTRAINT;

const normalizeRequest = (dto: CreateSupplierReturnDto): NormalizedRequest => ({
  client_request_id: dto.client_request_id.toLowerCase(),
  stock_purchase_id: dto.stock_purchase_id.toLowerCase(),
  reason_code: dto.reason_code,
  note: dto.note?.trim() || null,
  items: dto.items
    .map((line) => ({
      stock_purchase_item_id: line.stock_purchase_item_id.toLowerCase(),
      quantity: line.quantity,
      pooled_quantity: line.pooled_quantity,
      product_unit_ids: (line.product_unit_ids ?? [])
        .map((id) => id.toLowerCase())
        .sort(),
    }))
    .sort((a, b) =>
      a.stock_purchase_item_id < b.stock_purchase_item_id
        ? -1
        : a.stock_purchase_item_id > b.stock_purchase_item_id
          ? 1
          : 0,
    ),
});

const hashRequest = (request: NormalizedRequest): string =>
  createHash('sha256').update(JSON.stringify(request)).digest('hex');

const toCents = (amount: string): number => {
  const [whole, fraction = ''] = amount.split('.');
  return Number(whole) * 100 + Number(fraction.padEnd(2, '0').slice(0, 2));
};

const fromCents = (cents: number): string =>
  `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, '0')}`;

const asCount = (value: unknown): number => {
  const number = Number(value ?? 0);
  return Number.isSafeInteger(number) && number >= 0 ? number : 0;
};

@Injectable()
export class SupplierReturnsService {
  constructor(
    @InjectRepository(SupplierReturn)
    private readonly returnsRepository: Repository<SupplierReturn>,
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly stockService: StockService,
    private readonly productUnitsService: ProductUnitsService,
  ) {}

  async create(
    dto: CreateSupplierReturnDto,
    actor: SupplierReturnActor,
    ip?: string | null,
  ): Promise<{ created: boolean; supplierReturn: SupplierReturnResponseDto }> {
    const request = normalizeRequest(dto);
    const requestHash = hashRequest(request);
    const recorded = await this.findRecorded(
      this.dataSource.manager,
      request.client_request_id,
      requestHash,
      actor,
    );
    if (recorded) return { created: false, supplierReturn: recorded };

    const id = randomUUID();
    const returnNumber = `SR-${id.slice(0, 8).toUpperCase()}`;
    try {
      await this.dataSource.transaction((manager) =>
        this.record(manager, id, returnNumber, request, requestHash, actor, ip),
      );
    } catch (error) {
      if (CLIENT_ID_CLASH(error)) {
        const replay = await this.findRecorded(
          this.dataSource.manager,
          request.client_request_id,
          requestHash,
          actor,
        );
        if (replay) return { created: false, supplierReturn: replay };
        throw error;
      }
      if (UNIT_RETURN_CLASH(error)) {
        throw new ConflictException({
          message:
            'One or more units have already been returned to a supplier.',
          code: 'SUPPLIER_RETURN_UNIT_ALREADY_RECORDED',
        });
      }
      throw error;
    }

    return {
      created: true,
      supplierReturn: await this.findOne(id, actor),
    };
  }

  async findAll(
    query: ListSupplierReturnsQueryDto,
    actor: SupplierReturnActor,
  ): Promise<PaginatedResponse<SupplierReturnSummaryDto>> {
    if (query.startDate && query.endDate && query.startDate > query.endDate) {
      throw new BadRequestException('startDate must not be after endDate.');
    }
    const branchId = scopeBranch(actor, query.branchId);
    const search = query.search?.trim();
    const qb = this.returnsRepository
      .createQueryBuilder('supplierReturn')
      .innerJoinAndSelect('supplierReturn.purchase', 'purchase')
      .innerJoinAndSelect('purchase.supplier', 'supplier')
      .innerJoinAndSelect('purchase.branch', 'branch')
      .innerJoinAndSelect('supplierReturn.created_by', 'creator')
      .leftJoinAndSelect('supplierReturn.lines', 'line');

    if (search) {
      const searchPattern = `%${search}%`;
      qb.andWhere(
        new Brackets((searchQb) => {
          searchQb
            .where('supplierReturn.return_number ILIKE :search', {
              search: searchPattern,
            })
            .orWhere(
              'CAST(supplierReturn.stock_purchase_id AS TEXT) ILIKE :search',
              { search: searchPattern },
            )
            .orWhere('purchase.purchase_number ILIKE :search', {
              search: searchPattern,
            })
            .orWhere('supplier.name ILIKE :search', {
              search: searchPattern,
            })
            .orWhere('branch.name ILIKE :search', {
              search: searchPattern,
            })
            .orWhere('creator.full_name ILIKE :search', {
              search: searchPattern,
            });
        }),
      );
    }

    if (branchId) qb.andWhere('purchase.branch_id = :branchId', { branchId });
    if (query.purchaseId) {
      qb.andWhere('purchase.id = :purchaseId', {
        purchaseId: query.purchaseId,
      });
    }
    if (query.supplierId) {
      qb.andWhere('purchase.supplier_id = :supplierId', {
        supplierId: query.supplierId,
      });
    }
    if (query.reasonCode) {
      qb.andWhere('supplierReturn.reason_code = :reasonCode', {
        reasonCode: query.reasonCode,
      });
    }
    if (query.startDate) {
      qb.andWhere(
        `(supplierReturn.created_at AT TIME ZONE 'Asia/Colombo')::date >= :startDate::date`,
        { startDate: query.startDate },
      );
    }
    if (query.endDate) {
      qb.andWhere(
        `(supplierReturn.created_at AT TIME ZONE 'Asia/Colombo')::date <= :endDate::date`,
        { endDate: query.endDate },
      );
    }

    const page = query.page ?? 1;
    const limit = query.limit ?? 50;
    const [rows, total] = await qb
      .orderBy('supplierReturn.created_at', 'DESC')
      .addOrderBy('supplierReturn.id', 'DESC')
      .skip((page - 1) * limit)
      .take(limit)
      .getManyAndCount();
    return paginate(
      rows.map((row) => this.toSummary(row)),
      total,
      page,
      limit,
    );
  }

  async findOne(
    id: string,
    actor: SupplierReturnActor,
  ): Promise<SupplierReturnResponseDto> {
    const record = await this.returnsRepository
      .createQueryBuilder('supplierReturn')
      .innerJoinAndSelect('supplierReturn.purchase', 'purchase')
      .innerJoinAndSelect('purchase.supplier', 'supplier')
      .innerJoinAndSelect('purchase.branch', 'branch')
      .innerJoinAndSelect('supplierReturn.created_by', 'creator')
      .leftJoinAndSelect('supplierReturn.lines', 'line')
      .leftJoinAndSelect('line.purchase_item', 'purchaseItem')
      .leftJoinAndSelect('purchaseItem.product', 'product')
      .leftJoinAndSelect('line.units', 'lineUnit')
      .leftJoinAndSelect('lineUnit.product_unit', 'productUnit')
      .where('supplierReturn.id = :id', { id })
      .getOne();
    if (!record) throw new NotFoundException('Supplier return not found.');
    scopeBranch(actor, record.purchase.branch_id);
    return this.toResponse(record, actor.role);
  }

  async findPurchaseHistory(
    purchaseId: string,
    query: ListSupplierReturnsQueryDto,
    actor: SupplierReturnActor,
  ): Promise<PaginatedResponse<SupplierReturnSummaryDto>> {
    const purchase = await this.loadPurchase(
      this.dataSource.manager,
      purchaseId,
    );
    scopeBranch(actor, purchase.branch_id);
    return this.findAll({ ...query, purchaseId }, actor);
  }

  async getReturnableItems(
    purchaseId: string,
    actor: SupplierReturnActor,
  ): Promise<ReturnablePurchaseItemsDto> {
    const manager = this.dataSource.manager;
    const purchase = await this.loadPurchase(manager, purchaseId);
    scopeBranch(actor, purchase.branch_id);
    const items = await manager.find(StockPurchaseItem, {
      where: { stock_purchase_id: purchase.id },
      relations: ['product'],
      order: { id: 'ASC' },
    });
    const itemIds = items.map((item) => item.id);
    if (!itemIds.length) {
      return { purchase: this.purchaseSummary(purchase), items: [] };
    }

    const [originUnits, totals, stockRows] = await Promise.all([
      this.loadPurchaseOriginUnits(manager, purchase, itemIds),
      this.loadExistingTotals(manager, itemIds),
      manager.find(Stock, {
        where: {
          branch_id: purchase.branch_id,
          product_id: In(items.map((i) => i.product_id)),
        },
      }),
    ]);
    const originByItem = this.originUnitsByItem(originUnits);
    const stockByProduct = new Map(
      stockRows.map((stock) => [stock.product_id, stock]),
    );
    const totalsByItem = this.totalsMap(totals);

    return {
      purchase: this.purchaseSummary(purchase),
      items: items.map((item) => {
        const origin = originByItem.get(item.id) ?? [];
        const totalsForItem = totalsByItem.get(item.id) ?? {
          returned_quantity: 0,
          pooled_quantity: 0,
        };
        const remaining = Math.max(
          0,
          item.quantity - totalsForItem.returned_quantity,
        );
        const pooledOriginal = Math.max(0, item.quantity - origin.length);
        const pooledRemaining = Math.max(
          0,
          pooledOriginal - totalsForItem.pooled_quantity,
        );
        const stock = stockByProduct.get(item.product_id);
        const managed = !!stock?.manage_stock;
        const stockQuantity = stock?.quantity ?? 0;
        const eligibleUnits = origin.map((unit) =>
          this.toReturnableUnit(unit, managed, remaining, stockQuantity),
        );
        const identifiedInStock = eligibleUnits.filter(
          (unit) => unit.eligible && unit.status === ProductUnitStatus.IN_STOCK,
        ).length;
        const identifiedInspection = eligibleUnits.filter(
          (unit) =>
            unit.eligible && unit.status === ProductUnitStatus.INSPECTION,
        ).length;
        const tracking = item.product.tracking_method;
        let returnableQuantity = 0;
        if (managed && remaining > 0) {
          if (tracking === TrackingMethod.QUANTITY) {
            returnableQuantity = Math.min(
              remaining,
              pooledRemaining,
              stockQuantity,
            );
          } else if (tracking === TrackingMethod.IMEI) {
            returnableQuantity = Math.min(
              remaining,
              identifiedInspection + Math.min(identifiedInStock, stockQuantity),
            );
          } else {
            returnableQuantity = Math.min(
              remaining,
              identifiedInspection +
                Math.min(identifiedInStock + pooledRemaining, stockQuantity),
            );
          }
        }
        const reason = !managed
          ? 'STOCK_TRACKING_DISABLED'
          : remaining === 0
            ? 'PURCHASE_LINE_FULLY_RETURNED'
            : returnableQuantity === 0
              ? 'NO_RETURNABLE_STOCK'
              : null;
        const product: SupplierReturnProductDto = {
          id: item.product_id,
          name: item.product_name_snapshot,
          sku: item.product_sku_snapshot,
          tracking_method: tracking,
        };
        return {
          stock_purchase_item_id: item.id,
          product,
          purchased_quantity: item.quantity,
          returned_quantity: totalsForItem.returned_quantity,
          remaining_quantity: remaining,
          remaining_pooled_quantity: pooledRemaining,
          returnable_quantity: returnableQuantity,
          eligible: returnableQuantity > 0,
          reason,
          units: eligibleUnits,
        };
      }),
    };
  }

  private async record(
    manager: EntityManager,
    id: string,
    returnNumber: string,
    request: NormalizedRequest,
    requestHash: string,
    actor: SupplierReturnActor,
    ip?: string | null,
  ): Promise<void> {
    const purchase = await this.loadPurchase(
      manager,
      request.stock_purchase_id,
    );
    scopeBranch(actor, purchase.branch_id);
    const requestedItemIds = request.items.map(
      (line) => line.stock_purchase_item_id,
    );
    const preliminaryItems = await manager.find(StockPurchaseItem, {
      where: { id: In(requestedItemIds) },
      relations: ['product'],
    });
    this.assertItemsBelongToPurchase(
      preliminaryItems,
      request.stock_purchase_id,
      requestedItemIds,
    );

    // Claim the idempotency key before taking inventory locks, so a concurrent
    // duplicate waits without holding any stock or unit rows.
    await manager.insert(SupplierReturn, {
      id,
      return_number: returnNumber,
      stock_purchase_id: request.stock_purchase_id,
      reason_code: request.reason_code,
      note: request.note,
      created_by_id: actor.id,
      client_request_id: request.client_request_id,
      request_hash: requestHash,
    });

    const stockTargets = preliminaryItems.map((item) => ({
      productId: item.product_id,
      branchId: purchase.branch_id,
    }));
    const unitIds = request.items.flatMap((line) => line.product_unit_ids);
    await lockInventoryRows(manager, { stock: stockTargets, unitIds });

    // The global inventory order ends with purchase-item row locks.
    const lockedItems = await manager
      .createQueryBuilder(StockPurchaseItem, 'item')
      .setLock('pessimistic_write')
      .where('item.id IN (:...itemIds)', { itemIds: requestedItemIds })
      .orderBy('item.id', 'ASC')
      .getMany();
    this.assertItemsBelongToPurchase(
      lockedItems,
      request.stock_purchase_id,
      requestedItemIds,
    );

    const freshPurchase = await this.loadPurchase(
      manager,
      request.stock_purchase_id,
    );
    if (
      freshPurchase.branch_id !== purchase.branch_id ||
      freshPurchase.supplier_id !== purchase.supplier_id
    ) {
      throw new ConflictException(
        'The purchase attribution changed while processing the return.',
      );
    }

    const lockedProductRows = await manager.find(Product, {
      where: { id: In(lockedItems.map((item) => item.product_id)) },
      select: { id: true, tracking_method: true },
    });
    const productById = new Map(
      lockedProductRows.map((product) => [product.id, product]),
    );
    const itemsById = new Map(lockedItems.map((item) => [item.id, item]));
    const stockRows = await manager.find(Stock, {
      where: {
        branch_id: purchase.branch_id,
        product_id: In(lockedItems.map((item) => item.product_id)),
      },
    });
    const stockByProduct = new Map(
      stockRows.map((stock) => [stock.product_id, stock]),
    );
    const totalsByItem = this.totalsMap(
      await this.loadExistingTotals(manager, requestedItemIds),
    );
    const originUnits = await this.loadPurchaseOriginUnits(
      manager,
      purchase,
      requestedItemIds,
    );
    const originByItem = this.originUnitsByItem(originUnits);
    const originByUnit = new Map(
      originUnits.map((unit) => [unit.product_unit_id, unit]),
    );
    const requestedUnits = new Map<string, OriginUnit>();
    const decrementsByProduct = new Map<string, number>();

    for (const line of request.items) {
      const item = itemsById.get(line.stock_purchase_item_id)!;
      const product = productById.get(item.product_id);
      if (!product)
        throw new ConflictException(
          'A purchase product is no longer available.',
        );
      const tracking = product.tracking_method;
      const ids = line.product_unit_ids;
      if (ids.length + line.pooled_quantity !== line.quantity) {
        throw new BadRequestException({
          message:
            'Identified units and pooled quantity must equal the requested return quantity.',
          code: 'SUPPLIER_RETURN_QUANTITY_MISMATCH',
        });
      }
      if (tracking === TrackingMethod.QUANTITY && ids.length > 0) {
        throw new BadRequestException(
          'Quantity-tracked purchase lines cannot name product units.',
        );
      }
      if (
        tracking === TrackingMethod.IMEI &&
        (line.pooled_quantity !== 0 || ids.length !== line.quantity)
      ) {
        throw new BadRequestException(
          'IMEI returns require one identified unit per returned unit.',
        );
      }

      const totals = totalsByItem.get(item.id) ?? {
        returned_quantity: 0,
        pooled_quantity: 0,
      };
      if (totals.returned_quantity + line.quantity > item.quantity) {
        throw new ConflictException({
          message:
            'The requested quantity exceeds the purchase line remaining quantity.',
          code: 'SUPPLIER_RETURN_QUANTITY_EXCEEDED',
          stock_purchase_item_id: item.id,
          remaining_quantity: Math.max(
            0,
            item.quantity - totals.returned_quantity,
          ),
        });
      }

      const originalUnits = originByItem.get(item.id) ?? [];
      const originalPooled = item.quantity - originalUnits.length;
      if (originalPooled < 0) {
        throw new ConflictException(
          'Purchase line has more identified units than its quantity.',
        );
      }
      if (
        tracking === TrackingMethod.IMEI &&
        originalUnits.length !== item.quantity
      ) {
        throw new ConflictException(
          'The IMEI purchase line is missing its original unit movements.',
        );
      }
      if (totals.pooled_quantity + line.pooled_quantity > originalPooled) {
        throw new ConflictException({
          message:
            'The pooled quantity exceeds the purchase line unidentified remainder.',
          code: 'SUPPLIER_RETURN_POOLED_QUANTITY_EXCEEDED',
          stock_purchase_item_id: item.id,
          remaining_pooled_quantity: Math.max(
            0,
            originalPooled - totals.pooled_quantity,
          ),
        });
      }

      const stock = stockByProduct.get(item.product_id);
      if (!stock)
        throw new NotFoundException(
          'Stock row not found for this purchase line.',
        );
      if (!stock.manage_stock) {
        throw new BadRequestException({
          message:
            'Supplier returns are unavailable while stock tracking is disabled.',
          code: 'STOCK_TRACKING_DISABLED',
        });
      }

      let inStockUnitCount = 0;
      for (const unitId of ids) {
        const origin = originByUnit.get(unitId);
        if (!origin || origin.stock_purchase_item_id !== item.id) {
          throw new ConflictException({
            message:
              'The selected unit was not received on this purchase item.',
            code: 'SUPPLIER_RETURN_UNIT_PURCHASE_MISMATCH',
            unit_id: unitId,
            stock_purchase_item_id: item.id,
          });
        }
        if (
          origin.product_id !== item.product_id ||
          origin.branch_id !== purchase.branch_id
        ) {
          throw new ConflictException({
            message:
              'The selected unit does not match this purchase item product and branch.',
            code: 'SUPPLIER_RETURN_UNIT_PURCHASE_MISMATCH',
            unit_id: unitId,
          });
        }
        if (origin.already_returned) {
          throw new ConflictException({
            message: 'This unit has already been returned to a supplier.',
            code: 'SUPPLIER_RETURN_UNIT_ALREADY_RECORDED',
            unit_id: unitId,
          });
        }
        if (
          origin.status !== ProductUnitStatus.IN_STOCK &&
          origin.status !== ProductUnitStatus.INSPECTION
        ) {
          throw new ConflictException({
            message: `Unit ${unitId} cannot be returned in status ${origin.status}.`,
            code: 'SUPPLIER_RETURN_UNIT_NOT_ELIGIBLE',
            unit_id: unitId,
            status: origin.status,
          });
        }
        requestedUnits.set(unitId, origin);
        if (origin.status === ProductUnitStatus.IN_STOCK) inStockUnitCount += 1;
      }
      decrementsByProduct.set(
        item.product_id,
        (decrementsByProduct.get(item.product_id) ?? 0) +
          line.pooled_quantity +
          inStockUnitCount,
      );
    }

    for (const [productId, quantity] of decrementsByProduct) {
      const stock = stockByProduct.get(productId)!;
      if (quantity > stock.quantity) {
        throw new ConflictException({
          message:
            'There is not enough managed stock available for this return.',
          code: 'INSUFFICIENT_STOCK',
          available_quantity: stock.quantity,
        });
      }
    }

    const savedLines = new Map<string, SupplierReturnLine>();
    for (const line of request.items) {
      const item = itemsById.get(line.stock_purchase_item_id)!;
      const savedLine = await manager.save(
        manager.create(SupplierReturnLine, {
          supplier_return_id: id,
          stock_purchase_item_id: item.id,
          quantity: line.quantity,
          unit_cost_snapshot: item.unit_buying_price,
        }),
      );
      savedLines.set(item.id, savedLine);
      for (const unitId of line.product_unit_ids) {
        await manager.insert(SupplierReturnLineUnit, {
          supplier_return_line_id: savedLine.id,
          product_unit_id: unitId,
        });
      }
    }

    for (const line of request.items) {
      const item = itemsById.get(line.stock_purchase_item_id)!;
      const savedLine = savedLines.get(item.id)!;
      if (line.pooled_quantity > 0) {
        await this.stockService.applySupplierReturn(
          manager,
          item.product_id,
          purchase.branch_id,
          -line.pooled_quantity,
          this.movement(request, savedLine.id, actor.id),
        );
      }
      for (const unitId of line.product_unit_ids) {
        const origin = requestedUnits.get(unitId)!;
        const previousStatus =
          await this.productUnitsService.markSupplierReturned(manager, unitId);
        await this.stockService.applySupplierReturn(
          manager,
          item.product_id,
          purchase.branch_id,
          previousStatus === ProductUnitStatus.IN_STOCK ? -1 : 0,
          {
            ...this.movement(request, savedLine.id, actor.id),
            unit: {
              id: unitId,
              from: origin.status,
              to: ProductUnitStatus.SUPPLIER_RETURNED,
            },
          },
        );
      }
    }

    await writeAuditEntry(manager, {
      actor,
      action: AuditAction.CREATE,
      entityType: 'SupplierReturn',
      entityId: id,
      description:
        `Supplier return ${returnNumber} recorded against purchase ${purchase.purchase_number}: ` +
        `${request.items.length} line${request.items.length === 1 ? '' : 's'}, reason ${request.reason_code}.`,
      changes: {
        stock_purchase_id: { old: null, new: purchase.id },
        supplier_id: { old: null, new: purchase.supplier_id },
        branch_id: { old: null, new: purchase.branch_id },
        reason_code: { old: null, new: request.reason_code },
        note: { old: null, new: request.note },
        lines: {
          old: null,
          new: request.items.map((line) => ({
            stock_purchase_item_id: line.stock_purchase_item_id,
            product_id: itemsById.get(line.stock_purchase_item_id)!.product_id,
            quantity: line.quantity,
            pooled_quantity: line.pooled_quantity,
            product_unit_ids: line.product_unit_ids,
          })),
        },
      },
      ip,
    });
  }

  private movement(
    request: NormalizedRequest,
    lineId: string,
    actorId: string,
  ) {
    return {
      type: StockMovementType.SUPPLIER_RETURN,
      referenceType: StockMovementReferenceType.SUPPLIER_RETURN,
      referenceId: lineId,
      createdById: actorId,
      reasonCode: request.reason_code,
      note: request.note,
    } as const;
  }

  private async findRecorded(
    manager: EntityManager,
    clientRequestId: string,
    requestHash: string,
    actor: SupplierReturnActor,
  ): Promise<SupplierReturnResponseDto | null> {
    const record = await manager.findOne(SupplierReturn, {
      where: { client_request_id: clientRequestId },
      select: { id: true, created_by_id: true, request_hash: true },
    });
    if (!record) return null;
    if (
      record.created_by_id !== actor.id ||
      record.request_hash !== requestHash
    ) {
      throw new ConflictException({
        message:
          'This client request ID was already used for a different supplier return.',
        code: 'CLIENT_REQUEST_ID_CONFLICT',
      });
    }
    return this.findOne(record.id, actor);
  }

  private async loadPurchase(
    manager: EntityManager,
    purchaseId: string,
  ): Promise<StockPurchase> {
    const purchase = await manager.findOne(StockPurchase, {
      where: { id: purchaseId },
      relations: ['supplier', 'branch'],
    });
    if (!purchase) throw new NotFoundException('Stock purchase not found.');
    if (!purchase.supplier || !purchase.branch) {
      throw new ConflictException(
        'The purchase supplier or branch relationship is missing.',
      );
    }
    return purchase;
  }

  private assertItemsBelongToPurchase(
    items: StockPurchaseItem[],
    purchaseId: string,
    expectedIds: string[],
  ): void {
    const byId = new Map(items.map((item) => [item.id.toLowerCase(), item]));
    for (const id of expectedIds) {
      const item = byId.get(id.toLowerCase());
      if (
        !item ||
        item.stock_purchase_id.toLowerCase() !== purchaseId.toLowerCase()
      ) {
        throw new BadRequestException({
          message:
            'Every purchase item must belong to the selected stock purchase.',
          code: 'PURCHASE_ITEM_MISMATCH',
          stock_purchase_item_id: id,
        });
      }
    }
  }

  private async loadExistingTotals(
    manager: EntityManager,
    itemIds: string[],
  ): Promise<
    Array<{
      stock_purchase_item_id: string;
      returned_quantity: string | number;
      pooled_quantity: string | number;
    }>
  > {
    if (!itemIds.length) return [];
    return manager.query(
      `SELECT line."stock_purchase_item_id",
              COALESCE(SUM(line."quantity"), 0)::int AS "returned_quantity",
              COALESCE(SUM(line."quantity" - COALESCE(unit_count."unit_count", 0)), 0)::int AS "pooled_quantity"
         FROM "supplier_return_lines" line
         JOIN "supplier_returns" ret ON ret."id" = line."supplier_return_id"
         LEFT JOIN (
           SELECT "supplier_return_line_id", COUNT(*)::int AS "unit_count"
             FROM "supplier_return_line_units"
            GROUP BY "supplier_return_line_id"
         ) unit_count ON unit_count."supplier_return_line_id" = line."id"
        WHERE line."stock_purchase_item_id" = ANY($1::uuid[])
        GROUP BY line."stock_purchase_item_id"`,
      [itemIds],
    );
  }

  private totalsMap(
    rows: Array<{
      stock_purchase_item_id: string;
      returned_quantity: string | number;
      pooled_quantity: string | number;
    }>,
  ): Map<string, ExistingReturnTotals> {
    return new Map(
      rows.map((row) => [
        row.stock_purchase_item_id.toLowerCase(),
        {
          returned_quantity: asCount(row.returned_quantity),
          pooled_quantity: asCount(row.pooled_quantity),
        },
      ]),
    );
  }

  private async loadPurchaseOriginUnits(
    manager: EntityManager,
    purchase: StockPurchase,
    itemIds: string[],
  ): Promise<OriginUnit[]> {
    if (!itemIds.length) return [];
    return manager.query(
      `SELECT item."id" AS "stock_purchase_item_id",
              unit."id" AS "product_unit_id",
              unit."product_id",
              unit."branch_id",
              unit."imei_number",
              unit."serial_number",
              unit."status",
              EXISTS (
                SELECT 1 FROM "supplier_return_line_units" returned
                 WHERE returned."product_unit_id" = unit."id"
              ) AS "already_returned"
         FROM "stock_movements" movement
         JOIN "stock_purchase_items" item
           ON item."id" = movement."reference_id"
          AND item."product_id" = movement."product_id"
          AND item."stock_purchase_id" = $1
         JOIN "product_units" unit
           ON unit."id" = movement."product_unit_id"
          AND unit."product_id" = movement."product_id"
          AND unit."branch_id" = movement."branch_id"
        WHERE item."id" = ANY($2::uuid[])
          AND movement."movement_type" = $3
          AND movement."reference_type" = $4
          AND movement."branch_id" = $5
          AND movement."product_unit_id" IS NOT NULL
        ORDER BY item."id", unit."id"`,
      [
        purchase.id,
        itemIds,
        StockMovementType.PURCHASE,
        StockMovementReferenceType.STOCK_PURCHASE_ITEM,
        purchase.branch_id,
      ],
    );
  }

  private originUnitsByItem(units: OriginUnit[]): Map<string, OriginUnit[]> {
    const byItem = new Map<string, OriginUnit[]>();
    for (const unit of units) {
      const itemId = unit.stock_purchase_item_id.toLowerCase();
      byItem.set(itemId, [...(byItem.get(itemId) ?? []), unit]);
    }
    return byItem;
  }

  private purchaseSummary(
    purchase: StockPurchase,
  ): SupplierReturnPurchaseSummaryDto {
    return {
      id: purchase.id,
      purchase_number: purchase.purchase_number,
      supplier: { id: purchase.supplier.id, name: purchase.supplier.name },
      branch: { id: purchase.branch.id, name: purchase.branch.name },
    };
  }

  private toSummary(record: SupplierReturn): SupplierReturnSummaryDto {
    return {
      id: record.id,
      return_number: record.return_number,
      stock_purchase_id: record.stock_purchase_id,
      returned_quantity: (record.lines ?? []).reduce(
        (total, line) => total + Number(line.quantity),
        0,
      ),
      purchase: this.purchaseSummary(record.purchase),
      reason_code: record.reason_code,
      note: record.note,
      created_by: {
        id: record.created_by.id,
        full_name: record.created_by.full_name,
      },
      created_at: record.created_at,
    };
  }

  private toResponse(
    record: SupplierReturn,
    role: UserRole,
  ): SupplierReturnResponseDto {
    const lines = (record.lines ?? []).map((line) => {
      const item = line.purchase_item;
      const product: SupplierReturnProductDto = {
        id: item.product_id,
        name: item.product_name_snapshot,
        sku: item.product_sku_snapshot,
        tracking_method: item.product.tracking_method,
      };
      const units: SupplierReturnUnitDto[] = (line.units ?? []).map((link) => ({
        id: link.product_unit.id,
        imei_number: link.product_unit.imei_number,
        serial_number: link.product_unit.serial_number,
        status: link.product_unit.status,
      }));
      const safeLine: SupplierReturnLineCashierDto = {
        id: line.id,
        stock_purchase_item_id: line.stock_purchase_item_id,
        product,
        quantity: line.quantity,
        pooled_quantity: Math.max(0, line.quantity - units.length),
        units,
      };
      if (role === UserRole.ADMIN || role === UserRole.MANAGER) {
        const costLine: SupplierReturnLineCostDto = {
          ...safeLine,
          unit_cost_snapshot: line.unit_cost_snapshot,
          line_cost_total: fromCents(
            toCents(line.unit_cost_snapshot) * line.quantity,
          ),
        };
        return costLine;
      }
      return safeLine;
    });

    const base: SupplierReturnCashierDto = {
      id: record.id,
      return_number: record.return_number,
      stock_purchase_id: record.stock_purchase_id,
      purchase: this.purchaseSummary(record.purchase),
      reason_code: record.reason_code,
      note: record.note,
      created_by: {
        id: record.created_by.id,
        full_name: record.created_by.full_name,
      },
      created_at: record.created_at,
      lines,
    };
    if (role === UserRole.ADMIN || role === UserRole.MANAGER) {
      return base;
    }
    return base;
  }

  private toReturnableUnit(
    origin: OriginUnit,
    managed: boolean,
    remaining: number,
    stockQuantity: number,
  ): ReturnableUnitDto {
    const statusEligible =
      origin.status === ProductUnitStatus.IN_STOCK ||
      origin.status === ProductUnitStatus.INSPECTION;
    const reason = origin.already_returned
      ? 'UNIT_ALREADY_RETURNED'
      : !statusEligible
        ? 'UNIT_STATUS_NOT_RETURNABLE'
        : !managed
          ? 'STOCK_TRACKING_DISABLED'
          : origin.status === ProductUnitStatus.IN_STOCK && stockQuantity <= 0
            ? 'NO_MANAGED_STOCK'
            : remaining === 0
              ? 'PURCHASE_LINE_FULLY_RETURNED'
              : null;
    return {
      id: origin.product_unit_id,
      imei_number: origin.imei_number,
      serial_number: origin.serial_number,
      status: origin.status,
      eligible: reason === null,
      reason,
    };
  }
}
