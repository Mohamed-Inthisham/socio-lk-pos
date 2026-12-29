import { HttpStatus } from '@nestjs/common';
import { ROLES_KEY } from '../auth/decorators/roles.decorator';
import { UserRole } from '../users/enums/user-role.enum';
import { SupplierReturnsController } from './supplier-returns.controller';
import { SupplierReturnsPurchasesController } from './supplier-returns-purchases.controller';

describe('Supplier Returns controller permissions and status codes', () => {
  const roles = (controller: object, method: string): UserRole[] =>
    Reflect.getMetadata(
      ROLES_KEY,
      (controller as Record<string, unknown>)[method],
    );

  it('allows only Admin and Manager to create returns', () => {
    expect(roles(SupplierReturnsController.prototype, 'create')).toEqual([
      UserRole.ADMIN,
      UserRole.MANAGER,
    ]);
  });

  it('allows Cashier read-only access to list and detail routes', () => {
    expect(roles(SupplierReturnsController.prototype, 'findAll')).toContain(
      UserRole.CASHIER,
    );
    expect(roles(SupplierReturnsController.prototype, 'findOne')).toContain(
      UserRole.CASHIER,
    );
  });

  it('restricts returnable purchase items to Admin and Manager', () => {
    expect(
      roles(SupplierReturnsPurchasesController.prototype, 'returnableItems'),
    ).toEqual([UserRole.ADMIN, UserRole.MANAGER]);
  });

  it('allows Cashier to read purchase return history', () => {
    expect(
      roles(SupplierReturnsPurchasesController.prototype, 'history'),
    ).toContain(UserRole.CASHIER);
  });

  it('uses HTTP 200 for an accepted idempotent replay', async () => {
    const response = { status: jest.fn() };
    const controller = new SupplierReturnsController({
      create: jest.fn().mockResolvedValue({
        created: false,
        supplierReturn: { id: 'return-1' },
      }),
    } as never);

    const result = await controller.create(
      {} as never,
      { id: 'user-1' } as never,
      '127.0.0.1',
      response as never,
    );

    expect(response.status).toHaveBeenCalledWith(HttpStatus.OK);
    expect(result).toEqual({ id: 'return-1' });
  });
});
