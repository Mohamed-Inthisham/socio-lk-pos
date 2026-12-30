import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, In, Repository } from 'typeorm';
import { Branch } from '../branches/entities/branch.entity';
import { Product } from '../products/entities/product.entity';
import { TrackingMethod } from '../products/enums/tracking-method.enum';
import { ProductUnit } from '../product-units/entities/product-unit.entity';
import { ProductUnitStatus } from '../product-units/enums/product-unit-status.enum';
import { Stock } from '../stock/entities/stock.entity';
import { insertStockMovement } from '../stock/stock-movements';
import { lockInventoryRows } from '../stock/lock-inventory-rows';
import { StockMovementReferenceType, StockMovementType } from '../stock/enums/stock-movement-type.enum';
import { UserRole } from '../users/enums/user-role.enum';
import { scopeBranch } from '../common/utils/branch-scope';
import { AuditAction } from '../audit-log/enums/audit-action.enum';
import { writeAuditEntry } from '../audit-log/utils/write-audit-entry';
import { CreateStockReconciliationDto } from './dto/create-stock-reconciliation.dto';
import { CountStockReconciliationDto } from './dto/count-stock-reconciliation.dto';
import { ScanStockReconciliationDto } from './dto/scan-stock-reconciliation.dto';
import { ReviewStockReconciliationDto } from './dto/review-stock-reconciliation.dto';
import { AcknowledgeDiscrepancyDto } from './dto/acknowledge-discrepancy.dto';
import { ReconciliationReasonDto } from './dto/reason.dto';
import { PooledCountStockReconciliationDto } from './dto/pooled-count-stock-reconciliation.dto';
import { RecountStockReconciliationDto } from './dto/recount-stock-reconciliation.dto';
import { StockReconciliation } from './entities/stock-reconciliation.entity';
import { StockReconciliationProduct } from './entities/stock-reconciliation-product.entity';
import { StockReconciliationUnit } from './entities/stock-reconciliation-unit.entity';
import { StockReconciliationEvent } from './entities/stock-reconciliation-event.entity';
import { StockReconciliationObservation } from './enums/stock-reconciliation-observation.enum';
import { StockReconciliationScope } from './enums/stock-reconciliation-scope.enum';
import { ACTIVE_RECONCILIATION_STATUSES, StockReconciliationStatus } from './enums/stock-reconciliation-status.enum';

type Actor = { id: string; full_name: string; role: UserRole; branch_id: string | null };
const DISPLAY_UNIT_STATUSES = [ProductUnitStatus.IN_STOCK, ProductUnitStatus.INSPECTION, ProductUnitStatus.WRITTEN_OFF];

@Injectable()
export class StockReconciliationService {
  constructor(
    @InjectRepository(StockReconciliation) private readonly reconciliationRepo: Repository<StockReconciliation>,
    @InjectRepository(StockReconciliationProduct) private readonly productRepo: Repository<StockReconciliationProduct>,
    @InjectRepository(StockReconciliationUnit) private readonly unitRepo: Repository<StockReconciliationUnit>,
    @InjectRepository(StockReconciliationEvent) private readonly eventRepo: Repository<StockReconciliationEvent>,
    @InjectDataSource() private readonly dataSource: DataSource,
  ) {}

