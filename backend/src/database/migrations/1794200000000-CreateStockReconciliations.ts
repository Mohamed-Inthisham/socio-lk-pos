import { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateStockReconciliations1794200000000 implements MigrationInterface {
  name = 'CreateStockReconciliations1794200000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX "uq_stock_movements_event_quantity"`);
    await queryRunner.query(`CREATE UNIQUE INDEX "uq_stock_movements_event_quantity" ON "stock_movements" ("movement_type", "reference_type", "reference_id", "product_id") WHERE "product_unit_id" IS NULL`);
    await queryRunner.query(`
      CREATE TABLE "stock_reconciliations" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "branch_id" uuid NOT NULL,
        "scope_type" varchar(20) NOT NULL,
        "status" varchar(20) NOT NULL,
        "counter_id" uuid NOT NULL,
        "created_by_id" uuid NOT NULL,
        "submitted_by_id" uuid,
        "reviewed_by_id" uuid,
        "approved_by_id" uuid,
        "client_request_id" varchar(100),
        "notes" text,
        "review_note" text,
        "rejection_reason" text,
        "cancellation_reason" text,
        "submitted_at" timestamptz,
        "approved_at" timestamptz,
        "applied_at" timestamptz,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "PK_stock_reconciliations_id" PRIMARY KEY ("id"),
        CONSTRAINT "UQ_stock_reconciliations_request" UNIQUE ("client_request_id"),
        CONSTRAINT "CHK_stock_reconciliations_scope" CHECK ("scope_type" IN ('FULL', 'SELECTED')),
        CONSTRAINT "CHK_stock_reconciliations_status" CHECK ("status" IN ('DRAFT', 'COUNTING', 'SUBMITTED', 'UNDER_REVIEW', 'RETURNED', 'APPROVED', 'APPLIED', 'REJECTED', 'CANCELLED')),
        CONSTRAINT "FK_stock_reconciliations_branch" FOREIGN KEY ("branch_id") REFERENCES "branches"("id") ON DELETE RESTRICT,
        CONSTRAINT "FK_stock_reconciliations_counter" FOREIGN KEY ("counter_id") REFERENCES "users"("id") ON DELETE RESTRICT,
        CONSTRAINT "FK_stock_reconciliations_creator" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT,
        CONSTRAINT "FK_stock_reconciliations_submitter" FOREIGN KEY ("submitted_by_id") REFERENCES "users"("id") ON DELETE RESTRICT,
        CONSTRAINT "FK_stock_reconciliations_reviewer" FOREIGN KEY ("reviewed_by_id") REFERENCES "users"("id") ON DELETE RESTRICT,
        CONSTRAINT "FK_stock_reconciliations_approver" FOREIGN KEY ("approved_by_id") REFERENCES "users"("id") ON DELETE RESTRICT
      )`);
    await queryRunner.query(`CREATE INDEX "idx_stock_reconciliations_branch_created" ON "stock_reconciliations" ("branch_id", "created_at" DESC)`);
    await queryRunner.query(`CREATE UNIQUE INDEX "uq_stock_reconciliations_active_branch" ON "stock_reconciliations" ("branch_id") WHERE "status" IN ('DRAFT', 'COUNTING', 'SUBMITTED', 'UNDER_REVIEW', 'RETURNED', 'APPROVED')`);

    await queryRunner.query(`
      CREATE TABLE "stock_reconciliation_products" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "reconciliation_id" uuid NOT NULL,
        "product_id" uuid NOT NULL,
        "tracking_method_snapshot" varchar(20) NOT NULL,
        "manage_stock_snapshot" boolean NOT NULL,
        "expected_quantity" integer NOT NULL,
        "expected_movement_seq" bigint,
        "expected_stock_updated_at" timestamptz,
        "counted_quantity" integer NOT NULL DEFAULT 0,
        "pooled_counted_quantity" integer NOT NULL DEFAULT 0,
        "count_status" varchar(20) NOT NULL DEFAULT 'PENDING',
        "stock_changed" boolean NOT NULL DEFAULT false,
        "review_note" text,
        "revision" integer NOT NULL DEFAULT 0,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "PK_stock_reconciliation_products_id" PRIMARY KEY ("id"),
        CONSTRAINT "UQ_stock_reconciliation_products_product" UNIQUE ("reconciliation_id", "product_id"),
        CONSTRAINT "CHK_stock_reconciliation_products_counts" CHECK ("expected_quantity" >= 0 AND "counted_quantity" >= 0 AND "pooled_counted_quantity" >= 0),
        CONSTRAINT "CHK_stock_reconciliation_products_tracking" CHECK ("tracking_method_snapshot" IN ('QUANTITY', 'IMEI', 'SERIAL_NUMBER')),
        CONSTRAINT "CHK_stock_reconciliation_products_count_status" CHECK ("count_status" IN ('PENDING', 'COUNTED', 'REVIEWED')),
        CONSTRAINT "FK_stock_reconciliation_products_reconciliation" FOREIGN KEY ("reconciliation_id") REFERENCES "stock_reconciliations"("id") ON DELETE RESTRICT,
        CONSTRAINT "FK_stock_reconciliation_products_product" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE RESTRICT
      )`);
    await queryRunner.query(`CREATE INDEX "idx_stock_reconciliation_products_reconciliation" ON "stock_reconciliation_products" ("reconciliation_id")`);

    await queryRunner.query(`
      CREATE TABLE "stock_reconciliation_units" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "reconciliation_product_id" uuid NOT NULL,
        "product_unit_id" uuid,
        "identifier_type" varchar(20) NOT NULL,
        "identifier_value" varchar(100) NOT NULL,
        "expected_imei" varchar(100),
        "expected_imei_number" varchar(100),
        "expected_serial_number" varchar(100),
        "expected_status" varchar(20),
        "observation" varchar(20) NOT NULL,
        "acknowledged" boolean NOT NULL DEFAULT false,
        "acknowledgement_reason" text,
        "acknowledged_by_id" uuid,
        "scanned_at" timestamptz,
        "scanned_by_id" uuid,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "PK_stock_reconciliation_units_id" PRIMARY KEY ("id"),
        CONSTRAINT "UQ_stock_reconciliation_units_unit" UNIQUE ("reconciliation_product_id", "product_unit_id"),
        CONSTRAINT "FK_stock_reconciliation_units_product" FOREIGN KEY ("reconciliation_product_id") REFERENCES "stock_reconciliation_products"("id") ON DELETE RESTRICT,
        CONSTRAINT "FK_stock_reconciliation_units_unit" FOREIGN KEY ("product_unit_id") REFERENCES "product_units"("id") ON DELETE RESTRICT,
        CONSTRAINT "FK_stock_reconciliation_units_acknowledger" FOREIGN KEY ("acknowledged_by_id") REFERENCES "users"("id") ON DELETE RESTRICT,
        CONSTRAINT "FK_stock_reconciliation_units_scanner" FOREIGN KEY ("scanned_by_id") REFERENCES "users"("id") ON DELETE RESTRICT,
        CONSTRAINT "CHK_stock_reconciliation_units_type" CHECK ("identifier_type" IN ('IMEI', 'SERIAL_NUMBER')),
        CONSTRAINT "CHK_stock_reconciliation_units_observation" CHECK ("observation" IN ('EXPECTED', 'COUNTED', 'MISSING', 'UNEXPECTED', 'DUPLICATE', 'INVALID', 'INELIGIBLE')),
        CONSTRAINT "CHK_stock_reconciliation_units_ack" CHECK (NOT "acknowledged" OR ("observation" IN ('MISSING', 'UNEXPECTED') AND length(trim(coalesce("acknowledgement_reason", ''))) >= 3))
      )`);
    await queryRunner.query(`CREATE INDEX "idx_stock_reconciliation_units_identifier" ON "stock_reconciliation_units" ("reconciliation_product_id", "identifier_value")`);

    await queryRunner.query(`
      CREATE TABLE "stock_reconciliation_events" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "reconciliation_id" uuid NOT NULL,
        "event_type" varchar(40) NOT NULL,
        "actor_id" uuid NOT NULL,
        "from_status" varchar(20),
        "to_status" varchar(20),
        "details" jsonb,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "PK_stock_reconciliation_events_id" PRIMARY KEY ("id"),
        CONSTRAINT "FK_stock_reconciliation_events_reconciliation" FOREIGN KEY ("reconciliation_id") REFERENCES "stock_reconciliations"("id") ON DELETE RESTRICT,
        CONSTRAINT "FK_stock_reconciliation_events_actor" FOREIGN KEY ("actor_id") REFERENCES "users"("id") ON DELETE RESTRICT
      )`);
    await queryRunner.query(`CREATE INDEX "idx_stock_reconciliation_events_reconciliation" ON "stock_reconciliation_events" ("reconciliation_id", "created_at")`);

    await queryRunner.query(`ALTER TABLE "stock_movements" DROP CONSTRAINT "CHK_stock_movements_reference_type"`);
    await queryRunner.query(`ALTER TABLE "stock_movements" ADD CONSTRAINT "CHK_stock_movements_reference_type" CHECK ("reference_type" IN ('STOCK', 'STOCK_ADJUSTMENT', 'STOCK_PURCHASE_ITEM', 'PHONE_PURCHASE', 'PAYMENT', 'SALE_LINE', 'SALE_RETURN_LINE', 'SUPPLIER_RETURN', 'STOCK_RECONCILIATION'))`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    const reconciliationRows: { count: string }[] = await queryRunner.query(`SELECT count(*)::text AS count FROM "stock_reconciliations"`);
    const movementRows: { count: string }[] = await queryRunner.query(`SELECT count(*)::text AS count FROM "stock_movements" WHERE "reference_type" = 'STOCK_RECONCILIATION'`);
    if (Number(reconciliationRows[0]?.count ?? 0) > 0 || Number(movementRows[0]?.count ?? 0) > 0) {
      throw new Error('Cannot revert Stock Reconciliation migration after reconciliation history or ledger movements exist.');
    }
    await queryRunner.query(`DROP INDEX "uq_stock_movements_event_quantity"`);
    await queryRunner.query(`CREATE UNIQUE INDEX "uq_stock_movements_event_quantity" ON "stock_movements" ("movement_type", "reference_type", "reference_id") WHERE "product_unit_id" IS NULL`);
    await queryRunner.query(`ALTER TABLE "stock_movements" DROP CONSTRAINT "CHK_stock_movements_reference_type"`);
    await queryRunner.query(`ALTER TABLE "stock_movements" ADD CONSTRAINT "CHK_stock_movements_reference_type" CHECK ("reference_type" IN ('STOCK', 'STOCK_ADJUSTMENT', 'STOCK_PURCHASE_ITEM', 'PHONE_PURCHASE', 'PAYMENT', 'SALE_LINE', 'SALE_RETURN_LINE', 'SUPPLIER_RETURN'))`);
    await queryRunner.query(`DROP INDEX "idx_stock_reconciliation_events_reconciliation"`);
    await queryRunner.query(`DROP TABLE "stock_reconciliation_events"`);
    await queryRunner.query(`DROP INDEX "idx_stock_reconciliation_units_identifier"`);
    await queryRunner.query(`DROP TABLE "stock_reconciliation_units"`);
    await queryRunner.query(`DROP INDEX "idx_stock_reconciliation_products_reconciliation"`);
    await queryRunner.query(`DROP TABLE "stock_reconciliation_products"`);
    await queryRunner.query(`DROP INDEX "uq_stock_reconciliations_active_branch"`);
    await queryRunner.query(`DROP INDEX "idx_stock_reconciliations_branch_created"`);
    await queryRunner.query(`DROP TABLE "stock_reconciliations"`);
  }
}
