import 'reflect-metadata';
import { createHash } from 'crypto';
import { EntityManager } from 'typeorm';
import { lockInventoryRows } from '../stock/lock-inventory-rows';
import { ProductUnitStatus } from '../product-units/enums/product-unit-status.enum';
import { Product } from '../products/entities/product.entity';
import { TrackingMethod } from '../products/enums/tracking-method.enum';
import {
  StockMovementReferenceType,
  StockMovementType,
} from '../stock/enums/stock-movement-type.enum';
import { Stock } from '../stock/entities/stock.entity';
import { StockPurchaseItem } from '../stock-purchases/entities/stock-purchase-item.entity';
import { UserRole } from '../users/enums/user-role.enum';
import { SupplierReturn } from './entities/supplier-return.entity';
import { SupplierReturnReason } from './enums/supplier-return-reason.enum';
import { SupplierReturnsService } from './supplier-returns.service';

jest.mock('../stock/lock-inventory-rows', () => ({
  lockInventoryRows: jest.fn().mockResolvedValue(undefined),
}));

const PURCHASE_ID = '10000000-0000-4000-8000-000000000001';
const ITEM_ID = '20000000-0000-4000-8000-000000000001';
const PRODUCT_ID = '30000000-0000-4000-8000-000000000001';
const BRANCH_ID = '40000000-0000-4000-8000-000000000001';
const SUPPLIER_ID = '50000000-0000-4000-8000-000000000001';
const ACTOR_ID = '60000000-0000-4000-8000-000000000001';
const REQUEST_ID = '70000000-0000-4000-8000-000000000001';
const UNIT_ID = '80000000-0000-4000-8000-000000000001';

const purchase = {
  id: PURCHASE_ID,
  purchase_number: 'SP-1001',
  supplier_id: SUPPLIER_ID,
  branch_id: BRANCH_ID,
  supplier: { id: SUPPLIER_ID, name: 'Original Supplier' },
  branch: { id: BRANCH_ID, name: 'Main Shop' },
};

const item = (tracking_method = TrackingMethod.QUANTITY, quantity = 5) => ({
  id: ITEM_ID,
  stock_purchase_id: PURCHASE_ID,
  product_id: PRODUCT_ID,
  product_name_snapshot: 'Mango 87',
  product_sku_snapshot: 'SKU-87',
  quantity,
  unit_buying_price: '100.00',
  product: { id: PRODUCT_ID, tracking_method },
});

const actor = {
  id: ACTOR_ID,
  full_name: 'Branch Manager',
  role: UserRole.MANAGER,
  branch_id: BRANCH_ID,
};

const detailsRecord = (savedItem = item()) => ({
  id: '90000000-0000-4000-8000-000000000001',
  return_number: 'SR-ABCD1234',
  stock_purchase_id: PURCHASE_ID,
  purchase,
  reason_code: SupplierReturnReason.DAMAGED,
  note: null,
  created_by: { id: ACTOR_ID, full_name: 'Branch Manager' },
  created_at: new Date('2026-11-26T10:00:00.000Z'),
  lines: [
    {
      id: '90000000-0000-4000-8000-000000000002',
      stock_purchase_item_id: ITEM_ID,
      quantity: 2,
      unit_cost_snapshot: '100.00',
      purchase_item: savedItem,
      units: [],
    },
  ],
});