  async create(dto: CreateStockReconciliationDto, actor: Actor) {
    this.assertRole(actor);
    this.assertBranch(actor, dto.branch_id);
    if (dto.scope_type === StockReconciliationScope.SELECTED && (!dto.product_ids || dto.product_ids.length === 0)) {
      throw new BadRequestException('Select at least one product.');
    }
    return this.dataSource.transaction(async (manager) => {
      const branch = await manager.findOne(Branch, { where: { id: dto.branch_id } });
      if (!branch || !branch.is_active) throw new BadRequestException('Select an active branch.');
      const active = await manager.getRepository(StockReconciliation).createQueryBuilder('r').setLock('pessimistic_read')
        .where('r.branch_id = :branchId', { branchId: dto.branch_id }).andWhere('r.status IN (:...statuses)', { statuses: ACTIVE_RECONCILIATION_STATUSES }).getOne();
      if (active) throw new ConflictException({ message: 'This branch already has an active reconciliation.', code: 'RECONCILIATION_ACTIVE_EXISTS', reconciliation_id: active.id });
      if (dto.client_request_id) {
        const replay = await manager.findOne(StockReconciliation, { where: { client_request_id: dto.client_request_id } });
        if (replay) {
          if (replay.created_by_id !== actor.id) throw new ConflictException({ message: 'This request id was already used by another user.', code: 'CLIENT_REQUEST_ID_CONFLICT' });
          return this.detail(manager, replay.id, actor);
        }
      }
      const stocks = await manager.getRepository(Stock).find({ where: { branch_id: dto.branch_id, manage_stock: true }, relations: ['product'] });
      const selected = dto.scope_type === StockReconciliationScope.SELECTED ? new Set(dto.product_ids) : null;
      const eligible = stocks.filter((s) => !selected || selected.has(s.product_id));
      if (selected && eligible.length !== selected.size) throw new BadRequestException('One or more selected products have no managed stock row at this branch.');
      const reconciliation = await manager.save(StockReconciliation, manager.create(StockReconciliation, {
        branch_id: dto.branch_id, scope_type: dto.scope_type, status: StockReconciliationStatus.DRAFT,
        counter_id: actor.id, created_by_id: actor.id, client_request_id: dto.client_request_id ?? null,
        notes: dto.notes?.trim() || null,
      }));
      for (const stock of eligible) {
        const latest = await manager.query<{ seq: string }[]>(
          `SELECT seq FROM stock_movements WHERE product_id = $1 AND branch_id = $2 ORDER BY seq DESC LIMIT 1`,
          [stock.product_id, stock.branch_id],
        );
        const row = await manager.save(StockReconciliationProduct, manager.create(StockReconciliationProduct, {
          reconciliation_id: reconciliation.id, product_id: stock.product_id,
          tracking_method_snapshot: stock.product?.tracking_method ?? TrackingMethod.QUANTITY,
          manage_stock_snapshot: stock.manage_stock, expected_quantity: stock.quantity,
          expected_movement_seq: latest[0]?.seq ?? null,
          expected_stock_updated_at: stock.updated_at,
        }));
        if (row.tracking_method_snapshot !== TrackingMethod.QUANTITY) {
          const units = await manager.find(ProductUnit, { where: { product_id: stock.product_id, branch_id: stock.branch_id, status: In(DISPLAY_UNIT_STATUSES) } });
          for (const unit of units) await manager.save(StockReconciliationUnit, manager.create(StockReconciliationUnit, {
            reconciliation_product_id: row.id, product_unit_id: unit.id,
            identifier_type: row.tracking_method_snapshot, identifier_value: unit.imei, expected_imei: unit.imei, expected_imei_number: unit.imei_number, expected_serial_number: unit.serial_number,
            expected_status: unit.status,
            observation: unit.status === ProductUnitStatus.IN_STOCK ? StockReconciliationObservation.MISSING : StockReconciliationObservation.INELIGIBLE,
          }));
        }
      }
      await this.event(manager, reconciliation, actor, 'CREATE', null, reconciliation.status, { product_count: eligible.length });
      await writeAuditEntry(manager, { actor, action: AuditAction.RECONCILIATION_CREATE, entityType: 'StockReconciliation', entityId: reconciliation.id, description: 'Created stock reconciliation.', changes: { status: { old: null, new: reconciliation.status } } });
      return this.detail(manager, reconciliation.id, actor);
    });
  }

  async list(actor: Actor, branchId?: string, status?: StockReconciliationStatus) {
    this.assertRole(actor);
    const scopedBranchId = scopeBranch(actor, branchId);
    const qb = this.reconciliationRepo.createQueryBuilder('r').leftJoinAndSelect('r.branch', 'branch').leftJoinAndSelect('r.counter', 'counter').orderBy('r.created_at', 'DESC');
    if (scopedBranchId) qb.andWhere('r.branch_id = :branchId', { branchId: scopedBranchId });
    if (status) qb.andWhere('r.status = :status', { status });
    const data = await qb.getMany();
    return { data, meta: { total: data.length } };
  }

  async findOne(id: string, actor: Actor) {
    this.assertRole(actor);
    return this.dataSource.transaction((manager) => this.detail(manager, id, actor));
  }

