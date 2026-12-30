import { ForbiddenException } from '@nestjs/common';
import { UserRole } from '../users/enums/user-role.enum';
import { StockReconciliationService } from './stock-reconciliation.service';

describe('Stock reconciliation authorization policy', () => {
  const service = new StockReconciliationService(null as never, null as never, null as never, null as never, null as never);

  it('rejects cashiers from reconciliation operations', () => {
    expect(() => (service as any).assertRole({ id: 'cashier', role: UserRole.CASHIER, branch_id: 'branch' })).toThrow(ForbiddenException);
  });

  it('rejects managers from another branch', () => {
    expect(() => (service as any).assertBranch({ id: 'manager', role: UserRole.MANAGER, branch_id: 'branch-a' }, 'branch-b')).toThrow(ForbiddenException);
  });
});
