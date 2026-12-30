import { validate } from 'class-validator';
import { CountStockReconciliationDto } from './count-stock-reconciliation.dto';
import { PooledCountStockReconciliationDto } from './pooled-count-stock-reconciliation.dto';
import { AcknowledgeDiscrepancyDto } from './acknowledge-discrepancy.dto';

describe('Stock reconciliation DTO rules', () => {
  it('rejects negative quantity counts', async () => {
    const dto = Object.assign(new CountStockReconciliationDto(), { counted_quantity: -1 });
    await expect(validate(dto)).resolves.not.toHaveLength(0);
  });

  it('rejects negative pooled serial counts', async () => {
    const dto = Object.assign(new PooledCountStockReconciliationDto(), { pooled_counted_quantity: -1 });
    await expect(validate(dto)).resolves.not.toHaveLength(0);
  });

  it('requires a meaningful discrepancy acknowledgement reason', async () => {
    const dto = Object.assign(new AcknowledgeDiscrepancyDto(), { reason: 'x' });
    await expect(validate(dto)).resolves.not.toHaveLength(0);
  });
});