  async count(id: string, productId: string, dto: CountStockReconciliationDto, actor: Actor) {
    this.assertRole(actor);
    return this.dataSource.transaction(async (manager) => {
      const r = await this.lockReconciliation(manager, id); this.assertAccess(actor, r); this.assertCounter(actor, r); this.assertEditable(r);
      const product = await this.productRepoFor(manager).findOne({ where: { reconciliation_id: id, product_id: productId } });
      if (!product) throw new NotFoundException('Product is not in this reconciliation.');
      if (product.tracking_method_snapshot !== TrackingMethod.QUANTITY) throw new BadRequestException('Identifier-tracked products require identifier scans or pooled serial counts.');
      const previous = { counted_quantity: product.counted_quantity, pooled_counted_quantity: product.pooled_counted_quantity, revision: product.revision };
      product.counted_quantity = dto.counted_quantity;
      product.count_status = 'COUNTED'; product.revision += 1; product.review_note = dto.note?.trim() || product.review_note;
      await manager.save(product);
      if (r.status === StockReconciliationStatus.DRAFT) { r.status = StockReconciliationStatus.COUNTING; await manager.save(r); }
      await this.event(manager, r, actor, r.status === StockReconciliationStatus.RETURNED ? 'CORRECTION' : 'COUNT', r.status, r.status, { product_id: productId, revision: product.revision, previous, counted_quantity: product.counted_quantity, pooled_counted_quantity: product.pooled_counted_quantity });
      await writeAuditEntry(manager, { actor, action: r.status === StockReconciliationStatus.RETURNED ? AuditAction.RECONCILIATION_CORRECTION : AuditAction.RECONCILIATION_COUNT, entityType: 'StockReconciliationProduct', entityId: product.id, description: 'Saved a physical stock count.', changes: { counted_quantity: { old: previous.counted_quantity, new: product.counted_quantity }, pooled_counted_quantity: { old: previous.pooled_counted_quantity, new: product.pooled_counted_quantity }, revision: { old: previous.revision, new: product.revision } } });
      return this.detail(manager, id, actor);
    });
  }

  async scan(id: string, productId: string, dto: ScanStockReconciliationDto, actor: Actor) {
    this.assertRole(actor);
    return this.dataSource.transaction(async (manager) => {
      const r = await this.lockReconciliation(manager, id); this.assertAccess(actor, r); this.assertCounter(actor, r); this.assertEditable(r);
      const product = await this.productRepoFor(manager).findOne({ where: { reconciliation_id: id, product_id: productId } });
      if (!product || product.tracking_method_snapshot === TrackingMethod.QUANTITY) throw new BadRequestException('This product requires a quantity count.');
      if (String(dto.identifier_type) !== String(product.tracking_method_snapshot)) throw new BadRequestException(`This product requires ${product.tracking_method_snapshot} identifiers.`);
      const value = dto.identifier.trim();
      const duplicate = await manager.getRepository(StockReconciliationUnit).createQueryBuilder('u').innerJoin('u.reconciliation_product', 'p').where('p.reconciliation_id = :reconciliationId', { reconciliationId: id }).andWhere('u.identifier_value = :value', { value }).getOne();
      if (duplicate && duplicate.observation !== StockReconciliationObservation.MISSING) throw new ConflictException({ message: 'This identifier was already scanned.', code: 'RECONCILIATION_DUPLICATE_SCAN' });
      const unit = await manager.getRepository(ProductUnit).createQueryBuilder('u').where('(u.imei = :value OR u.imei_number = :value OR u.serial_number = :value)', { value }).getOne();
      const matching = unit && unit.product_id === productId && r.branch_id === unit.branch_id;
      const observation = matching && unit!.status === ProductUnitStatus.IN_STOCK ? StockReconciliationObservation.COUNTED : matching ? StockReconciliationObservation.INELIGIBLE : StockReconciliationObservation.UNEXPECTED;
      const previousObservation = duplicate?.observation ?? null;
      const saved = await manager.save(StockReconciliationUnit, duplicate ? Object.assign(duplicate, {
        observation, scanned_at: new Date(), scanned_by_id: actor.id, product_unit_id: matching ? unit!.id : duplicate.product_unit_id, expected_status: matching ? unit!.status : duplicate.expected_status,
      }) : manager.create(StockReconciliationUnit, {
        reconciliation_product_id: product.id, product_unit_id: matching ? unit!.id : null,
        identifier_type: dto.identifier_type, identifier_value: value, expected_status: matching ? unit!.status : null,
        observation, expected_imei: matching ? unit!.imei : null, expected_imei_number: matching ? unit!.imei_number : null, expected_serial_number: matching ? unit!.serial_number : null, scanned_at: new Date(), scanned_by_id: actor.id,
      }));
      product.count_status = 'COUNTED'; product.counted_quantity = await this.countedIdentifiers(manager, product.id); product.revision += 1; await manager.save(product);
      await this.event(manager, r, actor, 'IDENTIFIER_SCAN', r.status, r.status, { product_id: productId, unit_id: saved.product_unit_id, identifier_type: dto.identifier_type, identifier_value: value, previous_observation: previousObservation, observation });
      await writeAuditEntry(manager, { actor, action: AuditAction.RECONCILIATION_COUNT, entityType: 'StockReconciliationUnit', entityId: saved.id, description: 'Recorded a reconciliation identifier observation.' });
      return this.detail(manager, id, actor);
    });
  }

