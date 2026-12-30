import { AlignStockReconciliationSchema1794300000000 } from './1794300000000-AlignStockReconciliationSchema';

describe('AlignStockReconciliationSchema check comparison', () => {
  const migration = new AlignStockReconciliationSchema1794300000000();
  const normalize = (expression: string): string =>
    (migration as any).normalizeExpression(expression);

  it('accepts PostgreSQL ANY output without changing literal case', () => {
    const expected = `"tracking_method_snapshot" IN ('QUANTITY', 'IMEI', 'SERIAL_NUMBER')`;
    const postgres = `CHECK (((tracking_method_snapshot)::text = ANY ((ARRAY['QUANTITY'::character varying, 'IMEI'::character varying, 'SERIAL_NUMBER'::character varying])::text[])))`;

    expect(normalize(postgres)).toBe(normalize(expected));
  });

  it('rejects a different case-sensitive string literal', () => {
    const expected = `"tracking_method_snapshot" IN ('QUANTITY', 'IMEI', 'SERIAL_NUMBER')`;
    const different = `"tracking_method_snapshot" IN ('quantity', 'IMEI', 'SERIAL_NUMBER')`;

    expect(normalize(different)).not.toBe(normalize(expected));
  });

  it('preserves literal whitespace and cast-like text while normalizing SQL whitespace', () => {
    const compact = `"tracking_method_snapshot" IN ('A  B::text', $tag$C   D::uuid$tag$)`;
    const spaced = `  "tracking_method_snapshot"   IN ( 'A  B::text' , $tag$C   D::uuid$tag$ )  `;

    expect(normalize(spaced)).toBe(normalize(compact));
  });

  it('rejects changed whitespace inside a quoted literal', () => {
    const expected = `"tracking_method_snapshot" IN ('A  B::text')`;
    const different = `"tracking_method_snapshot" IN ('A B::text')`;

    expect(normalize(different)).not.toBe(normalize(expected));
  });

  it('does not interpret cast-like text inside literals or quoted identifiers', () => {
    const literal = `"tracking_method_snapshot" IN ('::text', '::uuid')`;
    const quotedIdentifier = `"tracking::uuid" IN ('VALUE')`;

    expect(() => normalize(literal)).not.toThrow();
    expect(() => normalize(quotedIdentifier)).not.toThrow();
  });

  it('rejects an unsupported cast outside quoted syntax', () => {
    expect(() =>
      normalize(`"tracking_method_snapshot"::uuid IN ('IMEI')`),
    ).toThrow(/Unsupported PostgreSQL cast/);
  });

  it('preserves comments, trim-like text, and whitespace inside quoted syntax', () => {
    const compact = `"tracking--method" IN ('trim(  keep  )', $tag$btrim(  keep  )$tag$)`;
    const commented = `"tracking--method" /* outside */ IN ('trim(  keep  )', $tag$btrim(  keep  )$tag$) -- trailing`;

    expect(normalize(commented)).toBe(normalize(compact));
  });
});

type FakeTable = {
  columns: any[];
  checks: any[];
  foreignKeys: any[];
};