const makeService = (options?: {
  item?: ReturnType<typeof item>;
  existingTotals?: Array<Record<string, unknown>>;
  originUnits?: Array<Record<string, unknown>>;
  stock?: Partial<Stock>;
  recorded?: SupplierReturn | null;
  detail?: ReturnType<typeof detailsRecord>;
}) => {
  const selectedItem = options?.item ?? item();
  const managerQueryBuilder = {
    setLock: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    orderBy: jest.fn().mockReturnThis(),
    getMany: jest.fn().mockResolvedValue([selectedItem]),
  };
  const manager = {
    findOne: jest.fn((entity: unknown) =>
      Promise.resolve(
        entity === SupplierReturn ? (options?.recorded ?? null) : purchase,
      ),
    ),
    find: jest.fn((entity: unknown) => {
      if (entity === StockPurchaseItem) return Promise.resolve([selectedItem]);
      if (entity === Product)
        return Promise.resolve([
          {
            id: PRODUCT_ID,
            tracking_method: selectedItem.product.tracking_method,
          },
        ]);
      if (entity === Stock)
        return Promise.resolve([
          {
            id: 'stock-1',
            product_id: PRODUCT_ID,
            branch_id: BRANCH_ID,
            quantity: 10,
            manage_stock: true,
            ...options?.stock,
          },
        ]);
      return Promise.resolve([]);
    }),
    createQueryBuilder: jest.fn(() => managerQueryBuilder),
    query: jest.fn((sql: string) => {
      if (sql.includes('returned_quantity'))
        return Promise.resolve(options?.existingTotals ?? []);
      if (sql.includes('stock_movements'))
        return Promise.resolve(options?.originUnits ?? []);
      return Promise.resolve([]);
    }),
    insert: jest.fn().mockResolvedValue({ identifiers: [] }),
    create: jest.fn((_entity: unknown, value: unknown) => value),
    save: jest.fn((value: Record<string, unknown>) => ({
      ...value,
      id: 'line-1',
    })),
    update: jest.fn().mockResolvedValue({ affected: 1 }),
    getRepository: jest.fn(() => ({ save: jest.fn().mockResolvedValue({}) })),
  };
  const dataSource = {
    manager,
    transaction: jest.fn((callback: (em: EntityManager) => unknown) =>
      callback(manager as unknown as EntityManager),
    ),
  };
  const repoQueryBuilder = {
    innerJoinAndSelect: jest.fn().mockReturnThis(),
    leftJoinAndSelect: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    andWhere: jest.fn().mockReturnThis(),
    orderBy: jest.fn().mockReturnThis(),
    addOrderBy: jest.fn().mockReturnThis(),
    skip: jest.fn().mockReturnThis(),
    take: jest.fn().mockReturnThis(),
    getManyAndCount: jest.fn().mockResolvedValue([[], 0]),
    getOne: jest
      .fn()
      .mockResolvedValue(options?.detail ?? detailsRecord(selectedItem)),
  };
  const repository = {
    createQueryBuilder: jest.fn(() => repoQueryBuilder),
  };
  const stockService = {
    applySupplierReturn: jest.fn().mockResolvedValue(undefined),
  };
  const productUnitsService = {
    markSupplierReturned: jest
      .fn()
      .mockImplementation(
        (_em, id: string) =>
          options?.originUnits?.find((unit) => unit.product_unit_id === id)
            ?.status ?? ProductUnitStatus.IN_STOCK,
      ),
  };
  const service = new SupplierReturnsService(
    repository as never,
    dataSource as never,
    stockService as never,
    productUnitsService as never,
  );
  return {
    service,
    manager,
    dataSource,
    managerQueryBuilder,
    repoQueryBuilder,
    stockService,
    productUnitsService,
  };
};

const createDto = (overrides: Record<string, unknown> = {}) => ({
  client_request_id: REQUEST_ID,
  stock_purchase_id: PURCHASE_ID,
  reason_code: SupplierReturnReason.DAMAGED,
  items: [
    {
      stock_purchase_item_id: ITEM_ID,
      quantity: 2,
      pooled_quantity: 2,
      product_unit_ids: [],
    },
  ],
  ...overrides,
});