  async pooledCount(id: string, productId: string, dto: PooledCountStockReconciliationDto, actor: Actor) {
    this.assertRole(actor);
    return this.dataSource.transaction(async (manager) => {
      const r = await this.lockReconciliation(manager, id); this.assertAccess(actor, r); this.assertCounter(actor, r); this.assertEditable(r);
      const product = await this.productRepoFor(manager).findOne({ where: { reconciliation_id: id, product_id: productId } });
      if (!product) throw new NotFoundException('Product is not in this reconciliation.');
      if (product.tracking_method_snapshot !== TrackingMethod.SERIAL_NUMBER) throw new BadRequestException('Pooled quantities are only valid for serial-number products.');
      const identified = await this.countedIdentifiers(manager, product.id);
      if (identified + dto.pooled_counted_quantity > product.expected_quantity) throw new BadRequestException('Identified plus pooled quantity cannot exceed expected stock.');
      const previous = product.pooled_counted_quantity;
      product.pooled_counted_quantity = dto.pooled_counted_quantity; product.count_status = 'COUNTED'; product.revision += 1; await manager.save(product);
      if (r.status === StockReconciliationStatus.DRAFT) { r.status = StockReconciliationStatus.COUNTING; await manager.save(r); }
      await this.event(manager, r, actor, r.status === StockReconciliationStatus.RETURNED ? 'CORRECTION' : 'POOLED_COUNT', r.status, r.status, { product_id: productId, previous_pooled_counted_quantity: previous, pooled_counted_quantity: product.pooled_counted_quantity, revision: product.revision });
      await writeAuditEntry(manager, { actor, action: r.status === StockReconciliationStatus.RETURNED ? AuditAction.RECONCILIATION_CORRECTION : AuditAction.RECONCILIATION_COUNT, entityType: 'StockReconciliationProduct', entityId: product.id, description: 'Saved a pooled serial-number count.', changes: { pooled_counted_quantity: { old: previous, new: product.pooled_counted_quantity } } });
      return this.detail(manager, id, actor);
    });
  }

  async recount(id: string, productId: string, dto: RecountStockReconciliationDto, actor: Actor) {
    this.assertRole(actor);
    return this.dataSource.transaction(async (manager) => {
      const r = await this.lockReconciliation(manager, id); this.assertAccess(actor, r); this.assertCounter(actor, r); this.assertEditable(r);
      const product = await this.productRepoFor(manager).findOne({ where: { reconciliation_id: id, product_id: productId } });
      if (!product) throw new NotFoundException('Product is not in this reconciliation.');
      const stock = await manager.findOne(Stock, { where: { product_id: productId, branch_id: r.branch_id } });
      if (!stock) throw new ConflictException('The stock row no longer exists.');
      const latest = await manager.query<{ seq: string }[]>(`SELECT seq FROM stock_movements WHERE product_id = $1 AND branch_id = $2 ORDER BY seq DESC LIMIT 1`, [productId, r.branch_id]);
      const oldSnapshot = { expected_quantity: product.expected_quantity, expected_movement_seq: product.expected_movement_seq, expected_stock_updated_at: product.expected_stock_updated_at, counted_quantity: product.counted_quantity, pooled_counted_quantity: product.pooled_counted_quantity, revision: product.revision };
      const oldUnits = await this.unitRepoFor(manager).find({ where: { reconciliation_product_id: product.id } });
      const currentUnits = product.tracking_method_snapshot === TrackingMethod.QUANTITY ? [] : await manager.find(ProductUnit, { where: { product_id: productId, branch_id: r.branch_id, status: In(DISPLAY_UNIT_STATUSES) } });
      await manager.remove(oldUnits.filter((unit) => unit.product_unit_id === null));
      for (const old of oldUnits.filter((unit) => unit.product_unit_id !== null)) {
        const current = currentUnits.find((unit) => unit.id === old.product_unit_id);
        old.expected_status = current?.status ?? old.expected_status;
        if (current) {
          old.identifier_value = current.imei; old.expected_imei = current.imei; old.expected_imei_number = current.imei_number; old.expected_serial_number = current.serial_number;
        }
        old.observation = current?.status === ProductUnitStatus.IN_STOCK ? StockReconciliationObservation.MISSING : StockReconciliationObservation.INELIGIBLE;
        old.acknowledged = false; old.acknowledgement_reason = null; old.acknowledged_by_id = null; old.scanned_at = null; old.scanned_by_id = null;
        await manager.save(old);
      }
      for (const unit of currentUnits.filter((unit) => !oldUnits.some((old) => old.product_unit_id === unit.id))) await manager.save(StockReconciliationUnit, manager.create(StockReconciliationUnit, { reconciliation_product_id: product.id, product_unit_id: unit.id, identifier_type: product.tracking_method_snapshot, identifier_value: unit.imei, expected_imei: unit.imei, expected_imei_number: unit.imei_number, expected_serial_number: unit.serial_number, expected_status: unit.status, observation: unit.status === ProductUnitStatus.IN_STOCK ? StockReconciliationObservation.MISSING : StockReconciliationObservation.INELIGIBLE }));
      product.expected_quantity = stock.quantity; product.expected_movement_seq = latest[0]?.seq ?? null; product.expected_stock_updated_at = stock.updated_at; product.counted_quantity = 0; product.pooled_counted_quantity = 0; product.count_status = 'PENDING'; product.stock_changed = false; product.revision += 1; product.review_note = dto.note?.trim() || product.review_note; await manager.save(product);
      await this.event(manager, r, actor, 'RECOUNT', r.status, r.status, { product_id: productId, previous_snapshot: oldSnapshot, previous_units: oldUnits, new_expected_quantity: product.expected_quantity, new_expected_movement_seq: product.expected_movement_seq, new_revision: product.revision });
      await writeAuditEntry(manager, { actor, action: AuditAction.RECONCILIATION_RECOUNT, entityType: 'StockReconciliationProduct', entityId: product.id, description: 'Refreshed the stock snapshot and started a recount.', changes: { expected_quantity: { old: oldSnapshot.expected_quantity, new: product.expected_quantity }, revision: { old: oldSnapshot.revision, new: product.revision } } });
      return this.detail(manager, id, actor);
    });
  }

