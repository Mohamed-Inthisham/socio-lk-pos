import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { ListSupplierReturnsQueryDto } from './list-supplier-returns-query.dto';

describe('ListSupplierReturnsQueryDto', () => {
  it('accepts a search term up to 100 characters and rejects longer values', async () => {
    const valid = await validate(
      plainToInstance(ListSupplierReturnsQueryDto, { search: 'a'.repeat(100) }),
    );
    const invalid = await validate(
      plainToInstance(ListSupplierReturnsQueryDto, { search: 'a'.repeat(101) }),
    );

    expect(valid).toHaveLength(0);
    expect(invalid.some((error) => error.property === 'search')).toBe(true);
  });
});