const fakeTables = (overrides: Partial<Record<string, FakeTable>> = {}) => ({
  stock_reconciliation_products: {
    columns: [
      {
        name: 'expected_stock_updated_at',
        type: 'timestamptz',
        isNullable: true,
      },
    ],
    checks: [
      {
        name: 'CHK_stock_reconciliation_products_tracking',
        expression: `"tracking_method_snapshot" IN ('QUANTITY', 'IMEI', 'SERIAL_NUMBER')`,
      },
      {
        name: 'CHK_stock_reconciliation_products_count_status',
        expression: `"count_status" IN ('PENDING', 'COUNTED', 'REVIEWED')`,
      },
    ],
    foreignKeys: [
      {
        name: 'FK_stock_reconciliation_products_reconciliation',
        columnNames: ['reconciliation_id'],
        referencedTableName: 'stock_reconciliations',
        referencedColumnNames: ['id'],
        onDelete: 'RESTRICT',
      },
    ],
  },
  stock_reconciliation_units: {
    columns: [
      {
        name: 'expected_imei',
        type: 'varchar',
        length: '100',
        isNullable: true,
      },
      {
        name: 'expected_imei_number',
        type: 'varchar',
        length: '100',
        isNullable: true,
      },
      {
        name: 'expected_serial_number',
        type: 'varchar',
        length: '100',
        isNullable: true,
      },
    ],
    checks: [
      {
        name: 'CHK_stock_reconciliation_units_type',
        expression: `"identifier_type" IN ('IMEI', 'SERIAL_NUMBER')`,
      },
      {
        name: 'CHK_stock_reconciliation_units_observation',
        expression: `"observation" IN ('EXPECTED', 'COUNTED', 'MISSING', 'UNEXPECTED', 'DUPLICATE', 'INVALID', 'INELIGIBLE')`,
      },
      {
        name: 'CHK_stock_reconciliation_units_ack',
        expression: `NOT "acknowledged" OR ("observation" IN ('MISSING', 'UNEXPECTED') AND length(trim(coalesce("acknowledgement_reason", ''))) >= 3)`,
      },
    ],
    foreignKeys: [
      {
        name: 'FK_stock_reconciliation_units_product',
        columnNames: ['reconciliation_product_id'],
        referencedTableName: 'stock_reconciliation_products',
        referencedColumnNames: ['id'],
        onDelete: 'RESTRICT',
      },
    ],
  },
  stock_reconciliation_events: {
    columns: [],
    checks: [],
    foreignKeys: [
      {
        name: 'FK_stock_reconciliation_events_reconciliation',
        columnNames: ['reconciliation_id'],
        referencedTableName: 'stock_reconciliations',
        referencedColumnNames: ['id'],
        onDelete: 'RESTRICT',
      },
    ],
  },
  ...overrides,
});

const fakeQueryRunner = (
  tables: Record<string, FakeTable>,
  counts = [0, 0, 0, 0, 0],
) => {
  let countIndex = 0;
  return {
    getTable: jest.fn(async (name: string) => tables[name]),
    addColumn: jest.fn(async (name: string, column: any) =>
      tables[name].columns.push(column),
    ),
    createCheckConstraint: jest.fn(async (table: FakeTable, check: any) =>
      table.checks.push(check),
    ),
    dropForeignKey: jest.fn(async (table: FakeTable, foreignKey: any) => {
      table.foreignKeys = table.foreignKeys.filter(
        (candidate) => candidate !== foreignKey,
      );
    }),
    createForeignKey: jest.fn(async (table: FakeTable, foreignKey: any) =>
      table.foreignKeys.push(foreignKey),
    ),
    query: jest.fn(async () => [{ count: String(counts[countIndex++]) }]),
  } as any;
};