  async submit(id: string, actor: Actor) {
    return this.transition(id, actor, [StockReconciliationStatus.DRAFT, StockReconciliationStatus.COUNTING, StockReconciliationStatus.RETURNED], StockReconciliationStatus.SUBMITTED, AuditAction.RECONCILIATION_SUBMIT, async (manager, r) => {
      const products = await this.productRepoFor(manager).find({ where: { reconciliation_id: id } });
      if (products.some((p) => p.count_status !== 'COUNTED')) throw new BadRequestException('Count every product before submitting.');
      const unresolved = await this.unitRepoFor(manager).createQueryBuilder('u').innerJoin('u.reconciliation_product', 'p').where('p.reconciliation_id = :id', { id }).andWhere('u.observation IN (:...observations)', { observations: [StockReconciliationObservation.MISSING, StockReconciliationObservation.UNEXPECTED] }).andWhere('u.acknowledged = false').getCount();
      if (unresolved) throw new BadRequestException('Review every missing or unexpected identifier before submitting.');
      r.submitted_by_id = actor.id; r.submitted_at = new Date();
    });
  }

  async review(id: string, dto: ReviewStockReconciliationDto, actor: Actor) {
    return this.transition(id, actor, [StockReconciliationStatus.SUBMITTED, StockReconciliationStatus.UNDER_REVIEW], StockReconciliationStatus.UNDER_REVIEW, AuditAction.RECONCILIATION_REVIEW, async (_manager, r) => { r.reviewed_by_id = actor.id; r.review_note = dto.note?.trim() || r.review_note; });
  }

  async returnForCorrection(id: string, dto: ReviewStockReconciliationDto, actor: Actor) {
    return this.transition(id, actor, [StockReconciliationStatus.UNDER_REVIEW], StockReconciliationStatus.RETURNED, AuditAction.RECONCILIATION_RETURN, async (_manager, r) => { r.reviewed_by_id = actor.id; r.review_note = dto.note?.trim() || null; });
  }

  async reject(id: string, dto: ReconciliationReasonDto, actor: Actor) {
    return this.transition(id, actor, [StockReconciliationStatus.UNDER_REVIEW], StockReconciliationStatus.REJECTED, AuditAction.RECONCILIATION_REJECT, async (_manager, r) => { r.reviewed_by_id = actor.id; r.rejection_reason = dto.reason.trim(); });
  }

