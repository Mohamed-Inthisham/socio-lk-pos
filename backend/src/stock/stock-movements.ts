import { EntityManager } from 'typeorm';
import { ProductUnitStatus } from '../product-units/enums/product-unit-status.enum';
import {
  StockMovementReferenceType,
  StockMovementType,
} from './enums/stock-movement-type.enum';

/**
 * What a stock change tells the ledger about itself (Phase 1 T1): the
 * business event, who did it and, for a unit, its status change. The
 * quantities come from the stock row, which StockService reads under its
 * lock; callers never pass them.
 */
export interface StockMovementInput {
  type: StockMovementType;
  referenceType: StockMovementReferenceType;
  referenceId: string;
  /** Who did it; the requester when someone else approved it. */
  createdById: string | null;
  /** The approver, for REVERSAL and CUSTOMER_RETURN only. */
  approvedById?: string | null;
  /** The unit and its status change; from is null when it is created. */
  unit?: {
    id: string;
    from: ProductUnitStatus | null;
    to: ProductUnitStatus;
  };
  reversesMovementId?: string | null;
  /**
   * For a REVERSAL: the event it undoes, by the unique key. The writer
   * looks the movement up (findStockMovementId) and stores its id, or
   * null when there is none (a sale completed before the ledger).
   */
  reverses?: StockMovementKey;
  reasonCode?: string | null;
  note?: string | null;
}

/** A business event's movement, by the unique indexes' key. */
export interface StockMovementKey {
  type: StockMovementType;
  referenceType: StockMovementReferenceType;
  referenceId: string;
  unitId?: string | null;
  productId?: string;
}

/** One ledger row, as StockService has worked it out. */
export interface StockMovementRow {
  productId: string;
  branchId: string;
  quantityDelta: number;
  quantityBefore: number;
  stockManaged: boolean;
  movement: StockMovementInput;
}

/**
 * Insert one row into stock_movements inside the caller's transaction and
 * return its id. Only StockService calls this, right after the change it
 * records and under the stock row's lock, so quantity_before is the
 * row's quantity at that moment and rows for one stock row are in seq
 * order. The table's CHECKs, foreign keys and unique indexes refuse a
 * malformed or repeated row; that error propagates and rolls back the
 * whole transaction, change included.
 *
 * Invariant: the transaction has already locked (FOR UPDATE) or written
 * the stock row this movement belongs to. The opening-balance backfill
 * relies on it: it takes EXCLUSIVE on stock before SHARE ROW EXCLUSIVE on
 * stock_movements, which can only wait on a ledger writer, never
 * deadlock with one, while every writer holds stock first.
 */
export async function insertStockMovement(
  manager: EntityManager,
  row: StockMovementRow,
): Promise<string> {
  const { movement } = row;
  const reversesMovementId =
    movement.reversesMovementId ??
    (movement.reverses
      ? await findStockMovementId(manager, {
          ...movement.reverses,
          productId: row.productId,
        })
      : null);
  const rows: { id: string }[] = await manager.query(
    `INSERT INTO "stock_movements" (
       "product_id", "branch_id", "product_unit_id", "movement_type",
       "quantity_delta", "quantity_before", "quantity_after", "stock_managed",
       "unit_status_from", "unit_status_to", "reason_code", "note",
       "reference_type", "reference_id", "reverses_movement_id",
       "created_by_id", "approved_by_id"
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)
     RETURNING "id"`,
    [
      row.productId,
      row.branchId,
      movement.unit?.id ?? null,
      movement.type,
      row.quantityDelta,
      row.quantityBefore,
      row.quantityBefore + row.quantityDelta,
      row.stockManaged,
      movement.unit?.from ?? null,
      movement.unit?.to ?? null,
      movement.reasonCode ?? null,
      movement.note ?? null,
      movement.referenceType,
      movement.referenceId,
      reversesMovementId,
      movement.createdById,
      movement.approvedById ?? null,
    ],
  );
  return rows[0].id;
}

/**
 * The movement a business event recorded, found by the same key as the
 * unique indexes (uq_stock_movements_event_quantity / _unit): type,
 * reference and, for a unit movement, the unit. A REVERSAL uses it to
 * point at the SALE or TRADE_IN it undoes. null when there is none, as
 * for a sale completed before the ledger existed.
 */
export async function findStockMovementId(
  manager: EntityManager,
  key: StockMovementKey,
): Promise<string | null> {
  const unitId = key.unitId ?? null;
  const rows: { id: string }[] = await manager.query(
    `SELECT "id" FROM "stock_movements"
      WHERE "movement_type" = $1
        AND "reference_type" = $2
        AND "reference_id" = $3
        AND ${unitId === null ? '"product_unit_id" IS NULL' : '"product_unit_id" = $4'}
        ${key.productId ? `AND "product_id" = $${unitId === null ? 4 : 5}` : ''}`,
    unitId === null
      ? [key.type, key.referenceType, key.referenceId, ...(key.productId ? [key.productId] : [])]
      : [key.type, key.referenceType, key.referenceId, unitId, ...(key.productId ? [key.productId] : [])],
  );
  return rows[0]?.id ?? null;
}