describe('AlignStockReconciliationSchema migration behavior', () => {
  it('is idempotent for a schema already aligned with the migration', async () => {
    const tables = fakeTables();
    const queryRunner = fakeQueryRunner(tables);
    await new AlignStockReconciliationSchema1794300000000().up(queryRunner);
    await new AlignStockReconciliationSchema1794300000000().up(queryRunner);

    expect(queryRunner.addColumn).not.toHaveBeenCalled();
    expect(queryRunner.createCheckConstraint).not.toHaveBeenCalled();
    expect(queryRunner.createForeignKey).not.toHaveBeenCalled();
    expect(queryRunner.dropForeignKey).not.toHaveBeenCalled();
  });

  it('adds missing columns and constraints and replaces CASCADE foreign keys', async () => {
    const tables = fakeTables({
      stock_reconciliation_products: {
        columns: [],
        checks: [],
        foreignKeys: [
          {
            name: 'old_products_fk',
            columnNames: ['reconciliation_id'],
            referencedTableName: 'stock_reconciliations',
            referencedColumnNames: ['id'],
            onDelete: 'CASCADE',
          },
        ],
      },
      stock_reconciliation_units: {
        columns: [],
        checks: [],
        foreignKeys: [
          {
            name: 'old_units_fk',
            columnNames: ['reconciliation_product_id'],
            referencedTableName: 'stock_reconciliation_products',
            referencedColumnNames: ['id'],
            onDelete: 'CASCADE',
          },
        ],
      },
      stock_reconciliation_events: {
        columns: [],
        checks: [],
        foreignKeys: [
          {
            name: 'old_events_fk',
            columnNames: ['reconciliation_id'],
            referencedTableName: 'stock_reconciliations',
            referencedColumnNames: ['id'],
            onDelete: 'CASCADE',
          },
        ],
      },
    });
    const queryRunner = fakeQueryRunner(tables);
    await new AlignStockReconciliationSchema1794300000000().up(queryRunner);

    expect(queryRunner.addColumn).toHaveBeenCalledTimes(4);
    expect(queryRunner.createCheckConstraint).toHaveBeenCalledTimes(5);
    expect(queryRunner.dropForeignKey).toHaveBeenCalledTimes(3);
    expect(tables.stock_reconciliation_products.foreignKeys[0].onDelete).toBe(
      'RESTRICT',
    );
    expect(tables.stock_reconciliation_units.foreignKeys[0].onDelete).toBe(
      'RESTRICT',
    );
    expect(tables.stock_reconciliation_events.foreignKeys[0].onDelete).toBe(
      'RESTRICT',
    );
  });

  it('rejects incompatible existing column definitions', async () => {
    const migration = new AlignStockReconciliationSchema1794300000000();
    const queryRunner = fakeQueryRunner({
      products: {
        columns: [{ name: 'snapshot', type: 'uuid', isNullable: false }],
        checks: [],
        foreignKeys: [],
      },
    });

    await expect(
      (migration as any).addColumnIfMissing(queryRunner, 'products', {
        name: 'snapshot',
        type: 'timestamptz',
        isNullable: true,
      }),
    ).rejects.toThrow(/Incompatible existing column/);
  });

  it('rejects an existing check with the same name but a different expression', async () => {
    const migration = new AlignStockReconciliationSchema1794300000000();
    const queryRunner = fakeQueryRunner({
      products: {
        columns: [],
        checks: [{ name: 'check_name', expression: "status = 'WRONG'" }],
        foreignKeys: [],
      },
    });

    await expect(
      (migration as any).addCheckIfMissing(
        queryRunner,
        'products',
        'check_name',
        `status IN ('RIGHT')`,
      ),
    ).rejects.toThrow(/Incompatible existing check constraint/);
  });

  it('preserves unrelated foreign keys while replacing the intended one', async () => {
    const migration = new AlignStockReconciliationSchema1794300000000();
    const unrelated = {
      name: 'FK_unrelated',
      columnNames: ['other_id'],
      referencedTableName: 'other',
      referencedColumnNames: ['id'],
      onDelete: 'CASCADE',
    };
    const target = {
      name: 'old_target',
      columnNames: ['reconciliation_id'],
      referencedTableName: 'stock_reconciliations',
      referencedColumnNames: ['id'],
      onDelete: 'CASCADE',
    };
    const table = { columns: [], checks: [], foreignKeys: [unrelated, target] };
    const queryRunner = fakeQueryRunner({ products: table });

    await (migration as any).ensureRestrictForeignKey(
      queryRunner,
      'products',
      'new_target',
      ['reconciliation_id'],
      'stock_reconciliations',
      ['id'],
    );

    expect(table.foreignKeys).toContain(unrelated);
    expect(table.foreignKeys).toHaveLength(2);
    expect(
      table.foreignKeys.some(
        (foreignKey) => foreignKey.onDelete === 'RESTRICT',
      ),
    ).toBe(true);
  });

  it('rejects an unrelated foreign key on the same source column when the expected FK exists', async () => {
    const migration = new AlignStockReconciliationSchema1794300000000();
    const expected = {
      name: 'target',
      columnNames: ['reconciliation_id'],
      referencedTableName: 'stock_reconciliations',
      referencedColumnNames: ['id'],
      onDelete: 'RESTRICT',
    };
    const unrelated = {
      name: 'other_target',
      columnNames: ['reconciliation_id'],
      referencedTableName: 'other_table',
      referencedColumnNames: ['id'],
      onDelete: 'CASCADE',
    };
    const table = {
      columns: [],
      checks: [],
      foreignKeys: [expected, unrelated],
    };
    const queryRunner = fakeQueryRunner({ products: table });

    await expect(
      (migration as any).ensureRestrictForeignKey(
        queryRunner,
        'products',
        'target',
        ['reconciliation_id'],
        'stock_reconciliations',
        ['id'],
      ),
    ).rejects.toThrow(/different table or column/);
    expect(queryRunner.dropForeignKey).not.toHaveBeenCalled();
    expect(table.foreignKeys).toEqual([expected, unrelated]);
  });

  it('rejects an unrelated foreign key on the same source column when the expected FK is missing', async () => {
    const migration = new AlignStockReconciliationSchema1794300000000();
    const unrelated = {
      name: 'other_target',
      columnNames: ['reconciliation_id'],
      referencedTableName: 'other_table',
      referencedColumnNames: ['id'],
      onDelete: 'CASCADE',
    };
    const table = { columns: [], checks: [], foreignKeys: [unrelated] };
    const queryRunner = fakeQueryRunner({ products: table });

    await expect(
      (migration as any).ensureRestrictForeignKey(
        queryRunner,
        'products',
        'target',
        ['reconciliation_id'],
        'stock_reconciliations',
        ['id'],
      ),
    ).rejects.toThrow(/different table or column/);
    expect(queryRunner.dropForeignKey).not.toHaveBeenCalled();
    expect(queryRunner.createForeignKey).not.toHaveBeenCalled();
  });

  it('fails safely on a composite foreign key involving a target source column', async () => {
    const migration = new AlignStockReconciliationSchema1794300000000();
    const queryRunner = fakeQueryRunner({
      products: {
        columns: [],
        checks: [],
        foreignKeys: [
          {
            name: 'composite_fk',
            columnNames: ['reconciliation_id', 'other_id'],
            referencedTableName: 'other',
            referencedColumnNames: ['id', 'other_id'],
            onDelete: 'CASCADE',
          },
        ],
      },
    });

    await expect(
      (migration as any).ensureRestrictForeignKey(
        queryRunner,
        'products',
        'target',
        ['reconciliation_id'],
        'stock_reconciliations',
        ['id'],
      ),
    ).rejects.toThrow(/composite foreign key/);
  });

  it('fails instead of dropping a wrongly defined foreign key with the expected name', async () => {
    const migration = new AlignStockReconciliationSchema1794300000000();
    const wrongNamedForeignKey = {
      name: 'target',
      columnNames: ['other_id'],
      referencedTableName: 'other_table',
      referencedColumnNames: ['id'],
      onDelete: 'CASCADE',
    };
    const table = {
      columns: [],
      checks: [],
      foreignKeys: [wrongNamedForeignKey],
    };
    const queryRunner = fakeQueryRunner({ products: table });

    await expect(
      (migration as any).ensureRestrictForeignKey(
        queryRunner,
        'products',
        'target',
        ['reconciliation_id'],
        'stock_reconciliations',
        ['id'],
      ),
    ).rejects.toThrow(/Incompatible foreign key/);
    expect(queryRunner.dropForeignKey).not.toHaveBeenCalled();
    expect(table.foreignKeys).toEqual([wrongNamedForeignKey]);
  });

  it('fails clearly when a required table is missing', async () => {
    const queryRunner = fakeQueryRunner({});
    await expect(
      new AlignStockReconciliationSchema1794300000000().up(queryRunner),
    ).rejects.toThrow(/Missing table/);
  });

  it('refuses down with reconciliation history and refuses destructive down when empty', async () => {
    const migration = new AlignStockReconciliationSchema1794300000000();
    await expect(
      migration.down(fakeQueryRunner({}, [1, 0, 0, 0, 0])),
    ).rejects.toThrow(/history or ledger movements/);
    await expect(
      migration.down(fakeQueryRunner({}, [0, 0, 0, 0, 0])),
    ).rejects.toThrow(/intentionally irreversible/);
  });
});