describe('SupplierReturnsService', () => {
  beforeEach(() => jest.clearAllMocks());

  it('writes a quantity return through the existing stock and movement service', async () => {
    const { service, stockService, manager, managerQueryBuilder } =
      makeService();

    const result = await service.create(createDto(), actor, '127.0.0.1');

    expect(result.created).toBe(true);
    expect(lockInventoryRows).toHaveBeenCalledWith(manager, {
      stock: [{ productId: PRODUCT_ID, branchId: BRANCH_ID }],
      unitIds: [],
    });
    expect(managerQueryBuilder.setLock).toHaveBeenCalledWith(
      'pessimistic_write',
    );
    expect(stockService.applySupplierReturn).toHaveBeenCalledWith(
      manager,
      PRODUCT_ID,
      BRANCH_ID,
      -2,
      expect.objectContaining({
        type: StockMovementType.SUPPLIER_RETURN,
        referenceType: StockMovementReferenceType.SUPPLIER_RETURN,
        referenceId: 'line-1',
        createdById: ACTOR_ID,
      }),
    );
    expect(manager.getRepository).toHaveBeenCalled();
  });

  it('executes the grouped six-field search predicate before pagination and combines all filters', async () => {
    const { service, repoQueryBuilder } = makeService();
    repoQueryBuilder.getManyAndCount.mockResolvedValue([[detailsRecord()], 1]);

    const result = await service.findAll(
      {
        page: 2,
        limit: 1,
        search: '  SP-1001  ',
        reasonCode: SupplierReturnReason.DAMAGED,
        branchId: BRANCH_ID,
        purchaseId: PURCHASE_ID,
        supplierId: SUPPLIER_ID,
        startDate: '2026-11-01',
        endDate: '2026-11-30',
      },
      actor,
    );

    expect(result.data[0].returned_quantity).toBe(2);
    expect(repoQueryBuilder.andWhere).toHaveBeenCalledWith(
      expect.stringContaining('supplierReturn.reason_code'),
      { reasonCode: SupplierReturnReason.DAMAGED },
    );
    const searchBracket = repoQueryBuilder.andWhere.mock.calls.find(
      ([condition]) => typeof condition === 'object',
    )?.[0] as {
      whereFactory: (queryBuilder: {
        where: (...args: unknown[]) => unknown;
        orWhere: (...args: unknown[]) => unknown;
      }) => void;
    };
    expect(searchBracket).toBeDefined();
    const searchWhere = {
      where: jest.fn().mockReturnThis(),
      orWhere: jest.fn().mockReturnThis(),
    };
    searchBracket.whereFactory(searchWhere);
    expect(searchWhere.where).toHaveBeenCalledWith(
      'supplierReturn.return_number ILIKE :search',
      { search: '%SP-1001%' },
    );
    expect(searchWhere.orWhere).toHaveBeenNthCalledWith(
      1,
      'CAST(supplierReturn.stock_purchase_id AS TEXT) ILIKE :search',
      { search: '%SP-1001%' },
    );
    expect(searchWhere.orWhere).toHaveBeenNthCalledWith(
      2,
      'purchase.purchase_number ILIKE :search',
      { search: '%SP-1001%' },
    );
    expect(searchWhere.orWhere).toHaveBeenNthCalledWith(
      3,
      'supplier.name ILIKE :search',
      { search: '%SP-1001%' },
    );
    expect(searchWhere.orWhere).toHaveBeenNthCalledWith(
      4,
      'branch.name ILIKE :search',
      { search: '%SP-1001%' },
    );
    expect(searchWhere.orWhere).toHaveBeenNthCalledWith(
      5,
      'creator.full_name ILIKE :search',
      { search: '%SP-1001%' },
    );
    expect(repoQueryBuilder.andWhere).toHaveBeenCalledWith(
      'purchase.branch_id = :branchId',
      { branchId: BRANCH_ID },
    );
    expect(repoQueryBuilder.andWhere).toHaveBeenCalledWith(
      'purchase.id = :purchaseId',
      { purchaseId: PURCHASE_ID },
    );
    expect(repoQueryBuilder.andWhere).toHaveBeenCalledWith(
      'purchase.supplier_id = :supplierId',
      { supplierId: SUPPLIER_ID },
    );
    expect(repoQueryBuilder.andWhere).toHaveBeenCalledWith(
      expect.stringContaining('supplierReturn.created_at'),
      { startDate: '2026-11-01' },
    );
    expect(repoQueryBuilder.andWhere).toHaveBeenCalledWith(
      expect.stringContaining('supplierReturn.created_at'),
      { endDate: '2026-11-30' },
    );
    expect(repoQueryBuilder.andWhere.mock.invocationCallOrder[0]).toBeLessThan(
      repoQueryBuilder.skip.mock.invocationCallOrder[0],
    );
    expect(repoQueryBuilder.skip).toHaveBeenCalledWith(1);
    expect(repoQueryBuilder.take).toHaveBeenCalledWith(1);
    expect(repoQueryBuilder.orderBy).toHaveBeenCalledWith(
      'supplierReturn.created_at',
      'DESC',
    );
  });

  it('does not add a predicate for a whitespace-only search', async () => {
    const { service, repoQueryBuilder } = makeService();
    await service.findAll(
      { page: 1, limit: 20, search: '   ' },
      { ...actor, role: UserRole.ADMIN, branch_id: null },
    );
    expect(repoQueryBuilder.andWhere).not.toHaveBeenCalled();
  });

  it('rejects a purchase item from a different purchase inside the transaction', async () => {
    const { service, manager } = makeService({
      item: { ...item(), stock_purchase_id: 'different-purchase' },
    });

    await expect(service.create(createDto(), actor)).rejects.toMatchObject({
      response: { code: 'PURCHASE_ITEM_MISMATCH' },
    });
    expect(manager.insert).not.toHaveBeenCalled();
    expect(lockInventoryRows).not.toHaveBeenCalled();
  });

  it('enforces cumulative return limits after acquiring the purchase-item lock', async () => {
    const { service, stockService, managerQueryBuilder } = makeService({
      existingTotals: [
        {
          stock_purchase_item_id: ITEM_ID,
          returned_quantity: 4,
          pooled_quantity: 4,
        },
      ],
    });

    await expect(service.create(createDto(), actor)).rejects.toMatchObject({
      response: { code: 'SUPPLIER_RETURN_QUANTITY_EXCEEDED' },
    });
    expect(managerQueryBuilder.setLock).toHaveBeenCalledWith(
      'pessimistic_write',
    );
    expect(stockService.applySupplierReturn).not.toHaveBeenCalled();
  });

  it('splits a mixed serial return into pooled and identified stock movements', async () => {
    const serialItem = item(TrackingMethod.SERIAL_NUMBER, 2);
    const { service, stockService, productUnitsService } = makeService({
      item: serialItem,
      originUnits: [
        {
          stock_purchase_item_id: ITEM_ID,
          product_unit_id: UNIT_ID,
          product_id: PRODUCT_ID,
          branch_id: BRANCH_ID,
          imei_number: null,
          serial_number: 'SERIAL-1',
          status: ProductUnitStatus.IN_STOCK,
          already_returned: false,
        },
      ],
    });

    const dto = createDto({
      items: [
        {
          stock_purchase_item_id: ITEM_ID,
          quantity: 2,
          pooled_quantity: 1,
          product_unit_ids: [UNIT_ID],
        },
      ],
    });
    await service.create(dto, actor);

    expect(productUnitsService.markSupplierReturned).toHaveBeenCalledWith(
      expect.anything(),
      UNIT_ID,
    );
    expect(
      stockService.applySupplierReturn.mock.calls.map((call) => call[3]),
    ).toEqual([-1, -1]);
    expect(stockService.applySupplierReturn.mock.calls[1][4]).toMatchObject({
      referenceId: 'line-1',
      unit: {
        id: UNIT_ID,
        from: ProductUnitStatus.IN_STOCK,
        to: ProductUnitStatus.SUPPLIER_RETURNED,
      },
    });
  });

  it('records an INSPECTION unit transition with zero stock delta', async () => {
    const { service, stockService } = makeService({
      item: item(TrackingMethod.IMEI, 1),
      originUnits: [
        {
          stock_purchase_item_id: ITEM_ID,
          product_unit_id: UNIT_ID,
          product_id: PRODUCT_ID,
          branch_id: BRANCH_ID,
          imei_number: '356938035643810',
          serial_number: null,
          status: ProductUnitStatus.INSPECTION,
          already_returned: false,
        },
      ],
    });

    await service.create(
      createDto({
        items: [
          {
            stock_purchase_item_id: ITEM_ID,
            quantity: 1,
            pooled_quantity: 0,
            product_unit_ids: [UNIT_ID],
          },
        ],
      }),
      actor,
    );

    expect(stockService.applySupplierReturn).toHaveBeenCalledWith(
      expect.anything(),
      PRODUCT_ID,
      BRANCH_ID,
      0,
      expect.objectContaining({
        unit: {
          id: UNIT_ID,
          from: ProductUnitStatus.INSPECTION,
          to: ProductUnitStatus.SUPPLIER_RETURNED,
        },
      }),
    );
  });

  it('rejects an IMEI return that attempts to use pooled quantity', async () => {
    const { service, stockService } = makeService({
      item: item(TrackingMethod.IMEI, 1),
    });

    await expect(
      service.create(
        createDto({
          items: [
            {
              stock_purchase_item_id: ITEM_ID,
              quantity: 1,
              pooled_quantity: 1,
              product_unit_ids: [],
            },
          ],
        }),
        actor,
      ),
    ).rejects.toThrow(
      'IMEI returns require one identified unit per returned unit.',
    );
    expect(stockService.applySupplierReturn).not.toHaveBeenCalled();
  });

  it('replays a same-actor request only when the normalized hash matches', async () => {
    const hash = createHash('sha256')
      .update(
        JSON.stringify({
          client_request_id: REQUEST_ID,
          stock_purchase_id: PURCHASE_ID,
          reason_code: SupplierReturnReason.DAMAGED,
          note: null,
          items: [
            {
              stock_purchase_item_id: ITEM_ID,
              quantity: 2,
              pooled_quantity: 2,
              product_unit_ids: [],
            },
          ],
        }),
      )
      .digest('hex');
    const recorded = {
      id: 'recorded-return',
      created_by_id: ACTOR_ID,
      request_hash: hash,
    } as never;
    const replaySetup = makeService({ recorded, detail: detailsRecord() });

    const result = await replaySetup.service.create(createDto(), actor);

    expect(result.created).toBe(false);
    expect(replaySetup.dataSource.transaction).not.toHaveBeenCalled();
  });

  it('conflicts when another actor reuses a client request ID', async () => {
    const requestHash = createHash('sha256')
      .update(
        JSON.stringify({
          client_request_id: REQUEST_ID,
          stock_purchase_id: PURCHASE_ID,
          reason_code: SupplierReturnReason.DAMAGED,
          note: null,
          items: [
            {
              stock_purchase_item_id: ITEM_ID,
              quantity: 2,
              pooled_quantity: 2,
              product_unit_ids: [],
            },
          ],
        }),
      )
      .digest('hex');
    const other = makeService({
      recorded: {
        id: 'recorded-return',
        created_by_id: 'another-actor',
        request_hash: requestHash,
      } as never,
    });

    await expect(
      other.service.create(createDto(), actor),
    ).rejects.toMatchObject({
      response: { code: 'CLIENT_REQUEST_ID_CONFLICT' },
    });
    expect(other.dataSource.transaction).not.toHaveBeenCalled();
  });

  it('rejects a unit whose origin movement does not match the purchase item', async () => {
    const { service, stockService } = makeService({
      item: item(TrackingMethod.SERIAL_NUMBER, 1),
      originUnits: [
        {
          stock_purchase_item_id: 'different-item',
          product_unit_id: UNIT_ID,
          product_id: PRODUCT_ID,
          branch_id: BRANCH_ID,
          imei_number: '356938035643810',
          serial_number: null,
          status: ProductUnitStatus.IN_STOCK,
          already_returned: false,
        },
      ],
    });

    await expect(
      service.create(
        createDto({
          items: [
            {
              stock_purchase_item_id: ITEM_ID,
              quantity: 1,
              pooled_quantity: 0,
              product_unit_ids: [UNIT_ID],
            },
          ],
        }) as never,
        actor,
      ),
    ).rejects.toMatchObject({
      response: { code: 'SUPPLIER_RETURN_UNIT_PURCHASE_MISMATCH' },
    });
    expect(stockService.applySupplierReturn).not.toHaveBeenCalled();
  });

  it('rejects a disabled stock row before changing inventory', async () => {
    const { service, stockService } = makeService({
      stock: { manage_stock: false },
    });

    await expect(service.create(createDto(), actor)).rejects.toMatchObject({
      response: { code: 'STOCK_TRACKING_DISABLED' },
    });
    expect(stockService.applySupplierReturn).not.toHaveBeenCalled();
  });
});