  async cancel(id: string, dto: ReconciliationReasonDto, actor: Actor) {
    return this.transition(id, actor, [StockReconciliationStatus.DRAFT, StockReconciliationStatus.COUNTING, StockReconciliationStatus.RETURNED, StockReconciliationStatus.SUBMITTED, StockReconciliationStatus.UNDER_REVIEW], StockReconciliationStatus.CANCELLED, AuditAction.RECONCILIATION_CANCEL, async (_manager, r) => { r.cancellation_reason = dto.reason.trim(); });
  }

  async acknowledge(id: string, unitId: string, dto: AcknowledgeDiscrepancyDto, actor: Actor) {
    this.assertRole(actor);
    return this.dataSource.transaction(async (manager) => {
      const r = await this.lockReconciliation(manager, id); this.assertAccess(actor, r); if (r.status !== StockReconciliationStatus.UNDER_REVIEW) throw new ConflictException('Discrepancies can only be acknowledged during review.');
      if (r.counter_id === actor.id) throw new ForbiddenException('The counter cannot acknowledge their own discrepancies.');
      const unit = await manager.findOne(StockReconciliationUnit, { where: { id: unitId }, relations: ['reconciliation_product'] });
      if (!unit || unit.reconciliation_product?.reconciliation_id !== id) throw new NotFoundException('Discrepancy not found.');
      if (![StockReconciliationObservation.MISSING, StockReconciliationObservation.UNEXPECTED].includes(unit.observation)) throw new BadRequestException('Only missing or unexpected identifiers can be acknowledged.');
      unit.acknowledged = true; unit.acknowledgement_reason = dto.reason.trim(); unit.acknowledged_by_id = actor.id; await manager.save(unit);
      const siblingUnits = await manager.find(StockReconciliationUnit, { where: { reconciliation_product_id: unit.reconciliation_product_id } });
      const product = await manager.findOne(StockReconciliationProduct, { where: { id: unit.reconciliation_product_id } });
      if (product && siblingUnits.every((item) => item.observation !== StockReconciliationObservation.MISSING || item.acknowledged) && siblingUnits.filter((item) => item.observation === StockReconciliationObservation.COUNTED).length + siblingUnits.filter((item) => item.observation === StockReconciliationObservation.MISSING && item.acknowledged).length > 0) {
        product.count_status = 'COUNTED'; product.counted_quantity = siblingUnits.filter((item) => item.observation === StockReconciliationObservation.COUNTED).length; await manager.save(product);
      }
      await this.event(manager, r, actor, 'ACKNOWLEDGE_DISCREPANCY', r.status, r.status, { unit_id: unitId, reason: dto.reason.trim() });
      await writeAuditEntry(manager, { actor, action: AuditAction.RECONCILIATION_ACKNOWLEDGE, entityType: 'StockReconciliationUnit', entityId: unitId, description: 'Acknowledged an identifier discrepancy.' });
      return this.detail(manager, id, actor);
    });
  }

