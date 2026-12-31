import { BadRequestException, NotFoundException } from '@nestjs/common';
import { ROUTE_ARGS_METADATA } from '@nestjs/common/constants';
import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { StockController } from './stock.controller';
import { StockService } from './stock.service';
import { RolesGuard } from '../auth/guards/roles.guard';
import { ROLES_KEY } from '../auth/decorators/roles.decorator';
import { UserRole } from '../users/enums/user-role.enum';
import type { AuthenticatedUser } from '../auth/strategies/jwt.strategy';

/**
 * The stock reads are branch-scoped (Phase 2 P2-4,
 * common/utils/branch-scope): admins read any branch, managers and
 * cashiers only their own; another branchId is 403 WRONG_BRANCH, another
 * branch's row is the service's 404 (it is looked up with the staff
 * member's branch), and by-product gives staff only their branch's row.
 * GET /stock validates productId and branchId as UUIDs.
 */
describe('StockController: branch-scoped reads', () => {
  const admin = {
    id: 'admin-1',
    role: UserRole.ADMIN,
    branch_id: null,
  } as AuthenticatedUser;
  const manager = {
    id: 'manager-1',
    role: UserRole.MANAGER,
    branch_id: 'branch-a',
  } as AuthenticatedUser;
  const cashier = {
    id: 'cashier-1',
    role: UserRole.CASHIER,
    branch_id: 'branch-a',
  } as AuthenticatedUser;
  const rows = [{ id: 's1' }];

  const setup = () => {
    const service = {
      findAll: jest.fn().mockResolvedValue(rows),
      findOne: jest.fn().mockResolvedValue({ id: 's1' }),
      findByProduct: jest.fn().mockResolvedValue(rows),
      getOverview: jest.fn().mockResolvedValue({ data: [] }),
      getOverviewBreakdown: jest
        .fn()
        .mockResolvedValue({ category: [], brand: [] }),
      getMovementHistory: jest.fn().mockResolvedValue({ data: [], meta: {} }),
    };
    return {
      service,
      controller: new StockController(service as unknown as StockService),
    };
  };

  const wrongBranch: unknown = expect.objectContaining({
    response: {
      message: 'You can only access data for your own branch.',
      code: 'WRONG_BRANCH',
    },
    status: 403,
  });

  describe('PATCH /stock/:id', () => {
    it('remains restricted to admins', () => {
      const handler = Object.getOwnPropertyDescriptor(
        StockController.prototype,
        'update',
      )!.value as object;
      expect(Reflect.getMetadata(ROLES_KEY, handler)).toEqual([UserRole.ADMIN]);
    });
  });

  it('restricts POST /stock/:id/write-off to admins', () => {
    const handler = Object.getOwnPropertyDescriptor(
      StockController.prototype,
      'writeOff',
    )!.value as object;
    expect(Reflect.getMetadata(ROLES_KEY, handler)).toEqual([UserRole.ADMIN]);
  });

  describe('GET /stock', () => {
    it('lets an admin list every branch, or the one asked for', async () => {
      const { service, controller } = setup();

      await controller.findAll(admin, 'p1', undefined, true);
      await controller.findAll(admin, undefined, 'branch-b', undefined);

      expect(service.findAll).toHaveBeenNthCalledWith(1, {
        productId: 'p1',
        branchId: undefined,
        lowStockOnly: true,
      });
      expect(service.findAll).toHaveBeenNthCalledWith(2, {
        productId: undefined,
        branchId: 'branch-b',
        lowStockOnly: undefined,
      });
    });

    it.each([
      ['manager', manager],
      ['cashier', cashier],
    ])(
      'scopes a %s to their branch, left out or their own, keeping the other filters',
      async (_, user) => {
        const { service, controller } = setup();

        await expect(
          controller.findAll(user, 'p1', undefined, true),
        ).resolves.toBe(rows);
        await controller.findAll(user, 'p1', 'branch-a', true);

        for (const call of [1, 2]) {
          expect(service.findAll).toHaveBeenNthCalledWith(call, {
            productId: 'p1',
            branchId: 'branch-a',
            lowStockOnly: true,
          });
        }
      },
    );

    it.each([
      ['manager', manager],
      ['cashier', cashier],
    ])(
      'refuses a %s another branch with 403 WRONG_BRANCH, without querying',
      async (_, user) => {
        const { service, controller } = setup();

        await expect(
          controller.findAll(user, undefined, 'branch-b', undefined),
        ).rejects.toEqual(wrongBranch);
        expect(service.findAll).not.toHaveBeenCalled();
      },
    );

    it('validates productId and branchId as optional UUIDs (400 otherwise)', async () => {
      const args = Reflect.getMetadata(
        ROUTE_ARGS_METADATA,
        StockController,
        'findAll',
      ) as Record<string, { data?: string; pipes: unknown[] }>;
      const uuidPipeFor = (name: string) => {
        const arg = Object.values(args).find((a) => a.data === name);
        return arg!.pipes[0] as {
          transform: (value: unknown, meta: object) => Promise<unknown>;
        };
      };

      for (const name of ['productId', 'branchId']) {
        const pipe = uuidPipeFor(name);
        await expect(
          pipe.transform(undefined, { type: 'query', data: name }),
        ).resolves.toBeUndefined();
        await expect(
          pipe.transform('not-a-uuid', { type: 'query', data: name }),
        ).rejects.toThrow(BadRequestException);
      }
    });
  });

  describe('GET /stock/overview', () => {
    it('is open to admins and managers only', () => {
      const handler = Object.getOwnPropertyDescriptor(
        StockController.prototype,
        'overview',
      )!.value as object;

      expect(Reflect.getMetadata(ROLES_KEY, handler)).toEqual([
        UserRole.ADMIN,
        UserRole.MANAGER,
      ]);
    });

    it('is declared before :id, which would take "overview" for an id', () => {
      const handlers = Object.getOwnPropertyNames(StockController.prototype);

      expect(handlers.indexOf('overview')).toBeLessThan(
        handlers.indexOf('findOne'),
      );
    });

    it('gives an admin every branch, or the one asked for', async () => {
      const { service, controller } = setup();

      await controller.overview({ includeInactive: true }, admin);
      await controller.overview({ branchId: 'branch-b' }, admin);

      expect(service.getOverview).toHaveBeenNthCalledWith(1, {
        includeInactive: true,
        branchId: undefined,
      });
      expect(service.getOverview).toHaveBeenNthCalledWith(2, {
        branchId: 'branch-b',
      });
    });

    it('scopes a manager to their branch, left out or their own', async () => {
      const { service, controller } = setup();

      await controller.overview({ search: 'iphone' }, manager);
      await controller.overview({ branchId: 'branch-a' }, manager);

      expect(service.getOverview).toHaveBeenNthCalledWith(1, {
        search: 'iphone',
        branchId: 'branch-a',
      });
      expect(service.getOverview).toHaveBeenNthCalledWith(2, {
        branchId: 'branch-a',
      });
    });

    it('passes report filters to the existing overview service', async () => {
      const { service, controller } = setup();
      await controller.overview(
        {
          brandId: '11111111-1111-4111-8111-111111111111',
          categoryId: '22222222-2222-4222-8222-222222222222',
          trackingMethod: 'SERIAL_NUMBER',
        },
        admin,
      );

      expect(service.getOverview).toHaveBeenCalledWith({
        brandId: '11111111-1111-4111-8111-111111111111',
        categoryId: '22222222-2222-4222-8222-222222222222',
        trackingMethod: 'SERIAL_NUMBER',
        branchId: undefined,
      });
    });

    it('refuses a manager another branch with 403 WRONG_BRANCH, without querying', async () => {
      const { service, controller } = setup();

      await expect(
        controller.overview({ branchId: 'branch-b' }, manager),
      ).rejects.toEqual(wrongBranch);
      expect(service.getOverview).not.toHaveBeenCalled();
    });
  });

  describe('GET /stock/overview/breakdown', () => {
    it('is open to admins and managers only', () => {
      const handler = Object.getOwnPropertyDescriptor(
        StockController.prototype,
        'overviewBreakdown',
      )!.value as object;
      expect(Reflect.getMetadata(ROLES_KEY, handler)).toEqual([
        UserRole.ADMIN,
        UserRole.MANAGER,
      ]);
    });

    it('passes supported filters and scopes a manager to the assigned branch', async () => {
      const { service, controller } = setup();
      await controller.overviewBreakdown(
        {
          branchId: 'branch-a',
          search: 'phone',
          brandId: 'brand-1',
          categoryId: 'category-1',
          trackingMethod: 'IMEI',
          stockStatus: 'OUT_OF_STOCK',
        },
        manager,
      );
      expect(service.getOverviewBreakdown).toHaveBeenCalledWith({
        branchId: 'branch-a',
        search: 'phone',
        brandId: 'brand-1',
        categoryId: 'category-1',
        trackingMethod: 'IMEI',
        stockStatus: 'OUT_OF_STOCK',
      });
    });

    it('rejects a cashier through the existing RolesGuard', () => {
      const handler = Object.getOwnPropertyDescriptor(
        StockController.prototype,
        'overviewBreakdown',
      )!.value as object;
      const context = {
        getHandler: () => handler,
        getClass: () => StockController,
        switchToHttp: () => ({ getRequest: () => ({ user: cashier }) }),
      } as unknown as ExecutionContext;

      expect(() =>
        new RolesGuard(new Reflector()).canActivate(context),
      ).toThrow(ForbiddenException);
    });

    it('lets an admin select one branch or all branches', async () => {
      const { service, controller } = setup();

      await controller.overviewBreakdown({ branchId: 'branch-b' }, admin);
      await controller.overviewBreakdown({}, admin);

      expect(service.getOverviewBreakdown).toHaveBeenNthCalledWith(1, {
        branchId: 'branch-b',
      });
      expect(service.getOverviewBreakdown).toHaveBeenNthCalledWith(2, {
        branchId: undefined,
      });
    });

    it('refuses a manager another branch without querying', async () => {
      const { service, controller } = setup();
      await expect(
        controller.overviewBreakdown({ branchId: 'branch-b' }, manager),
      ).rejects.toEqual(wrongBranch);
      expect(service.getOverviewBreakdown).not.toHaveBeenCalled();
    });
  });

  describe('GET /stock/movements', () => {
    const handler = Object.getOwnPropertyDescriptor(
      StockController.prototype,
      'movementHistory',
    )!.value as object;

    it('is restricted to admins and managers and remains authenticated', () => {
      expect(Reflect.getMetadata(ROLES_KEY, handler)).toEqual([
        UserRole.ADMIN,
        UserRole.MANAGER,
      ]);
      // No @Public metadata: the app-wide JwtAuthGuard protects this route.
      expect(Reflect.getMetadata('isPublic', handler)).toBeUndefined();
    });

    it('allows admins to query any branch or all branches', async () => {
      const { service, controller } = setup();
      await controller.movementHistory({ branchId: 'branch-b' }, admin);
      await controller.movementHistory({}, admin);
      expect(service.getMovementHistory).toHaveBeenNthCalledWith(1, {
        branchId: 'branch-b',
      });
      expect(service.getMovementHistory).toHaveBeenNthCalledWith(2, {
        branchId: undefined,
      });
    });

    it('scopes managers to their branch and refuses another branch before querying', async () => {
      const { service, controller } = setup();
      await controller.movementHistory({ movementType: 'SALE' }, manager);
      expect(service.getMovementHistory).toHaveBeenCalledWith({
        movementType: 'SALE',
        branchId: 'branch-a',
      });
      await expect(
        controller.movementHistory({ branchId: 'branch-b' }, manager),
      ).rejects.toEqual(wrongBranch);
      expect(service.getMovementHistory).toHaveBeenCalledTimes(1);
    });

    it('does not grant cashiers access', () => {
      expect(Reflect.getMetadata(ROLES_KEY, handler)).not.toContain(
        UserRole.CASHIER,
      );
    });
  });

  describe('GET /stock/:id', () => {
    it('looks up an admin’s row at any branch', async () => {
      const { service, controller } = setup();

      await controller.findOne('s1', admin);

      expect(service.findOne).toHaveBeenCalledWith('s1', {
        branchId: undefined,
      });
    });

    it.each([
      ['manager', manager],
      ['cashier', cashier],
    ])('looks up a %s’s row at their own branch only', async (_, user) => {
      const { service, controller } = setup();

      await controller.findOne('s1', user);

      expect(service.findOne).toHaveBeenCalledWith('s1', {
        branchId: 'branch-a',
      });
    });

    it('passes the service’s 404 (another branch’s row) through unchanged', async () => {
      const { service, controller } = setup();
      const notFound = new NotFoundException('Stock row not found');
      service.findOne.mockRejectedValue(notFound);

      await expect(controller.findOne('s1', cashier)).rejects.toBe(notFound);
    });
  });

  describe('GET /stock/by-product/:productId', () => {
    it('gives an admin every branch’s row', async () => {
      const { service, controller } = setup();

      await expect(controller.findByProduct('p1', admin)).resolves.toBe(rows);

      expect(service.findByProduct).toHaveBeenCalledWith('p1', undefined);
    });

    it.each([
      ['manager', manager],
      ['cashier', cashier],
    ])('gives a %s only their own branch’s row', async (_, user) => {
      const { service, controller } = setup();

      await controller.findByProduct('p1', user);

      expect(service.findByProduct).toHaveBeenCalledWith('p1', 'branch-a');
    });
  });
});
