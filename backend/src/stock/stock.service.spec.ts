import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { QueryFailedError } from 'typeorm';
import {
  NotFoundException,
  ConflictException,
  BadRequestException,
} from '@nestjs/common';
import { StockService } from './stock.service';
import { Stock } from './entities/stock.entity';
import { StockMovement } from './entities/stock-movement.entity';
import { ManualStockAdjustmentReason } from './enums/stock-movement-type.enum';
import {
  OVERVIEW_BRANCHES_SQL,
  OVERVIEW_BREAKDOWN_SQL,
  OVERVIEW_PAGE_SQL,
  OVERVIEW_SUMMARY_SQL,
} from './stock-overview';
import { StockStatus } from './enums/stock-status.enum';
import { ProductsService } from '../products/products.service';
import { BranchesService } from '../branches/branches.service';
import { TrackingMethod } from '../products/enums/tracking-method.enum';
import { ProductUnitStatus } from '../product-units/enums/product-unit-status.enum';
import {
  StockMovementReferenceType,
  StockMovementType,
} from './enums/stock-movement-type.enum';
import { StockWriteOffReason } from './dto/stock-write-off.dto';

describe('StockService', () => {
  let service: StockService;

  const mockRepo = {
    create: jest.fn(),
    save: jest.fn(),
    find: jest.fn(),
    findOne: jest.fn(),
  };

  const mockProductsService = { findOne: jest.fn() };
  const mockBranchesService = { findOne: jest.fn() };
  const mockManager = {
    createQueryBuilder: jest.fn(),
    findOne: jest.fn(),
    query: jest.fn(),
    create: jest.fn(),
    save: jest.fn(),
    update: jest.fn(),
  };
  // create and update run in a transaction (Phase 1 T1).
  Object.assign(mockRepo, {
    manager: {
      findOne: (...args: unknown[]) => mockManager.findOne(...args),
      transaction: jest.fn((cb: (m: typeof mockManager) => unknown) =>
        cb(mockManager),
      ),
    },
  });
  const admin = { id: 'admin-1' };

  const activeProduct = { id: 'p1', name: 'iPhone', is_active: true };
  const activeBranch = { id: 'b1', name: 'Main Shop', is_active: true };

  // Every stock change records a movement (Phase 1 T1); tests about the
  // stock change itself pass this one. The ledger rows are checked under
  // "stock movement ledger".
  const anyMovement = {
    type: StockMovementType.SALE,
    referenceType: StockMovementReferenceType.SALE_LINE,
    referenceId: 'line-1',
    createdById: 'user-1',
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    mockManager.createQueryBuilder.mockReset();
    mockManager.findOne.mockReset();
    mockManager.query.mockReset();
    // The ledger INSERT returns the new row's id; anything else, no rows.
    mockManager.query.mockImplementation((sql: string) =>
      Promise.resolve(
        sql.includes('INSERT INTO "stock_movements"') ? [{ id: 'm-1' }] : [],
      ),
    );

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        StockService,
        { provide: getRepositoryToken(Stock), useValue: mockRepo },
        {
          provide: getRepositoryToken(StockMovement),
          useValue: { createQueryBuilder: jest.fn() },
        },
        { provide: ProductsService, useValue: mockProductsService },
        { provide: BranchesService, useValue: mockBranchesService },
      ],
    }).compile();

    service = module.get<StockService>(StockService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  /** Each ledger INSERT's parameters, in call order. */
  const ledgerInserts = () =>
    (mockManager.query.mock.calls as [string, unknown[]][])
      .filter(([sql]) => sql.includes('INSERT INTO "stock_movements"'))
      .map(([, params]) => params);

  describe('create', () => {
    beforeEach(() => {
      mockProductsService.findOne.mockResolvedValue(activeProduct);
      mockBranchesService.findOne.mockResolvedValue(activeBranch);
      mockRepo.findOne.mockResolvedValue(null); // uniqueness check passes
      mockManager.create.mockImplementation((_entity: unknown, e: object) => e);
      mockManager.save.mockImplementation((e: object) =>
        Promise.resolve({ id: 'new-stock-id', ...e }),
      );
    });

    const created = (quantity: number) => ({
      id: 'new-stock-id',
      product_id: 'p1',
      branch_id: 'b1',
      quantity,
      min_quantity: 0,
      manage_stock: true,
      product: activeProduct,
      branch: activeBranch,
    });

    it('creates a stock row with its opening balance, by the actor, in one transaction', async () => {
      // Second findOne is the refetch with relations
      mockRepo.findOne
        .mockResolvedValueOnce(null) // uniqueness check
        .mockResolvedValueOnce(created(10));

      const result = await service.create(
        { product_id: 'p1', branch_id: 'b1', quantity: 10 },
        admin,
      );

      expect(result.quantity).toBe(10);
      // The refetch is by id only, without a branch scope (Phase 2 P2-4).
      const [, [refetched]] = mockRepo.findOne.mock.calls as [
        unknown,
        [{ where: object }],
      ];
      expect(refetched.where).toEqual({ id: expect.any(String) as unknown });
      expect(mockManager.create).toHaveBeenCalledWith(
        Stock,
        expect.objectContaining({
          product_id: 'p1',
          branch_id: 'b1',
          quantity: 10,
        }),
      );
      expect(ledgerInserts()).toEqual([
        [
          'p1',
          'b1',
          null,
          'OPENING_BALANCE',
          10,
          0,
          10,
          true,
          null,
          null,
          null,
          null,
          'STOCK',
          'new-stock-id',
          null,
          'admin-1',
          null,
        ],
      ]);
    });

    it('defaults quantity to 0 when omitted, and records no opening balance', async () => {
      mockRepo.findOne
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(created(0));

      await service.create({ product_id: 'p1', branch_id: 'b1' }, admin);

      expect(mockManager.create).toHaveBeenCalledWith(
        Stock,
        expect.objectContaining({ quantity: 0 }),
      );
      expect(ledgerInserts()).toEqual([]);
    });

    it('throws BadRequestException when product does not exist', async () => {
      mockProductsService.findOne.mockResolvedValue(null);

      await expect(
        service.create({ product_id: 'missing', branch_id: 'b1' }, admin),
      ).rejects.toThrow(BadRequestException);
    });

    it('throws BadRequestException when product is inactive', async () => {
      mockProductsService.findOne.mockResolvedValue({
        ...activeProduct,
        is_active: false,
      });

      await expect(
        service.create({ product_id: 'p1', branch_id: 'b1' }, admin),
      ).rejects.toThrow(BadRequestException);
    });

    it('throws BadRequestException when branch is inactive', async () => {
      mockBranchesService.findOne.mockResolvedValue({
        ...activeBranch,
        is_active: false,
      });

      await expect(
        service.create({ product_id: 'p1', branch_id: 'b1' }, admin),
      ).rejects.toThrow(BadRequestException);
    });

    it('throws ConflictException when stock row already exists for the pair', async () => {
      mockRepo.findOne.mockResolvedValue({ id: 'existing' });

      await expect(
        service.create({ product_id: 'p1', branch_id: 'b1' }, admin),
      ).rejects.toThrow(ConflictException);
      expect(mockManager.save).not.toHaveBeenCalled();
    });
  });

  describe('findAll', () => {
    it('returns all rows with low_stock_alert computed', async () => {
      const rows = [
        {
          id: 's1',
          product_id: 'p1',
          branch_id: 'b1',
          quantity: 2,
          min_quantity: 5,
          manage_stock: true,
          product: activeProduct,
          branch: activeBranch,
        },
        {
          id: 's2',
          product_id: 'p2',
          branch_id: 'b1',
          quantity: 10,
          min_quantity: 5,
          manage_stock: true,
          product: activeProduct,
          branch: activeBranch,
        },
      ];
      mockRepo.find.mockResolvedValue(rows);

      const result = await service.findAll({});

      expect(result).toHaveLength(2);
      expect(result[0].low_stock_alert).toBe(true); // 2 <= 5
      expect(result[1].low_stock_alert).toBe(false); // 10 > 5
    });

    it('excludes rows with manage_stock=false from low_stock_alert', async () => {
      const rows = [
        {
          id: 's1',
          product_id: 'p1',
          branch_id: 'b1',
          quantity: 0,
          min_quantity: 5,
          manage_stock: false, // tracking disabled
          product: activeProduct,
          branch: activeBranch,
        },
      ];
      mockRepo.find.mockResolvedValue(rows);

      const result = await service.findAll({});

      // Even though quantity <= min_quantity, alert is false because manage_stock is false
      expect(result[0].low_stock_alert).toBe(false);
    });

    it('filters to low-stock rows only when lowStockOnly=true', async () => {
      const rows = [
        {
          id: 's1',
          quantity: 2,
          min_quantity: 5,
          manage_stock: true,
          product: activeProduct,
          branch: activeBranch,
        },
        {
          id: 's2',
          quantity: 10,
          min_quantity: 5,
          manage_stock: true,
          product: activeProduct,
          branch: activeBranch,
        },
      ];
      mockRepo.find.mockResolvedValue(rows);

      const result = await service.findAll({ lowStockOnly: true });

      expect(result).toHaveLength(1);
      expect(result[0].id).toBe('s1');
    });

    it('filters by productId when provided', async () => {
      mockRepo.find.mockResolvedValue([]);

      await service.findAll({ productId: 'p1' });

      expect(mockRepo.find).toHaveBeenCalledWith(
        expect.objectContaining({ where: { product_id: 'p1' } }),
      );
    });
  });

  describe('getOverview', () => {
    const summaryRecord = {
      total_products: 2,
      in_stock: 0,
      low_stock: 1,
      out_of_stock: 0,
      not_tracked: 1,
      total_quantity: 3,
      matching: 2,
    };
    const productRecord = {
      id: 'p1',
      name: 'iPhone',
      sku: 'SKU-000001',
      tracking_method: TrackingMethod.IMEI,
      is_active: true,
      selling_price: '125000.00',
      brand_id: 'br1',
      brand_name: 'Apple',
      category_id: 'c1',
      category_name: 'Phones',
      quantity: 3,
      min_quantity: 5,
      in_stock_units: 3,
      inspection_units: 1,
      stock_status: StockStatus.LOW_STOCK,
    };
    const branchRecord = {
      product_id: 'p1',
      id: 'b1',
      name: 'Main Shop',
      is_active: false,
      quantity: 3,
      min_quantity: 5,
      manage_stock: true,
      stock_status: StockStatus.LOW_STOCK,
    };

    const answer = (
      products: unknown[] = [productRecord],
      branches: unknown[] = [branchRecord],
      summary: unknown = summaryRecord,
    ) => {
      (
        mockRepo as unknown as { manager: { transaction: jest.Mock } }
      ).manager.transaction.mockImplementationOnce(
        (_level: string, cb: (m: typeof mockManager) => unknown) =>
          cb(mockManager),
      );
      mockManager.query.mockImplementation((sql: string) =>
        Promise.resolve(
          sql === OVERVIEW_SUMMARY_SQL
            ? [summary]
            : sql === OVERVIEW_PAGE_SQL
              ? products
              : sql === OVERVIEW_BRANCHES_SQL
                ? branches
                : [],
        ),
      );
    };
    const paramsOf = (sql: string) =>
      (mockManager.query.mock.calls as [string, unknown[]][]).find(
        ([text]) => text === sql,
      )?.[1];

    it('reads in one read-only REPEATABLE READ transaction', async () => {
      answer();

      await service.getOverview({});

      const { transaction } = (
        mockRepo as unknown as { manager: { transaction: jest.Mock } }
      ).manager;
      expect(transaction).toHaveBeenCalledWith(
        'REPEATABLE READ',
        expect.any(Function),
      );
      expect(mockManager.query).toHaveBeenNthCalledWith(
        1,
        'SET TRANSACTION READ ONLY',
      );
    });

    it('sends no branch, active products and no filters by default', async () => {
      answer();

      await service.getOverview({});

      expect(paramsOf(OVERVIEW_SUMMARY_SQL)).toEqual([
        null,
        false,
        null,
        null,
        null,
        null,
        null,
      ]);
      expect(paramsOf(OVERVIEW_PAGE_SQL)).toEqual([
        null,
        false,
        null,
        null,
        null,
        null,
        null,
        50,
        0,
      ]);
      expect(mockBranchesService.findOne).not.toHaveBeenCalled();
    });

    it('passes the scope and filters to all three queries, and the offset to the page', async () => {
      answer(undefined, undefined, { ...summaryRecord, matching: 60 });

      await service.getOverview({
        branchId: 'b1',
        includeInactive: true,
        stockStatus: StockStatus.LOW_STOCK,
        search: 'iphone',
        page: 3,
        limit: 25,
      });

      const scope = [
        'b1',
        true,
        '%iphone%',
        null,
        null,
        null,
        StockStatus.LOW_STOCK,
      ];
      expect(paramsOf(OVERVIEW_SUMMARY_SQL)).toEqual(scope);
      expect(paramsOf(OVERVIEW_PAGE_SQL)).toEqual([...scope, 25, 50]);
      expect(paramsOf(OVERVIEW_BRANCHES_SQL)).toEqual([['p1'], 'b1']);
    });

    it('passes brand, category and tracking filters through the same query scope', async () => {
      answer();

      await service.getOverview({
        brandId: 'brand-1',
        categoryId: 'category-1',
        trackingMethod: TrackingMethod.SERIAL_NUMBER,
      });

      expect(paramsOf(OVERVIEW_SUMMARY_SQL)).toEqual([
        null,
        false,
        null,
        'brand-1',
        'category-1',
        'SERIAL_NUMBER',
        null,
      ]);
    });

    it('makes % and _ in the search match themselves', async () => {
      answer();

      await service.getOverview({ search: '50%_a\\b' });

      expect(paramsOf(OVERVIEW_PAGE_SQL)?.[2]).toBe('%50\\%\\_a\\\\b%');
    });

    it('lets a failed query reach the transaction, which rolls back', async () => {
      answer();
      const failure = new Error('query failed');
      mockManager.query.mockImplementation((sql: string) =>
        sql === OVERVIEW_PAGE_SQL
          ? Promise.reject(failure)
          : Promise.resolve([summaryRecord]),
      );

      await expect(service.getOverview({})).rejects.toBe(failure);
    });

    it('answers 404 for a branch that does not exist, without querying stock', async () => {
      mockBranchesService.findOne.mockRejectedValueOnce(
        new NotFoundException('Branch not found'),
      );

      await expect(service.getOverview({ branchId: 'nope' })).rejects.toThrow(
        NotFoundException,
      );
      expect(mockManager.query).not.toHaveBeenCalled();
    });

    it('builds a product row with its branches, the cards and the metadata', async () => {
      answer();

      const result = await service.getOverview({ page: 1, limit: 1 });

      expect(result).toEqual({
        data: [
          {
            id: 'p1',
            name: 'iPhone',
            sku: 'SKU-000001',
            tracking_method: TrackingMethod.IMEI,
            is_active: true,
            selling_price: '125000.00',
            brand: { id: 'br1', name: 'Apple' },
            category: { id: 'c1', name: 'Phones' },
            stock_status: StockStatus.LOW_STOCK,
            quantity: 3,
            min_quantity: 5,
            units: { in_stock: 3, inspection: 1 },
            branches: [
              {
                id: 'b1',
                name: 'Main Shop',
                is_active: false,
                quantity: 3,
                min_quantity: 5,
                manage_stock: true,
                stock_status: StockStatus.LOW_STOCK,
              },
            ],
          },
        ],
        summary: {
          total_products: 2,
          in_stock: 0,
          low_stock: 1,
          out_of_stock: 0,
          not_tracked: 1,
          total_quantity: 3,
        },
        meta: {
          total: 2,
          page: 1,
          limit: 1,
          totalPages: 2,
          hasNext: true,
          hasPrev: false,
        },
      });
    });

    it('gives a QUANTITY product null units, and no branches without a stock row', async () => {
      answer(
        [{ ...productRecord, tracking_method: TrackingMethod.QUANTITY }],
        [],
      );

      const { data } = await service.getOverview({});

      expect(data[0].units).toBeNull();
      expect(data[0].branches).toEqual([]);
    });

    it('gives a NOT_TRACKED product and an untracked branch row a null quantity', async () => {
      answer(
        [
          {
            ...productRecord,
            quantity: 0,
            stock_status: StockStatus.NOT_TRACKED,
          },
        ],
        [
          {
            ...branchRecord,
            quantity: 7,
            manage_stock: false,
            stock_status: StockStatus.NOT_TRACKED,
          },
        ],
      );

      const { data } = await service.getOverview({});

      expect(data[0].quantity).toBeNull();
      expect(data[0].branches[0].quantity).toBeNull();
    });

    it('answers a page beyond the int range without running the page query', async () => {
      answer();

      const result = await service.getOverview({
        page: 100_000_000,
        limit: 50,
      });

      expect(paramsOf(OVERVIEW_PAGE_SQL)).toBeUndefined();
      expect(paramsOf(OVERVIEW_BRANCHES_SQL)).toBeUndefined();
      expect(result.data).toEqual([]);
      expect(result.summary).toEqual({
        total_products: 2,
        in_stock: 0,
        low_stock: 1,
        out_of_stock: 0,
        not_tracked: 1,
        total_quantity: 3,
      });
      expect(result.meta).toEqual({
        total: 2,
        page: 100_000_000,
        limit: 50,
        totalPages: 1,
        hasNext: false,
        hasPrev: true,
      });
    });

    it('runs the page query for the last row, and not one past it', async () => {
      answer();
      await service.getOverview({ page: 2, limit: 1 });
      expect(paramsOf(OVERVIEW_PAGE_SQL)).toEqual([
        null,
        false,
        null,
        null,
        null,
        null,
        null,
        1,
        1,
      ]);

      mockManager.query.mockClear();
      answer();
      await service.getOverview({ page: 3, limit: 1 });
      expect(paramsOf(OVERVIEW_PAGE_SQL)).toBeUndefined();
    });

    it('skips the branch query on an empty page, and keeps the cards', async () => {
      answer([]);

      const result = await service.getOverview({ page: 9 });

      expect(paramsOf(OVERVIEW_BRANCHES_SQL)).toBeUndefined();
      expect(result.data).toEqual([]);
      expect(result.summary.total_products).toBe(2);
    });

    it('leaves extra columns out of the response', async () => {
      answer(
        [{ ...productRecord, buying_price: '90000.00' }],
        [{ ...branchRecord, buying_price: '90000.00' }],
      );

      const result = await service.getOverview({});

      expect(JSON.stringify(result)).not.toContain('buying_price');
    });

    describe('SQL', () => {
      const allSql = [
        OVERVIEW_SUMMARY_SQL,
        OVERVIEW_PAGE_SQL,
        OVERVIEW_BRANCHES_SQL,
      ];

      it('never reads a buying or cost price', () => {
        for (const sql of allSql) {
          expect(sql).not.toMatch(/buying|cost|trade_in|payment/i);
          expect(sql).not.toMatch(/SELECT\s+\*|\bp\.\*/i);
        }
      });

      it('keeps the branch inside the aggregates and hides soft-deleted products', () => {
        expect(OVERVIEW_PAGE_SQL).toContain('LEFT JOIN stock_scope');
        expect(OVERVIEW_PAGE_SQL).toContain('LEFT JOIN unit_scope');
        expect(OVERVIEW_PAGE_SQL).toContain('p.deleted_at IS NULL');
        expect(OVERVIEW_PAGE_SQL).not.toMatch(/\bJOIN (stock|product_units)\b/);
      });

      it('orders by name, then id, before the limit', () => {
        expect(OVERVIEW_PAGE_SQL).toMatch(
          /ORDER BY name ASC, id ASC\s+LIMIT \$8::int OFFSET \$9::int/,
        );
      });
    });
  });

  describe('getOverviewBreakdown', () => {
    const rows = [
      {
        breakdown_type: 'category',
        id: 'c1',
        name: 'Phones',
        product_count: 3,
        total_quantity: 10,
        in_stock: 1,
        low_stock: 1,
        out_of_stock: 1,
        not_tracked: 0,
      },
      {
        breakdown_type: 'brand',
        id: 'b1',
        name: 'Acme',
        product_count: 3,
        total_quantity: 10,
        in_stock: 1,
        low_stock: 1,
        out_of_stock: 1,
        not_tracked: 0,
      },
    ];

    const answer = () => {
      (
        mockRepo as unknown as { manager: { transaction: jest.Mock } }
      ).manager.transaction.mockImplementationOnce(
        (_level: string, cb: (m: typeof mockManager) => unknown) =>
          cb(mockManager),
      );
      mockManager.query.mockImplementation((sql: string) =>
        Promise.resolve(sql === OVERVIEW_BREAKDOWN_SQL ? rows : []),
      );
    };

    it('forwards filters and maps grouped results without applying stockStatus', async () => {
      answer();

      const result = await service.getOverviewBreakdown({
        branchId: 'b1',
        includeInactive: true,
        search: 'phone',
        brandId: 'brand-1',
        categoryId: 'category-1',
        trackingMethod: TrackingMethod.IMEI,
        stockStatus: StockStatus.OUT_OF_STOCK,
      });

      expect(result).toEqual({
        category: [
          {
            id: 'c1',
            name: 'Phones',
            product_count: 3,
            total_quantity: 10,
            in_stock: 1,
            low_stock: 1,
            out_of_stock: 1,
            not_tracked: 0,
          },
        ],
        brand: [
          {
            id: 'b1',
            name: 'Acme',
            product_count: 3,
            total_quantity: 10,
            in_stock: 1,
            low_stock: 1,
            out_of_stock: 1,
            not_tracked: 0,
          },
        ],
      });
      expect(mockManager.query).toHaveBeenCalledWith(OVERVIEW_BREAKDOWN_SQL, [
        'b1',
        true,
        '%phone%',
        'brand-1',
        'category-1',
        TrackingMethod.IMEI,
      ]);
    });

    it('returns empty groups safely', async () => {
      answer();
      mockManager.query.mockResolvedValue([]);

      await expect(service.getOverviewBreakdown({})).resolves.toEqual({
        category: [],
        brand: [],
      });
    });

    it.each([
      TrackingMethod.QUANTITY,
      TrackingMethod.IMEI,
      TrackingMethod.SERIAL_NUMBER,
    ])(
      'forwards the %s tracking method without changing the aggregation scope',
      async (trackingMethod) => {
        answer();

        await service.getOverviewBreakdown({ trackingMethod });

        expect(mockManager.query).toHaveBeenCalledWith(OVERVIEW_BREAKDOWN_SQL, [
          null,
          false,
          null,
          null,
          null,
          trackingMethod,
        ]);
      },
    );

    it('maps an already-aggregated mixed-status result without inventing product rows', async () => {
      answer();
      const mixedRows = [
        {
          breakdown_type: 'category',
          id: 'c1',
          name: 'Phones',
          product_count: 4,
          total_quantity: 12,
          in_stock: 1,
          low_stock: 1,
          out_of_stock: 1,
          not_tracked: 1,
        },
        {
          breakdown_type: 'brand',
          id: 'b1',
          name: 'Acme',
          product_count: 4,
          total_quantity: 12,
          in_stock: 1,
          low_stock: 1,
          out_of_stock: 1,
          not_tracked: 1,
        },
      ];
      mockManager.query.mockImplementation((sql: string) =>
        Promise.resolve(sql === OVERVIEW_BREAKDOWN_SQL ? mixedRows : []),
      );

      const result = await service.getOverviewBreakdown({
        branchId: 'branch-1',
      });

      expect(result.category[0]).toEqual(
        expect.objectContaining({
          product_count: 4,
          total_quantity: 12,
          in_stock: 1,
          low_stock: 1,
          out_of_stock: 1,
          not_tracked: 1,
        }),
      );
      expect(result.brand[0]).toEqual(
        expect.objectContaining({ product_count: 4, total_quantity: 12 }),
      );
      expect(mockBranchesService.findOne).toHaveBeenCalledWith('branch-1');
    });

    it('has one product-level aggregation layer before category and brand grouping', () => {
      expect(OVERVIEW_BREAKDOWN_SQL).toContain('GROUP BY s.product_id');
      expect(OVERVIEW_BREAKDOWN_SQL).toContain('GROUP BY u.product_id');
      expect(OVERVIEW_BREAKDOWN_SQL).toContain(
        'LEFT JOIN stock_scope ss ON ss.product_id = p.id',
      );
      expect(OVERVIEW_BREAKDOWN_SQL).toContain(
        'LEFT JOIN unit_scope us ON us.product_id = p.id',
      );
      expect(OVERVIEW_BREAKDOWN_SQL).toContain(
        "SELECT 'category'::text AS breakdown_type",
      );
      expect(OVERVIEW_BREAKDOWN_SQL).toContain(
        "SELECT 'brand'::text AS breakdown_type",
      );
      expect(OVERVIEW_BREAKDOWN_SQL).toContain(
        'GROUP BY breakdown_type, id, name',
      );
      expect(OVERVIEW_BREAKDOWN_SQL).toContain('SUM(quantity)');
      expect(OVERVIEW_BREAKDOWN_SQL).not.toMatch(/\$7/);
    });

    it('reuses the existing status semantics for missing, untracked and zero stock', () => {
      expect(OVERVIEW_BREAKDOWN_SQL).toContain('ss.any_managed IS FALSE');
      expect(OVERVIEW_BREAKDOWN_SQL).toContain('COALESCE(ss.quantity, 0)');
      expect(OVERVIEW_BREAKDOWN_SQL).toContain(
        "WHEN COALESCE(ss.quantity, 0) = 0 THEN 'OUT_OF_STOCK'",
      );
      expect(OVERVIEW_BREAKDOWN_SQL).toContain(
        "WHEN COALESCE(ss.quantity, 0) <= COALESCE(ss.min_quantity, 0) THEN 'LOW_STOCK'",
      );
      expect(OVERVIEW_BREAKDOWN_SQL).toContain("'NOT_TRACKED'");
    });

    it('does not read cost fields or raw entities', () => {
      expect(OVERVIEW_BREAKDOWN_SQL).not.toMatch(/buying|cost|SELECT\s+\*/i);
      expect(OVERVIEW_BREAKDOWN_SQL).toContain('LEFT JOIN stock_scope');
      expect(OVERVIEW_BREAKDOWN_SQL).toContain('LEFT JOIN unit_scope');
    });
  });

  describe('findOne', () => {
    it('returns the row with low_stock_alert computed', async () => {
      mockRepo.findOne.mockResolvedValue({
        id: 's1',
        quantity: 2,
        min_quantity: 5,
        manage_stock: true,
        product: activeProduct,
        branch: activeBranch,
      });

      const result = await service.findOne('s1');

      expect(result.low_stock_alert).toBe(true);
    });

    it('throws NotFoundException when missing', async () => {
      mockRepo.findOne.mockResolvedValue(null);

      await expect(service.findOne('missing')).rejects.toThrow(
        NotFoundException,
      );
    });

    it('with a branch scope (GET /stock/:id for staff), looks the row up at that branch in the same query', async () => {
      mockRepo.findOne.mockResolvedValue({
        id: 's1',
        quantity: 2,
        min_quantity: 5,
        manage_stock: true,
      });

      await service.findOne('s1', { branchId: 'b1' });

      expect(mockRepo.findOne).toHaveBeenCalledTimes(1);
      expect(mockRepo.findOne).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: 's1', branch_id: 'b1' } }),
      );
    });

    it('answers a row at another branch exactly as a missing one: 404 Stock row not found', async () => {
      // The scoped query finds nothing for a row at another branch.
      mockRepo.findOne.mockResolvedValue(null);
      const otherBranch = await service
        .findOne('s-other', { branchId: 'b1' })
        .catch((e: unknown) => e);
      const missing = await service.findOne('missing').catch((e: unknown) => e);

      expect(otherBranch).toBeInstanceOf(NotFoundException);
      expect((otherBranch as NotFoundException).getResponse()).toEqual(
        (missing as NotFoundException).getResponse(),
      );
    });

    it('with no scope or an admin’s empty one, looks the row up by id only', async () => {
      mockRepo.findOne.mockResolvedValue({
        id: 's1',
        quantity: 2,
        min_quantity: 0,
        manage_stock: true,
      });

      await service.findOne('s1');
      await service.findOne('s1', { branchId: undefined });

      for (const [options] of mockRepo.findOne.mock.calls) {
        expect((options as { where: object }).where).toEqual({ id: 's1' });
      }
    });
  });

  describe('findByProduct', () => {
    it('lists every branch’s row when no branch is given (admins)', async () => {
      mockRepo.find.mockResolvedValue([]);

      await service.findByProduct('p1');

      expect(mockRepo.find).toHaveBeenCalledWith(
        expect.objectContaining({ where: { product_id: 'p1' } }),
      );
    });

    it('lists only that branch’s row when a branch is given (staff, Phase 2 P2-4)', async () => {
      mockRepo.find.mockResolvedValue([]);

      await expect(service.findByProduct('p1', 'b1')).resolves.toEqual([]);

      expect(mockRepo.find).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { product_id: 'p1', branch_id: 'b1' },
        }),
      );
    });
  });

  describe('update', () => {
    const existing = {
      id: 's1',
      product_id: 'p1',
      branch_id: 'b1',
      quantity: 10,
      min_quantity: 3,
      manage_stock: true,
    };

    // The row as locked (FOR UPDATE) inside the transaction.
    const lockRow = (row: unknown) => {
      const qb = {
        setLock: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        getOne: jest.fn().mockResolvedValue(row),
      };
      mockManager.createQueryBuilder.mockReturnValueOnce(qb);
      return qb;
    };
    // The refetch after commit.
    const refetch = (row: Record<string, unknown>) =>
      mockRepo.findOne.mockResolvedValueOnce({
        ...existing,
        ...row,
        product: activeProduct,
        branch: activeBranch,
      });

    it('updates quantity under the row lock and records ADJUSTMENT_IN by the actor', async () => {
      const qb = lockRow(existing);
      refetch({ quantity: 25 });

      const result = await service.update(
        's1',
        {
          quantity: 25,
          reasonCode: ManualStockAdjustmentReason.STOCK_RECEIVED,
          note: 'Unrecorded branch delivery',
        },
        admin,
      );

      expect(result.quantity).toBe(25);
      // The refetch is by id only, without a branch scope (Phase 2 P2-4).
      expect(mockRepo.findOne).toHaveBeenLastCalledWith(
        expect.objectContaining({ where: { id: 's1' } }),
      );
      expect(qb.setLock).toHaveBeenCalledWith('pessimistic_write');
      expect(mockManager.update).toHaveBeenCalledWith(Stock, 's1', {
        quantity: 25,
      });
      const [row] = ledgerInserts();
      expect(row.slice(0, 8)).toEqual([
        'p1',
        'b1',
        null,
        'ADJUSTMENT_IN',
        15,
        10,
        25,
        true,
      ]);
      expect(row[10]).toBe('STOCK_RECEIVED');
      expect(row[11]).toBe('Unrecorded branch delivery');
      expect(row[12]).toBe('STOCK_ADJUSTMENT');
      expect(row[13]).toMatch(/^[0-9a-f-]{36}$/);
      expect(row[15]).toBe('admin-1');
    });

    it('records ADJUSTMENT_OUT for a decrease', async () => {
      lockRow(existing);
      refetch({ quantity: 7 });

      await service.update(
        's1',
        {
          quantity: 7,
          expected_quantity: 10,
          reasonCode: ManualStockAdjustmentReason.COUNT_CORRECTION,
          note: 'Physical count was lower',
        },
        admin,
      );

      expect(ledgerInserts()[0].slice(3, 7)).toEqual([
        'ADJUSTMENT_OUT',
        -3,
        10,
        7,
      ]);
      expect(ledgerInserts()[0][10]).toBe('COUNT_CORRECTION');
      expect(ledgerInserts()[0][11]).toBe('Physical count was lower');
    });

    it('rejects a missing or invalid reason before changing stock', async () => {
      lockRow(existing);
      await expect(
        service.update('s1', { quantity: 11 }, admin),
      ).rejects.toThrow('Choose a valid reason');
      expect(mockManager.update).not.toHaveBeenCalled();
      expect(ledgerInserts()).toEqual([]);

      lockRow(existing);
      await expect(
        service.update(
          's1',
          { quantity: 11, reasonCode: 'UNAPPROVED' as never },
          admin,
        ),
      ).rejects.toThrow('Choose a valid reason');
      expect(mockManager.update).not.toHaveBeenCalled();
      expect(ledgerInserts()).toEqual([]);
    });

    it('refuses a stale expected_quantity with 409 STOCK_QUANTITY_CHANGED and writes nothing', async () => {
      lockRow({ ...existing, quantity: 8 });

      const err = await service
        .update('s1', { quantity: 7, expected_quantity: 10 }, admin)
        .catch((e: unknown) => e);

      expect(err).toBeInstanceOf(ConflictException);
      expect((err as ConflictException).getResponse()).toEqual({
        message:
          'The stock for this product changed to 8 while you were editing. ' +
          'Check the new quantity and save again.',
        code: 'STOCK_QUANTITY_CHANGED',
        stock_id: 's1',
        expected_quantity: 10,
        current_quantity: 8,
      });
      expect(mockManager.update).not.toHaveBeenCalled();
      expect(ledgerInserts()).toEqual([]);
    });

    it('updates min_quantity alone without a movement, and recomputes low_stock_alert on return', async () => {
      lockRow({ ...existing, quantity: 5, min_quantity: 3 });
      refetch({ quantity: 5, min_quantity: 10 }); // raised above quantity

      const result = await service.update('s1', { min_quantity: 10 }, admin);

      expect(result.min_quantity).toBe(10);
      expect(result.low_stock_alert).toBe(true); // 5 <= 10
      expect(mockManager.update).toHaveBeenCalledWith(Stock, 's1', {
        min_quantity: 10,
      });
      expect(ledgerInserts()).toEqual([]);
    });

    it('records no movement when the quantity sent is the current one', async () => {
      lockRow(existing);
      refetch({});

      await service.update('s1', { quantity: 10, manage_stock: false }, admin);

      expect(ledgerInserts()).toEqual([]);
    });

    it('records a quantity change on an untracked row, with stock_managed as it is after the update', async () => {
      lockRow({ ...existing, manage_stock: false });
      refetch({ quantity: 4 });

      await service.update(
        's1',
        {
          quantity: 4,
          reasonCode: ManualStockAdjustmentReason.COUNT_CORRECTION,
        },
        admin,
      );
      expect(ledgerInserts()[0][7]).toBe(false);

      lockRow({ ...existing, manage_stock: false });
      refetch({ quantity: 12, manage_stock: true });
      await service.update(
        's1',
        {
          quantity: 12,
          manage_stock: true,
          reasonCode: ManualStockAdjustmentReason.STOCK_RECEIVED,
        },
        admin,
      );
      expect(ledgerInserts()[1][7]).toBe(true);
    });

    it('throws NotFoundException when the row is missing', async () => {
      lockRow(null);

      await expect(
        service.update('missing', { quantity: 10 }, admin),
      ).rejects.toThrow(NotFoundException);
      expect(mockManager.update).not.toHaveBeenCalled();
    });
  });

  describe('writeOff', () => {
    const stock = {
      id: 's1',
      product_id: 'p1',
      branch_id: 'b1',
      quantity: 10,
      manage_stock: true,
    };
    const lockRow = (row: unknown) => {
      const qb = {
        setLock: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        getOne: jest.fn().mockResolvedValue(row),
      };
      mockManager.createQueryBuilder.mockReturnValueOnce(qb);
      return qb;
    };

    it('locks, decrements quantity, and records a negative WRITE_OFF movement', async () => {
      const qb = lockRow(stock);
      mockManager.findOne.mockResolvedValueOnce(null);
      mockManager.findOne.mockResolvedValue({
        id: 'p1',
        tracking_method: TrackingMethod.QUANTITY,
      });
      mockRepo.findOne.mockResolvedValue({
        ...stock,
        quantity: 7,
        product: activeProduct,
        branch: activeBranch,
      });

      await service.writeOff(
        's1',
        {
          client_request_id: '11111111-1111-4111-8111-111111111111',
          quantity: 3,
          expected_quantity: 10,
          reasonCode: StockWriteOffReason.DAMAGED,
          note: '  broken  ',
        },
        admin,
      );

      expect(qb.setLock).toHaveBeenCalledWith('pessimistic_write');
      expect(mockManager.update).toHaveBeenCalledWith(Stock, 's1', {
        quantity: 7,
      });
      expect(ledgerInserts()[0].slice(0, 8)).toEqual([
        'p1',
        'b1',
        null,
        'WRITE_OFF',
        -3,
        10,
        7,
        true,
      ]);
      expect(ledgerInserts()[0][10]).toBe('DAMAGED');
      expect(ledgerInserts()[0][11]).toBe('broken');
      expect(ledgerInserts()[0][15]).toBe('admin-1');
      expect(ledgerInserts()[0][13]).toBe(
        '11111111-1111-4111-8111-111111111111',
      );
    });

    it('rejects stale expected quantities and insufficient stock without writes', async () => {
      lockRow(stock);
      mockManager.findOne.mockResolvedValueOnce(null);
      mockManager.findOne.mockResolvedValue({
        id: 'p1',
        tracking_method: TrackingMethod.QUANTITY,
      });
      await expect(
        service.writeOff(
          's1',
          {
            client_request_id: '22222222-2222-4222-8222-222222222222',
            quantity: 2,
            expected_quantity: 9,
            reasonCode: StockWriteOffReason.LOST,
          },
          admin,
        ),
      ).rejects.toMatchObject({ response: { code: 'STOCK_QUANTITY_CHANGED' } });
      expect(mockManager.update).not.toHaveBeenCalled();
      expect(ledgerInserts()).toHaveLength(0);

      lockRow({ ...stock, quantity: 1 });
      mockManager.findOne.mockResolvedValueOnce(null);
      await expect(
        service.writeOff(
          's1',
          {
            client_request_id: '33333333-3333-4333-8333-333333333333',
            quantity: 2,
            expected_quantity: 1,
            reasonCode: StockWriteOffReason.LOST,
          },
          admin,
        ),
      ).rejects.toMatchObject({ response: { code: 'INSUFFICIENT_STOCK' } });
      expect(mockManager.update).not.toHaveBeenCalled();
    });

    it('rejects serialized and non-managed aggregate stock', async () => {
      lockRow(stock);
      mockManager.findOne.mockResolvedValueOnce(null);
      mockManager.findOne.mockResolvedValue({
        id: 'p1',
        tracking_method: TrackingMethod.SERIAL_NUMBER,
      });
      await expect(
        service.writeOff(
          's1',
          {
            client_request_id: '44444444-4444-4444-8444-444444444444',
            quantity: 1,
            expected_quantity: 10,
            reasonCode: StockWriteOffReason.LOST,
          },
          admin,
        ),
      ).rejects.toThrow(BadRequestException);

      lockRow({ ...stock, manage_stock: false });
      mockManager.findOne.mockResolvedValueOnce(null);
      mockManager.findOne.mockResolvedValue({
        id: 'p1',
        tracking_method: TrackingMethod.QUANTITY,
      });
      await expect(
        service.writeOff(
          's1',
          {
            client_request_id: '55555555-5555-4555-8555-555555555555',
            quantity: 1,
            expected_quantity: 10,
            reasonCode: StockWriteOffReason.LOST,
          },
          admin,
        ),
      ).rejects.toThrow(BadRequestException);
      expect(mockManager.update).not.toHaveBeenCalled();
      expect(ledgerInserts()).toHaveLength(0);
    });

    it('requires a nonblank note for OTHER', async () => {
      await expect(
        service.writeOff(
          's1',
          {
            client_request_id: '66666666-6666-4666-8666-666666666666',
            quantity: 1,
            expected_quantity: 10,
            reasonCode: StockWriteOffReason.OTHER,
            note: '   ',
          },
          admin,
        ),
      ).rejects.toThrow(BadRequestException);
      expect(mockManager.createQueryBuilder).not.toHaveBeenCalled();
    });

    it('replays the recorded write-off for the same request ID without another deduction', async () => {
      lockRow(stock);
      mockManager.findOne.mockResolvedValueOnce({
        product_id: 'p1',
        branch_id: 'b1',
        created_by_id: admin.id,
        quantity_delta: -2,
        quantity_before: 10,
        reason_code: 'LOST',
        note: null,
      });
      mockRepo.findOne.mockResolvedValue({ ...stock, quantity: 8 });
      await service.writeOff(
        's1',
        {
          client_request_id: '77777777-7777-4777-8777-777777777777',
          quantity: 2,
          expected_quantity: 10,
          reasonCode: StockWriteOffReason.LOST,
        },
        admin,
      );
      expect(mockManager.update).not.toHaveBeenCalled();
      expect(ledgerInserts()).toHaveLength(0);
    });

    it('rejects reuse of a request ID with a different payload', async () => {
      lockRow(stock);
      mockManager.findOne.mockResolvedValueOnce({
        product_id: 'p1',
        branch_id: 'b1',
        created_by_id: admin.id,
        quantity_delta: -2,
        quantity_before: 10,
        reason_code: 'LOST',
        note: null,
      });
      await expect(
        service.writeOff(
          's1',
          {
            client_request_id: '88888888-8888-4888-8888-888888888888',
            quantity: 1,
            expected_quantity: 10,
            reasonCode: StockWriteOffReason.LOST,
          },
          admin,
        ),
      ).rejects.toMatchObject({
        response: { code: 'CLIENT_REQUEST_ID_CONFLICT' },
      });
      expect(mockManager.update).not.toHaveBeenCalled();
    });

    it('recovers a concurrent duplicate rejected by the ledger unique index', async () => {
      mockRepo.manager.transaction.mockRejectedValueOnce(
        new QueryFailedError('INSERT', [], {
          code: '23505',
          constraint: 'uq_stock_movements_event_quantity',
        }),
      );
      mockManager.findOne.mockResolvedValueOnce({
        product_id: 'p1',
        branch_id: 'b1',
        created_by_id: admin.id,
        quantity_delta: -1,
        quantity_before: 10,
        reason_code: 'DAMAGED',
        note: null,
      });
      mockRepo.findOne.mockResolvedValue({ ...stock, quantity: 9 });
      await service.writeOff(
        's1',
        {
          client_request_id: '99999999-9999-4999-8999-999999999999',
          quantity: 1,
          expected_quantity: 10,
          reasonCode: StockWriteOffReason.DAMAGED,
        },
        admin,
      );
      expect(mockManager.update).not.toHaveBeenCalled();
      expect(ledgerInserts()).toHaveLength(0);
    });
  });

  describe('writeOffUnit', () => {
    it('decrements managed stock and inserts the unit status movement', async () => {
      const qb = {
        setLock: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        getOne: jest.fn().mockResolvedValue({
          id: 's1',
          quantity: 4,
          manage_stock: true,
        }),
      };
      mockManager.createQueryBuilder.mockReturnValueOnce(qb);

      await service.writeOffUnit(mockManager as never, 'p1', 'b1', -1, {
        type: StockMovementType.WRITE_OFF,
        referenceType: StockMovementReferenceType.STOCK_ADJUSTMENT,
        referenceId: 'request-1',
        createdById: 'admin-1',
        reasonCode: StockWriteOffReason.DAMAGED,
        unit: {
          id: 'unit-1',
          from: ProductUnitStatus.IN_STOCK,
          to: ProductUnitStatus.WRITTEN_OFF,
        },
      });

      expect(qb.setLock).toHaveBeenCalledWith('pessimistic_write');
      expect(mockManager.update).toHaveBeenCalledWith(Stock, 's1', {
        quantity: 3,
      });
      expect(ledgerInserts()[0].slice(0, 10)).toEqual([
        'p1',
        'b1',
        'unit-1',
        'WRITE_OFF',
        -1,
        4,
        3,
        true,
        'IN_STOCK',
        'WRITTEN_OFF',
      ]);
    });

    it('records inspection and non-managed unit write-offs with zero delta', async () => {
      mockManager.createQueryBuilder.mockReturnValueOnce({
        setLock: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        getOne: jest.fn().mockResolvedValue({
          id: 's1',
          quantity: 4,
          manage_stock: false,
        }),
      });

      await service.writeOffUnit(mockManager as never, 'p1', 'b1', -1, {
        type: StockMovementType.WRITE_OFF,
        referenceType: StockMovementReferenceType.STOCK_ADJUSTMENT,
        referenceId: 'request-2',
        createdById: 'admin-1',
        reasonCode: StockWriteOffReason.DAMAGED,
        unit: {
          id: 'unit-2',
          from: ProductUnitStatus.INSPECTION,
          to: ProductUnitStatus.WRITTEN_OFF,
        },
      });

      expect(mockManager.update).not.toHaveBeenCalled();
      expect(ledgerInserts()[0].slice(3, 10)).toEqual([
        'WRITE_OFF',
        0,
        4,
        4,
        false,
        'INSPECTION',
        'WRITTEN_OFF',
      ]);
    });
  });

  describe('createForNewProduct', () => {
    it('creates a stock row with quantity=0 for a new product', async () => {
      mockRepo.findOne.mockResolvedValue(null); // no existing row
      mockRepo.create.mockImplementation((e) => e);
      mockRepo.save.mockImplementation((e) =>
        Promise.resolve({ id: 'new', ...e }),
      );

      const result = await service.createForNewProduct('p1', 'b1');

      expect(result.quantity).toBe(0);
      expect(mockRepo.save).toHaveBeenCalled();
    });

    it('is idempotent — returns existing row without creating a new one', async () => {
      const existing = { id: 'existing', product_id: 'p1', branch_id: 'b1' };
      mockRepo.findOne.mockResolvedValue(existing);

      const result = await service.createForNewProduct('p1', 'b1');

      expect(result).toBe(existing);
      expect(mockRepo.save).not.toHaveBeenCalled();
    });
  });
  describe('decrementForSale', () => {
    // Helper: build a chainable QueryBuilder mock that resolves getOne()
    // to the provided stock row (or null for "no row found").
    const buildSelectQB = (returnValue: unknown) => ({
      setLock: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      getOne: jest.fn().mockResolvedValue(returnValue),
    });

    // Helper: build a chainable QueryBuilder mock for the UPDATE path.
    const buildUpdateQB = () => {
      const execute = jest.fn().mockResolvedValue({ affected: 1 });
      return {
        update: jest.fn().mockReturnThis(),
        set: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        execute,
        _execute: execute, // handle to assert on
      };
    };

    it('decrements quantity when stock is tracked and sufficient', async () => {
      const stockRow = {
        id: 'stock-1',
        product_id: 'p1',
        branch_id: 'b1',
        quantity: 10,
        manage_stock: true,
      };
      const updateQB = buildUpdateQB();
      mockManager.createQueryBuilder
        .mockReturnValueOnce(buildSelectQB(stockRow)) // SELECT ... FOR UPDATE
        .mockReturnValueOnce(updateQB); // UPDATE

      await service.decrementForSale(
        mockManager as never,
        'p1',
        'b1',
        3,
        'iPhone 15 Pro',
        anyMovement,
      );

      // UPDATE was called with SQL-side arithmetic and scoped to the row id
      expect(updateQB.update).toHaveBeenCalledWith(Stock);
      expect(updateQB.set).toHaveBeenCalledWith(
        expect.objectContaining({ quantity: expect.any(Function) }),
      );
      // Verify the arrow function produces 'quantity - 3', not a literal value
      const setArg = updateQB.set.mock.calls[0][0] as {
        quantity: () => string;
      };
      expect(setArg.quantity()).toBe('quantity - 3');
      expect(updateQB.where).toHaveBeenCalledWith('id = :id', {
        id: 'stock-1',
      });
      expect(updateQB._execute).toHaveBeenCalled();
    });

    it('no-ops silently when manage_stock is false', async () => {
      const untrackedRow = {
        id: 'stock-2',
        product_id: 'p1',
        branch_id: 'b1',
        quantity: 0,
        manage_stock: false, // service, unlimited SIM, etc.
      };
      mockManager.createQueryBuilder.mockReturnValueOnce(
        buildSelectQB(untrackedRow),
      );

      await expect(
        service.decrementForSale(
          mockManager as never,
          'p1',
          'b1',
          5,
          'Mobile reload',
          anyMovement,
        ),
      ).resolves.toBeUndefined();

      // Only the SELECT was called; no UPDATE was ever built
      expect(mockManager.createQueryBuilder).toHaveBeenCalledTimes(1);
    });

    it('throws ConflictException with product name and available qty when insufficient', async () => {
      const stockRow = {
        id: 'stock-3',
        product_id: 'p1',
        branch_id: 'b1',
        quantity: 2,
        manage_stock: true,
      };
      mockManager.createQueryBuilder.mockReturnValueOnce(
        buildSelectQB(stockRow),
      );

      await expect(
        service.decrementForSale(
          mockManager as never,
          'p1',
          'b1',
          5,
          'iPhone 15 Pro',
          anyMovement,
        ),
      ).rejects.toThrow(ConflictException);

      // Reset and re-run to inspect the message (the same call twice is fine)
      mockManager.createQueryBuilder.mockReturnValueOnce(
        buildSelectQB(stockRow),
      );
      await expect(
        service.decrementForSale(
          mockManager as never,
          'p1',
          'b1',
          5,
          'iPhone 15 Pro',
          anyMovement,
        ),
      ).rejects.toThrow(/iPhone 15 Pro.*requested 5.*available 2/);
    });

    it('puts the product_id in the insufficient-stock 409 body (P5-2)', async () => {
      mockManager.createQueryBuilder.mockReturnValueOnce(
        buildSelectQB({
          id: 'stock-3',
          product_id: 'p1',
          branch_id: 'b1',
          quantity: 2,
          manage_stock: true,
        }),
      );

      const err = await service
        .decrementForSale(
          mockManager as never,
          'p1',
          'b1',
          5,
          'iPhone 15 Pro',
          anyMovement,
        )
        .catch((e: unknown) => e);
      expect((err as ConflictException).getResponse()).toEqual({
        message:
          'Insufficient stock for "iPhone 15 Pro": requested 5, available 2',
        product_id: 'p1',
      });
    });

    it('answers the insufficient-stock 409 with available 0 when the branch has no stock row', async () => {
      mockManager.createQueryBuilder.mockReturnValueOnce(buildSelectQB(null));

      const err = await service
        .decrementForSale(
          mockManager as never,
          'never-stocked',
          'b1',
          1,
          'UGREEN Cable',
          anyMovement,
        )
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ConflictException);
      expect((err as ConflictException).getResponse()).toEqual({
        message:
          'Insufficient stock for "UGREEN Cable": requested 1, available 0',
        product_id: 'never-stocked',
      });
      expect(mockManager.createQueryBuilder).toHaveBeenCalledTimes(1);
    });

    it('acquires pessimistic_write lock on the stock row', async () => {
      const stockRow = {
        id: 'stock-4',
        product_id: 'p1',
        branch_id: 'b1',
        quantity: 10,
        manage_stock: true,
      };
      const selectQB = buildSelectQB(stockRow);
      mockManager.createQueryBuilder
        .mockReturnValueOnce(selectQB)
        .mockReturnValueOnce(buildUpdateQB());

      await service.decrementForSale(
        mockManager as never,
        'p1',
        'b1',
        1,
        'iPhone',
        anyMovement,
      );

      expect(selectQB.setLock).toHaveBeenCalledWith('pessimistic_write');
      expect(selectQB.where).toHaveBeenCalledWith(
        'stock.product_id = :productId',
        { productId: 'p1' },
      );
      expect(selectQB.andWhere).toHaveBeenCalledWith(
        'stock.branch_id = :branchId',
        { branchId: 'b1' },
      );
    });

    it('allows decrementing to exactly zero (quantity === qty boundary)', async () => {
      const stockRow = {
        id: 'stock-5',
        product_id: 'p1',
        branch_id: 'b1',
        quantity: 3,
        manage_stock: true,
      };
      const updateQB = buildUpdateQB();
      mockManager.createQueryBuilder
        .mockReturnValueOnce(buildSelectQB(stockRow))
        .mockReturnValueOnce(updateQB);

      await expect(
        service.decrementForSale(
          mockManager as never,
          'p1',
          'b1',
          3, // == quantity, should succeed
          'Last iPhone',
          anyMovement,
        ),
      ).resolves.toBeUndefined();

      expect(updateQB._execute).toHaveBeenCalled();
    });
  });

  describe('incrementForReversal', () => {
    // Reuse the same query-builder helpers as decrementForSale — the
    // shape is identical (SELECT ... FOR UPDATE + optional UPDATE).
    const buildSelectQB = (returnValue: unknown) => ({
      setLock: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      getOne: jest.fn().mockResolvedValue(returnValue),
    });

    const buildUpdateQB = () => {
      const execute = jest.fn().mockResolvedValue({ affected: 1 });
      return {
        update: jest.fn().mockReturnThis(),
        set: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        execute,
        _execute: execute,
      };
    };

    it('increments quantity when stock is tracked', async () => {
      const stockRow = {
        id: 'stock-1',
        product_id: 'p1',
        branch_id: 'b1',
        quantity: 5,
        manage_stock: true,
      };
      const updateQB = buildUpdateQB();
      mockManager.createQueryBuilder
        .mockReturnValueOnce(buildSelectQB(stockRow))
        .mockReturnValueOnce(updateQB);

      await service.incrementForReversal(
        mockManager as never,
        'p1',
        'b1',
        3,
        anyMovement,
      );

      // UPDATE was called with SQL-side arithmetic — 'quantity + 3', not
      // a read-then-write JS expression. This is the anti-lost-update path.
      expect(updateQB.update).toHaveBeenCalledWith(Stock);
      const setArg = updateQB.set.mock.calls[0][0] as {
        quantity: () => string;
      };
      expect(setArg.quantity()).toBe('quantity + 3');
      expect(updateQB.where).toHaveBeenCalledWith('id = :id', {
        id: 'stock-1',
      });
      expect(updateQB._execute).toHaveBeenCalled();
    });

    it('no-ops silently when manage_stock is false', async () => {
      const untrackedRow = {
        id: 'stock-2',
        product_id: 'p1',
        branch_id: 'b1',
        quantity: 0,
        manage_stock: false,
      };
      mockManager.createQueryBuilder.mockReturnValueOnce(
        buildSelectQB(untrackedRow),
      );

      await expect(
        service.incrementForReversal(
          mockManager as never,
          'p1',
          'b1',
          5,
          anyMovement,
        ),
      ).resolves.toBeUndefined();

      // Only SELECT was called; no UPDATE ever built. Symmetric to
      // decrementForSale's no-op path for services/reloads.
      expect(mockManager.createQueryBuilder).toHaveBeenCalledTimes(1);
    });

    it('throws when stock row is missing (data integrity failure)', async () => {
      mockManager.createQueryBuilder.mockReturnValueOnce(buildSelectQB(null));

      await expect(
        service.incrementForReversal(
          mockManager as never,
          'ghost-product',
          'b1',
          1,
          anyMovement,
        ),
      ).rejects.toThrow(/Stock row missing/);
    });

    it('acquires pessimistic_write lock on the stock row', async () => {
      const stockRow = {
        id: 'stock-3',
        product_id: 'p1',
        branch_id: 'b1',
        quantity: 10,
        manage_stock: true,
      };
      const selectQB = buildSelectQB(stockRow);
      mockManager.createQueryBuilder
        .mockReturnValueOnce(selectQB)
        .mockReturnValueOnce(buildUpdateQB());

      await service.incrementForReversal(
        mockManager as never,
        'p1',
        'b1',
        1,
        anyMovement,
      );

      // Locking is non-negotiable even though increment can't fail on
      // business grounds — races with concurrent decrements would
      // otherwise produce lost updates.
      expect(selectQB.setLock).toHaveBeenCalledWith('pessimistic_write');
      expect(selectQB.where).toHaveBeenCalledWith(
        'stock.product_id = :productId',
        { productId: 'p1' },
      );
      expect(selectQB.andWhere).toHaveBeenCalledWith(
        'stock.branch_id = :branchId',
        { branchId: 'b1' },
      );
    });

    it('allows large increments (no upper bound)', async () => {
      // Sanity: increment has no ConflictException path. Voiding a
      // bulk sale should not fail because inventory got "too high".
      const stockRow = {
        id: 'stock-4',
        product_id: 'p1',
        branch_id: 'b1',
        quantity: 5,
        manage_stock: true,
      };
      const updateQB = buildUpdateQB();
      mockManager.createQueryBuilder
        .mockReturnValueOnce(buildSelectQB(stockRow))
        .mockReturnValueOnce(updateQB);

      await expect(
        service.incrementForReversal(
          mockManager as never,
          'p1',
          'b1',
          10000,
          anyMovement,
        ),
      ).resolves.toBeUndefined();

      const setArg = updateQB.set.mock.calls[0][0] as {
        quantity: () => string;
      };
      expect(setArg.quantity()).toBe('quantity + 10000');
    });

    it('increments by 1 (smallest realistic void quantity)', async () => {
      const stockRow = {
        id: 'stock-5',
        product_id: 'p1',
        branch_id: 'b1',
        quantity: 0,
        manage_stock: true,
      };
      const updateQB = buildUpdateQB();
      mockManager.createQueryBuilder
        .mockReturnValueOnce(buildSelectQB(stockRow))
        .mockReturnValueOnce(updateQB);

      await service.incrementForReversal(
        mockManager as never,
        'p1',
        'b1',
        1,
        anyMovement,
      );

      const setArg = updateQB.set.mock.calls[0][0] as {
        quantity: () => string;
      };
      expect(setArg.quantity()).toBe('quantity + 1');
    });
  });

  describe('decrementForVoidedTradeIn', () => {
    // Same QB shape as decrementForSale / incrementForReversal.
    // SELECT ... FOR UPDATE, then UPDATE with SQL-side arithmetic.
    const buildSelectQB = (returnValue: unknown) => ({
      setLock: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      getOne: jest.fn().mockResolvedValue(returnValue),
    });

    const buildUpdateQB = () => {
      const execute = jest.fn().mockResolvedValue({ affected: 1 });
      return {
        update: jest.fn().mockReturnThis(),
        set: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        execute,
        _execute: execute,
      };
    };

    it('decrements quantity when stock is tracked and sufficient', async () => {
      const stockRow = {
        id: 'stock-1',
        product_id: 'p1',
        branch_id: 'b1',
        quantity: 5,
        manage_stock: true,
      };
      const updateQB = buildUpdateQB();
      mockManager.createQueryBuilder
        .mockReturnValueOnce(buildSelectQB(stockRow))
        .mockReturnValueOnce(updateQB);

      await service.decrementForVoidedTradeIn(
        mockManager as never,
        'p1',
        'b1',
        1,
        anyMovement,
      );

      // SQL-side arithmetic — mirrors decrementForSale exactly.
      expect(updateQB.update).toHaveBeenCalledWith(Stock);
      const setArg = updateQB.set.mock.calls[0][0] as {
        quantity: () => string;
      };
      expect(setArg.quantity()).toBe('quantity - 1');
      expect(updateQB.where).toHaveBeenCalledWith('id = :id', {
        id: 'stock-1',
      });
      expect(updateQB._execute).toHaveBeenCalled();
    });

    it('no-ops silently when manage_stock is false', async () => {
      // Defensive branch — trade-in phones are serialized so
      // manage_stock is always true in real flow, but the sibling
      // methods respect this and we do the same for consistency.
      const untrackedRow = {
        id: 'stock-2',
        product_id: 'p1',
        branch_id: 'b1',
        quantity: 3,
        manage_stock: false,
      };
      mockManager.createQueryBuilder.mockReturnValueOnce(
        buildSelectQB(untrackedRow),
      );

      await expect(
        service.decrementForVoidedTradeIn(
          mockManager as never,
          'p1',
          'b1',
          1,
          anyMovement,
        ),
      ).resolves.toBeUndefined();

      // Only SELECT was called; no UPDATE.
      expect(mockManager.createQueryBuilder).toHaveBeenCalledTimes(1);
    });

    it('throws when stock row is missing (data integrity failure)', async () => {
      mockManager.createQueryBuilder.mockReturnValueOnce(buildSelectQB(null));

      await expect(
        service.decrementForVoidedTradeIn(
          mockManager as never,
          'ghost-product',
          'b1',
          1,
          anyMovement,
        ),
      ).rejects.toThrow(/Stock row missing/);
    });

    it('throws ConflictException with void-context message when insufficient (defensive)', async () => {
      // Should never happen in real flow (a trade-in being voided was
      // intook via the same-numbered sale's createForTradeIn, so the
      // Stock row was incremented). But if data corruption causes it,
      // the error message names the void context, not a "for sale"
      // context — so operators know what to investigate.
      const stockRow = {
        id: 'stock-3',
        product_id: 'p1',
        branch_id: 'b1',
        quantity: 0,
        manage_stock: true,
      };
      // Two mock returns because we assert on the exception twice —
      // each service call consumes one mockReturnValueOnce.
      mockManager.createQueryBuilder
        .mockReturnValueOnce(buildSelectQB(stockRow))
        .mockReturnValueOnce(buildSelectQB(stockRow));

      await expect(
        service.decrementForVoidedTradeIn(
          mockManager as never,
          'p1',
          'b1',
          1,
          anyMovement,
        ),
      ).rejects.toThrow(ConflictException);
      await expect(
        service.decrementForVoidedTradeIn(
          mockManager as never,
          'p1',
          'b1',
          1,
          anyMovement,
        ),
      ).rejects.toThrow(/voided trade-in/);
    });

    it('acquires pessimistic_write lock on the stock row', async () => {
      const stockRow = {
        id: 'stock-4',
        product_id: 'p1',
        branch_id: 'b1',
        quantity: 10,
        manage_stock: true,
      };
      const selectQB = buildSelectQB(stockRow);
      mockManager.createQueryBuilder
        .mockReturnValueOnce(selectQB)
        .mockReturnValueOnce(buildUpdateQB());

      await service.decrementForVoidedTradeIn(
        mockManager as never,
        'p1',
        'b1',
        1,
        anyMovement,
      );

      expect(selectQB.setLock).toHaveBeenCalledWith('pessimistic_write');
      expect(selectQB.where).toHaveBeenCalledWith(
        'stock.product_id = :productId',
        { productId: 'p1' },
      );
      expect(selectQB.andWhere).toHaveBeenCalledWith(
        'stock.branch_id = :branchId',
        { branchId: 'b1' },
      );
    });

    it('decrements by 1 (normal trade-in void quantity)', async () => {
      // A trade-in is always 1 phone per PhonePurchase in Slice D/G.
      // This test is essentially the happy path renamed — it exists to
      // pin the quantity=1 semantic contract so a future "batch trade-in"
      // feature would need to explicitly extend it.
      const stockRow = {
        id: 'stock-5',
        product_id: 'p1',
        branch_id: 'b1',
        quantity: 1,
        manage_stock: true,
      };
      const updateQB = buildUpdateQB();
      mockManager.createQueryBuilder
        .mockReturnValueOnce(buildSelectQB(stockRow))
        .mockReturnValueOnce(updateQB);

      await service.decrementForVoidedTradeIn(
        mockManager as never,
        'p1',
        'b1',
        1,
        anyMovement,
      );

      const setArg = updateQB.set.mock.calls[0][0] as {
        quantity: () => string;
      };
      expect(setArg.quantity()).toBe('quantity - 1');
    });
  });

  // ---- Stock movement ledger (Phase 1 T1a) ----

  describe('stock movement ledger', () => {
    const lockQB = (row: unknown) => ({
      setLock: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      getOne: jest.fn().mockResolvedValue(row),
    });
    const updateQB = () => ({
      update: jest.fn().mockReturnThis(),
      set: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      execute: jest.fn().mockResolvedValue({ affected: 1 }),
    });
    const stockRow = (overrides: Record<string, unknown> = {}) => ({
      id: 'stock-1',
      product_id: 'p1',
      branch_id: 'b1',
      quantity: 10,
      manage_stock: true,
      ...overrides,
    });
    const sale = {
      type: StockMovementType.SALE,
      referenceType: StockMovementReferenceType.SALE_LINE,
      referenceId: 'line-1',
      createdById: 'user-1',
    };
    const phoneSold = {
      id: 'unit-1',
      from: ProductUnitStatus.IN_STOCK,
      to: ProductUnitStatus.SOLD,
    };

    const isLedgerInsert = (sql: unknown) =>
      typeof sql === 'string' && sql.includes('INSERT INTO "stock_movements"');

    /** Each ledger INSERT's parameters, keyed by column, in call order. */
    const ledgerRows = () =>
      (mockManager.query.mock.calls as [string, unknown[]][])
        .filter(([sql]) => isLedgerInsert(sql))
        .map(([, p]) => ({
          product_id: p[0],
          branch_id: p[1],
          product_unit_id: p[2],
          movement_type: p[3],
          quantity_delta: p[4],
          quantity_before: p[5],
          quantity_after: p[6],
          stock_managed: p[7],
          unit_status_from: p[8],
          unit_status_to: p[9],
          reason_code: p[10],
          note: p[11],
          reference_type: p[12],
          reference_id: p[13],
          reverses_movement_id: p[14],
          created_by_id: p[15],
          approved_by_id: p[16],
        }));

    beforeEach(() => {
      mockManager.query.mockImplementation((sql: string) =>
        Promise.resolve(isLedgerInsert(sql) ? [{ id: 'movement-1' }] : []),
      );
    });

    describe('decrementForSale', () => {
      it('records a SALE row with the locked quantity as before', async () => {
        mockManager.createQueryBuilder
          .mockReturnValueOnce(lockQB(stockRow()))
          .mockReturnValueOnce(updateQB());

        await service.decrementForSale(
          mockManager as never,
          'p1',
          'b1',
          3,
          'UGREEN Cable',
          sale,
        );

        expect(ledgerRows()).toEqual([
          {
            product_id: 'p1',
            branch_id: 'b1',
            product_unit_id: null,
            movement_type: 'SALE',
            quantity_delta: -3,
            quantity_before: 10,
            quantity_after: 7,
            stock_managed: true,
            unit_status_from: null,
            unit_status_to: null,
            reason_code: null,
            note: null,
            reference_type: 'SALE_LINE',
            reference_id: 'line-1',
            reverses_movement_id: null,
            created_by_id: 'user-1',
            approved_by_id: null,
          },
        ]);
      });

      it('records the unit status change with the quantity change, in one row', async () => {
        mockManager.createQueryBuilder
          .mockReturnValueOnce(lockQB(stockRow({ quantity: 1 })))
          .mockReturnValueOnce(updateQB());

        await service.decrementForSale(
          mockManager as never,
          'p1',
          'b1',
          1,
          'iPhone 15',
          { ...sale, unit: phoneSold },
        );

        expect(ledgerRows()).toEqual([
          expect.objectContaining({
            product_unit_id: 'unit-1',
            quantity_delta: -1,
            quantity_before: 1,
            quantity_after: 0,
            unit_status_from: 'IN_STOCK',
            unit_status_to: 'SOLD',
          }),
        ]);
      });

      it('on an untracked row records the unit change with delta 0 and stock_managed false', async () => {
        mockManager.createQueryBuilder.mockReturnValueOnce(
          lockQB(stockRow({ quantity: 4, manage_stock: false })),
        );

        await service.decrementForSale(
          mockManager as never,
          'p1',
          'b1',
          1,
          'iPhone 15',
          { ...sale, unit: phoneSold },
        );

        expect(ledgerRows()).toEqual([
          expect.objectContaining({
            quantity_delta: 0,
            quantity_before: 4,
            quantity_after: 4,
            stock_managed: false,
            unit_status_from: 'IN_STOCK',
            unit_status_to: 'SOLD',
          }),
        ]);
      });

      it('on an untracked row without a unit records nothing', async () => {
        mockManager.createQueryBuilder.mockReturnValueOnce(
          lockQB(stockRow({ manage_stock: false })),
        );

        await service.decrementForSale(
          mockManager as never,
          'p1',
          'b1',
          1,
          'Reload',
          sale,
        );

        expect(ledgerRows()).toEqual([]);
      });

      it('records nothing when the sale is refused for stock', async () => {
        mockManager.createQueryBuilder.mockReturnValueOnce(
          lockQB(stockRow({ quantity: 1 })),
        );

        await expect(
          service.decrementForSale(
            mockManager as never,
            'p1',
            'b1',
            2,
            'UGREEN Cable',
            sale,
          ),
        ).rejects.toThrow(ConflictException);
        expect(ledgerRows()).toEqual([]);
      });
    });

    it('incrementForReversal records a REVERSAL with its approver and the original movement', async () => {
      mockManager.createQueryBuilder
        .mockReturnValueOnce(lockQB(stockRow({ quantity: 0 })))
        .mockReturnValueOnce(updateQB());

      await service.incrementForReversal(mockManager as never, 'p1', 'b1', 1, {
        type: StockMovementType.REVERSAL,
        referenceType: StockMovementReferenceType.SALE_LINE,
        referenceId: 'line-1',
        createdById: 'cashier-1',
        approvedById: 'manager-1',
        reversesMovementId: 'movement-sale',
        unit: {
          id: 'unit-1',
          from: ProductUnitStatus.SOLD,
          to: ProductUnitStatus.IN_STOCK,
        },
      });

      expect(ledgerRows()).toEqual([
        expect.objectContaining({
          movement_type: 'REVERSAL',
          quantity_delta: 1,
          quantity_before: 0,
          quantity_after: 1,
          created_by_id: 'cashier-1',
          approved_by_id: 'manager-1',
          reverses_movement_id: 'movement-sale',
          unit_status_from: 'SOLD',
          unit_status_to: 'IN_STOCK',
        }),
      ]);
    });

    it('decrementForVoidedTradeIn records the trade-in reversal', async () => {
      mockManager.createQueryBuilder
        .mockReturnValueOnce(lockQB(stockRow({ quantity: 2 })))
        .mockReturnValueOnce(updateQB());

      await service.decrementForVoidedTradeIn(
        mockManager as never,
        'p1',
        'b1',
        1,
        {
          type: StockMovementType.REVERSAL,
          referenceType: StockMovementReferenceType.PAYMENT,
          referenceId: 'payment-1',
          createdById: 'cashier-1',
          approvedById: 'manager-1',
          unit: {
            id: 'unit-ti',
            from: ProductUnitStatus.IN_STOCK,
            to: ProductUnitStatus.RETURNED,
          },
        },
      );

      expect(ledgerRows()).toEqual([
        expect.objectContaining({
          quantity_delta: -1,
          quantity_before: 2,
          quantity_after: 1,
          reference_type: 'PAYMENT',
          reference_id: 'payment-1',
        }),
      ]);
    });

    describe('receivePurchase', () => {
      const purchase = {
        type: StockMovementType.PURCHASE,
        referenceType: StockMovementReferenceType.STOCK_PURCHASE_ITEM,
        referenceId: 'item-1',
        createdById: 'manager-1',
      };

      beforeEach(() => {
        // The upsert returns the row's quantity after this receipt: 3 + 5.
        mockManager.query.mockImplementation((sql: string) =>
          Promise.resolve(
            isLedgerInsert(sql) ? [{ id: 'movement-1' }] : [{ quantity: 8 }],
          ),
        );
      });

      it('records one row per unit, then one for the rest, chained from the quantity before', async () => {
        await service.receivePurchase(mockManager as never, 'p1', 'b1', 5, {
          ...purchase,
          unitIds: ['unit-a', 'unit-b'],
        });

        expect(
          ledgerRows().map((r) => [
            r.product_unit_id,
            r.quantity_delta,
            r.quantity_before,
            r.quantity_after,
            r.unit_status_from,
            r.unit_status_to,
          ]),
        ).toEqual([
          ['unit-a', 1, 3, 4, null, 'IN_STOCK'],
          ['unit-b', 1, 4, 5, null, 'IN_STOCK'],
          [null, 3, 5, 8, null, null],
        ]);
        for (const row of ledgerRows()) {
          expect(row).toMatchObject({
            movement_type: 'PURCHASE',
            reference_type: 'STOCK_PURCHASE_ITEM',
            reference_id: 'item-1',
            created_by_id: 'manager-1',
            stock_managed: true,
          });
        }
      });

      it('records one row for a quantity-only line', async () => {
        await service.receivePurchase(
          mockManager as never,
          'p1',
          'b1',
          5,
          purchase,
        );

        expect(ledgerRows()).toEqual([
          expect.objectContaining({
            product_unit_id: null,
            quantity_delta: 5,
            quantity_before: 3,
            quantity_after: 8,
          }),
        ]);
      });

      it('records no remainder row when every unit is identified', async () => {
        await service.receivePurchase(mockManager as never, 'p1', 'b1', 2, {
          ...purchase,
          unitIds: ['unit-a', 'unit-b'],
        });

        expect(ledgerRows().map((r) => r.product_unit_id)).toEqual([
          'unit-a',
          'unit-b',
        ]);
      });

      it('refuses more units than the received quantity, recording nothing', async () => {
        await expect(
          service.receivePurchase(mockManager as never, 'p1', 'b1', 1, {
            ...purchase,
            unitIds: ['unit-a', 'unit-b'],
          }),
        ).rejects.toThrow(/names 2 units/);
        expect(ledgerRows()).toEqual([]);
      });
    });

    describe('applySupplierReturn', () => {
      const movement = {
        type: StockMovementType.SUPPLIER_RETURN,
        referenceType: StockMovementReferenceType.SUPPLIER_RETURN,
        referenceId: 'return-line-1',
        createdById: 'manager-1',
        reasonCode: 'DAMAGED',
      };

      it('decrements stock and writes the matching append-only movement', async () => {
        const qb = lockQB(stockRow({ quantity: 5 }));
        mockManager.createQueryBuilder.mockReturnValueOnce(qb);

        await service.applySupplierReturn(
          mockManager as never,
          'p1',
          'b1',
          -2,
          movement,
        );

        expect(qb.setLock).toHaveBeenCalledWith('pessimistic_write');
        expect(mockManager.update).toHaveBeenCalledWith(Stock, 'stock-1', {
          quantity: 3,
        });
        expect(ledgerRows()).toEqual([
          expect.objectContaining({
            movement_type: 'SUPPLIER_RETURN',
            reference_type: 'SUPPLIER_RETURN',
            reference_id: 'return-line-1',
            quantity_delta: -2,
            quantity_before: 5,
            quantity_after: 3,
            stock_managed: true,
          }),
        ]);
      });

      it('records an inspection unit with zero quantity delta', async () => {
        mockManager.createQueryBuilder.mockReturnValueOnce(
          lockQB(stockRow({ quantity: 4 })),
        );

        await service.applySupplierReturn(mockManager as never, 'p1', 'b1', 0, {
          ...movement,
          unit: {
            id: 'unit-1',
            from: ProductUnitStatus.INSPECTION,
            to: ProductUnitStatus.SUPPLIER_RETURNED,
          },
        });

        expect(mockManager.update).not.toHaveBeenCalled();
        expect(ledgerRows()[0]).toEqual(
          expect.objectContaining({
            product_unit_id: 'unit-1',
            quantity_delta: 0,
            quantity_before: 4,
            quantity_after: 4,
            unit_status_from: 'INSPECTION',
            unit_status_to: 'SUPPLIER_RETURNED',
          }),
        );
      });

      it('rejects a stock row with tracking disabled', async () => {
        mockManager.createQueryBuilder.mockReturnValueOnce(
          lockQB(stockRow({ quantity: 4, manage_stock: false })),
        );

        await expect(
          service.applySupplierReturn(
            mockManager as never,
            'p1',
            'b1',
            -1,
            movement,
          ),
        ).rejects.toMatchObject({
          response: { code: 'STOCK_TRACKING_DISABLED' },
        });
        expect(ledgerRows()).toEqual([]);
      });
    });

    describe('recordUnitEvent', () => {
      const phoneReturned = {
        type: StockMovementType.CUSTOMER_RETURN,
        referenceType: StockMovementReferenceType.SALE_RETURN_LINE,
        referenceId: 'return-line-1',
        createdById: 'cashier-1',
        approvedById: 'manager-1',
        unit: {
          id: 'unit-1',
          from: ProductUnitStatus.SOLD,
          to: ProductUnitStatus.INSPECTION,
        },
      };

      it('locks the stock row and records delta 0 with its quantity as before and after', async () => {
        const qb = lockQB(stockRow({ quantity: 6 }));
        mockManager.createQueryBuilder.mockReturnValueOnce(qb);

        const id = await service.recordUnitEvent(
          mockManager as never,
          'p1',
          'b1',
          phoneReturned,
        );

        expect(id).toBe('movement-1');
        expect(qb.setLock).toHaveBeenCalledWith('pessimistic_write');
        expect(ledgerRows()).toEqual([
          expect.objectContaining({
            movement_type: 'CUSTOMER_RETURN',
            product_unit_id: 'unit-1',
            quantity_delta: 0,
            quantity_before: 6,
            quantity_after: 6,
            stock_managed: true,
            unit_status_from: 'SOLD',
            unit_status_to: 'INSPECTION',
            approved_by_id: 'manager-1',
          }),
        ]);
      });

      it('records stock_managed false for an untracked row', async () => {
        mockManager.createQueryBuilder.mockReturnValueOnce(
          lockQB(stockRow({ manage_stock: false })),
        );

        await service.recordUnitEvent(
          mockManager as never,
          'p1',
          'b1',
          phoneReturned,
        );

        expect(ledgerRows()[0].stock_managed).toBe(false);
      });

      it('throws (integrity) and records nothing when the stock row is missing', async () => {
        mockManager.createQueryBuilder.mockReturnValueOnce(lockQB(null));

        await expect(
          service.recordUnitEvent(
            mockManager as never,
            'p1',
            'b1',
            phoneReturned,
          ),
        ).rejects.toThrow(/Stock row missing/);
        expect(ledgerRows()).toEqual([]);
      });
    });
  });
});