  async approve(id: string, actor: Actor) {
    this.assertRole(actor);
    try {
      return await this.dataSource.transaction(async (manager) => {
      const r = await this.lockReconciliation(manager, id); this.assertAccess(actor, r);
      if (r.status === StockReconciliationStatus.APPLIED) return this.detail(manager, id, actor);
      if (r.status !== StockReconciliationStatus.UNDER_REVIEW) throw new ConflictException('Only reconciliations under review can be approved.');
      if (r.counter_id === actor.id) throw new ForbiddenException({ message: 'The counter cannot approve their own reconciliation.', code: 'RECONCILIATION_SELF_APPROVAL' });
      const products = await this.productRepoFor(manager).find({ where: { reconciliation_id: id } });
      const units = await this.unitRepoFor(manager).createQueryBuilder('u').innerJoin('u.reconciliation_product', 'p').where('p.reconciliation_id = :id', { id }).getMany();
      const unresolved = units.filter((u) => [StockReconciliationObservation.MISSING, StockReconciliationObservation.UNEXPECTED].includes(u.observation) && !u.acknowledged);
      if (unresolved.length) throw new ConflictException({ message: 'All identifier discrepancies must be acknowledged.', code: 'RECONCILIATION_DISCREPANCIES_UNREVIEWED', unit_ids: unresolved.map((u) => u.id) });
      const targets = products.map((p) => ({ productId: p.product_id, branchId: r.branch_id }));
      await lockInventoryRows(manager, { stock: targets, unitIds: units.flatMap((u) => u.product_unit_id ? [u.product_unit_id] : []) });
      const stockRows = await manager.find(Stock, { where: targets.map((t) => ({ product_id: t.productId, branch_id: t.branchId })) });
      const conflicts: unknown[] = [];
      for (const p of products) {
        const stock = stockRows.find((s) => s.product_id === p.product_id);
        if (!stock) continue;
        const latest = await manager.query<{ seq: string }[]>(`SELECT seq FROM stock_movements WHERE product_id = $1 AND branch_id = $2 ORDER BY seq DESC LIMIT 1`, [p.product_id, r.branch_id]);
        const stockTimestampChanged = p.expected_stock_updated_at && stock.updated_at.getTime() !== new Date(p.expected_stock_updated_at).getTime();
        const movementChanged = p.expected_movement_seq === null ? latest.length > 0 : latest[0]?.seq !== p.expected_movement_seq;
        const expectedUnits = units.filter((u) => u.reconciliation_product_id === p.id && u.product_unit_id !== null);
        const currentUnits = p.tracking_method_snapshot === TrackingMethod.QUANTITY ? [] : await manager.find(ProductUnit, { where: { product_id: p.product_id, branch_id: r.branch_id, status: In(DISPLAY_UNIT_STATUSES) } });
        const unitChanged = expectedUnits.some((snapshot) => {
          const current = currentUnits.find((unit) => unit.id === snapshot.product_unit_id);
          return !current || current.status !== snapshot.expected_status || current.imei !== snapshot.expected_imei || current.imei_number !== snapshot.expected_imei_number || current.serial_number !== snapshot.expected_serial_number || current.product_id !== p.product_id || current.branch_id !== r.branch_id;
        }) || currentUnits.some((current) => !expectedUnits.some((snapshot) => snapshot.product_unit_id === current.id));
        const currentProduct = await manager.findOne(Product, { where: { id: p.product_id } });
        const trackingChanged = currentProduct?.tracking_method !== p.tracking_method_snapshot;
        if (stock.quantity !== p.expected_quantity || stockTimestampChanged || movementChanged || unitChanged || trackingChanged || stock.manage_stock !== p.manage_stock_snapshot) {
          conflicts.push({ product_id: p.product_id, expected_quantity: p.expected_quantity, current_quantity: stock.quantity, unit_changed: unitChanged, tracking_changed: trackingChanged });
        }
      }
      if (conflicts.length) throw new ConflictException({ message: 'Stock changed after the snapshot. Recount the affected products.', code: 'RECONCILIATION_STOCK_CHANGED', products: conflicts });
      for (const p of products) {
        const stock = stockRows.find((s) => s.product_id === p.product_id)!;
        const totalCounted = p.tracking_method_snapshot === TrackingMethod.SERIAL_NUMBER ? p.counted_quantity + p.pooled_counted_quantity : p.counted_quantity;
        const delta = totalCounted - stock.quantity;
        if (!delta) continue;
        await manager.update(Stock, stock.id, { quantity: stock.quantity + delta });
        await insertStockMovement(manager, { productId: p.product_id, branchId: r.branch_id, quantityDelta: delta, quantityBefore: stock.quantity, stockManaged: stock.manage_stock, movement: { type: delta > 0 ? StockMovementType.ADJUSTMENT_IN : StockMovementType.ADJUSTMENT_OUT, referenceType: StockMovementReferenceType.STOCK_RECONCILIATION, referenceId: r.id, createdById: actor.id, reasonCode: 'COUNT_CORRECTION', note: p.review_note || 'Stock reconciliation adjustment.' } });
      }
      r.status = StockReconciliationStatus.APPLIED; r.approved_by_id = actor.id; r.approved_at = new Date(); r.applied_at = new Date(); await manager.save(r);
      await this.event(manager, r, actor, 'APPROVE_APPLY', StockReconciliationStatus.UNDER_REVIEW, r.status, { product_count: products.length });
      await writeAuditEntry(manager, { actor, action: AuditAction.RECONCILIATION_APPLY, entityType: 'StockReconciliation', entityId: id, description: 'Approved and applied stock reconciliation.' });
      return this.detail(manager, id, actor);
      });
    } catch (error) {
      const response = error instanceof ConflictException ? error.getResponse() : null;
      if (response && typeof response === 'object' && 'code' in response && response.code === 'RECONCILIATION_STOCK_CHANGED' && 'products' in response && Array.isArray(response.products)) {
        await this.dataSource.transaction(async (manager) => {
          for (const product of response.products as Array<{ product_id: string }>) {
            await manager.update(StockReconciliationProduct, { reconciliation_id: id, product_id: product.product_id }, { stock_changed: true });
          }
        });
      }
      throw error;
    }
  }

