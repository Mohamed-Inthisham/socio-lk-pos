import 'reflect-metadata';
import { ProductUnitStatus } from '../../product-units/enums/product-unit-status.enum';
import { TrackingMethod } from '../../products/enums/tracking-method.enum';
import { UserRole } from '../../users/enums/user-role.enum';
import { SupplierReturn } from '../entities/supplier-return.entity';
import { SupplierReturnsService } from '../supplier-returns.service';

const service = new SupplierReturnsService(
  {} as never,
  {} as never,
  {} as never,
  {} as never,
);

const sensitiveReturn = {
  id: 'return-1',
  return_number: 'SR-12345678',
  stock_purchase_id: 'purchase-1',
  reason_code: 'DAMAGED',
  note: 'Broken box',
  request_hash: 'private-hash',
  created_at: new Date('2026-11-26T10:00:00.000Z'),
  created_by: { id: 'user-1', full_name: 'Manager' },
  purchase: {
    id: 'purchase-1',
    purchase_number: 'SP-123',
    total_amount: '12345.00',
    supplier: { id: 'supplier-1', name: 'Supplier' },
    branch: { id: 'branch-1', name: 'Main' },
    payments: [{ amount: '5000.00' }],
  },
  lines: [
    {
      id: 'line-1',
      stock_purchase_item_id: 'item-1',
      quantity: 2,
      unit_cost_snapshot: '100.00',
      purchase_item: {
        id: 'item-1',
        product_id: 'product-1',
        product_name_snapshot: 'Mango 87',
        product_sku_snapshot: 'SKU-87',
        unit_buying_price: '100.00',
        line_total: '200.00',
        product: {
          id: 'product-1',
          name: 'Mango 87',
          sku: 'SKU-87',
          tracking_method: TrackingMethod.SERIAL_NUMBER,
          buying_price: '100.00',
        },
      },
      units: [
        {
          product_unit_id: 'unit-1',
          product_unit: {
            id: 'unit-1',
            imei_number: null,
            serial_number: 'SERIAL-1',
            status: ProductUnitStatus.SUPPLIER_RETURNED,
            buying_price: '100.00',
          },
        },
      ],
    },
  ],
} as unknown as SupplierReturn;

const mapResponse = (role: UserRole) =>
  (
    service as unknown as {
      toResponse(record: SupplierReturn, role: UserRole): unknown;
    }
  ).toResponse(sensitiveReturn, role);

const mapSummary = (lines: Array<{ quantity: number; units?: unknown[] }>) =>
  (
    service as unknown as {
      toSummary(record: SupplierReturn): unknown;
    }
  ).toSummary({ ...sensitiveReturn, lines } as unknown as SupplierReturn) as {
    returned_quantity: number;
  };

describe('Supplier Returns role-safe response mapping', () => {
  it.each([
    ['one identified serial unit', [{ quantity: 1, units: [{ id: 'unit-1' }] }], 1],
    ['multiple identified units', [{ quantity: 2, units: [{ id: 'unit-1' }, { id: 'unit-2' }] }], 2],
    ['unidentified quantity', [{ quantity: 3, units: [] }], 3],
    ['mixed identified and unidentified quantity', [{ quantity: 3, units: [{ id: 'unit-1' }] }], 3],
    ['multiple lines', [{ quantity: 1 }, { quantity: 4 }], 5],
    ['no lines', [], 0],
  ])('summary reports %s by summing line quantities', (_label, lines, expected) => {
    expect(mapSummary(lines as Array<{ quantity: number; units?: unknown[] }>).returned_quantity).toBe(expected);
  });

  it.each([UserRole.ADMIN, UserRole.MANAGER])(
    '%s receives the authorized return cost snapshot without nested purchase costs',
    (role) => {
      const json = JSON.stringify(mapResponse(role));

      expect(json).toContain('unit_cost_snapshot');
      expect(json).toContain('line_cost_total');
      expect(json).not.toContain('total_amount');
      expect(json).not.toContain('unit_buying_price');
      expect(json).not.toContain('line_total');
      expect(json).not.toContain('buying_price');
      expect(json).not.toContain('request_hash');
      expect(json).not.toContain('private-hash');
    },
  );

  it('Cashier JSON omits all cost fields and nested cost-bearing entities', () => {
    const json = JSON.stringify(mapResponse(UserRole.CASHIER));

    for (const field of [
      'unit_cost_snapshot',
      'line_cost_total',
      'total_amount',
      'unit_buying_price',
      'line_total',
      'buying_price',
      'request_hash',
    ]) {
      expect(json).not.toContain(field);
    }
    for (const value of [
      '12345.00',
      '5000.00',
      '100.00',
      '200.00',
      'private-hash',
    ]) {
      expect(json).not.toContain(value);
    }
    expect(json).toContain('Mango 87');
    expect(json).toContain('SERIAL-1');
  });
});