  private async transition(id: string, actor: Actor, allowed: StockReconciliationStatus[], next: StockReconciliationStatus, action: AuditAction, mutate: (manager: EntityManager, r: StockReconciliation) => Promise<void>) {
    this.assertRole(actor);
    return this.dataSource.transaction(async (manager) => {
      const r = await this.lockReconciliation(manager, id); this.assertAccess(actor, r);
      if (r.status === StockReconciliationStatus.REJECTED || r.status === StockReconciliationStatus.CANCELLED || r.status === StockReconciliationStatus.APPLIED) throw new ConflictException('This reconciliation is terminal and read-only.');
      if (!allowed.includes(r.status)) throw new ConflictException(`Cannot transition from ${r.status} to ${next}.`);
      if (next === StockReconciliationStatus.SUBMITTED && r.counter_id !== actor.id) throw new ForbiddenException('Only the counter can submit the reconciliation.');
      await mutate(manager, r); const previous = r.status; r.status = next; await manager.save(r);
      await this.event(manager, r, actor, next, previous, next, {});
      await writeAuditEntry(manager, { actor, action, entityType: 'StockReconciliation', entityId: id, description: `Reconciliation changed from ${previous} to ${next}.`, changes: { status: { old: previous, new: next } } });
      return this.detail(manager, id, actor);
    });
  }

  private async detail(manager: EntityManager, id: string, actor: Actor) {
    const r = await manager.findOne(StockReconciliation, { where: { id }, relations: ['branch', 'counter', 'created_by'] });
    if (!r) throw new NotFoundException('Reconciliation not found.'); this.assertAccess(actor, r);
    const products = await this.productRepoFor(manager).find({ where: { reconciliation_id: id }, relations: ['product'] });
    const productIds = products.map((p) => p.id);
    const units = productIds.length ? await manager.getRepository(StockReconciliationUnit).createQueryBuilder('u').where('u.reconciliation_product_id IN (:...ids)', { ids: productIds }).getMany() : [];
    const events = await manager.find(StockReconciliationEvent, { where: { reconciliation_id: id }, order: { created_at: 'ASC' } });
    return { ...r, products: products.map((p) => ({ ...p, difference: (p.tracking_method_snapshot === TrackingMethod.SERIAL_NUMBER ? p.counted_quantity + p.pooled_counted_quantity : p.counted_quantity) - p.expected_quantity, units: units.filter((u) => u.reconciliation_product_id === p.id) })), events };
  }

  private async lockReconciliation(manager: EntityManager, id: string) { const r = await manager.getRepository(StockReconciliation).createQueryBuilder('r').setLock('pessimistic_write').where('r.id = :id', { id }).getOne(); if (!r) throw new NotFoundException('Reconciliation not found.'); return r; }
  private productRepoFor(manager: EntityManager) { return manager.getRepository(StockReconciliationProduct); }
  private unitRepoFor(manager: EntityManager) { return manager.getRepository(StockReconciliationUnit); }
  private async countedIdentifiers(manager: EntityManager, productId: string) { return manager.getRepository(StockReconciliationUnit).count({ where: { reconciliation_product_id: productId, observation: StockReconciliationObservation.COUNTED } }); }
  private async event(manager: EntityManager, r: StockReconciliation, actor: Actor, type: string, from: string | null, to: string | null, details: Record<string, unknown>) { await manager.save(StockReconciliationEvent, manager.create(StockReconciliationEvent, { reconciliation_id: r.id, actor_id: actor.id, event_type: type, from_status: from, to_status: to, details })); }
  private assertRole(actor: Actor) { if (actor.role !== UserRole.ADMIN && actor.role !== UserRole.MANAGER) throw new ForbiddenException('Only admins and managers can use stock reconciliation.'); }
  private assertBranch(actor: Actor, branchId?: string) { if (actor.role !== UserRole.ADMIN && actor.branch_id !== branchId) throw new ForbiddenException({ message: 'You can only access your own branch.', code: 'WRONG_BRANCH' }); }
  private assertAccess(actor: Actor, r: StockReconciliation) { this.assertBranch(actor, r.branch_id); }
  private assertCounter(actor: Actor, r: StockReconciliation) { if (r.counter_id !== actor.id) throw new ForbiddenException('Only the original counter can edit this reconciliation.'); }
  private assertEditable(r: StockReconciliation) { if (![StockReconciliationStatus.DRAFT, StockReconciliationStatus.COUNTING, StockReconciliationStatus.RETURNED].includes(r.status)) throw new ConflictException('The reconciliation is not editable.'); }
}
