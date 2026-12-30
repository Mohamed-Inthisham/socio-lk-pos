import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { StockOverviewQueryDto } from './stock-overview-query.dto';
import { StockStatus } from '../enums/stock-status.enum';
import { TrackingMethod } from '../../products/enums/tracking-method.enum';

const parse = (query: Record<string, unknown>) => {
  const dto = plainToInstance(StockOverviewQueryDto, query);
  return { dto, errors: validateSync(dto).map((error) => error.property) };
};

describe('StockOverviewQueryDto', () => {
  it('needs nothing', () => {
    expect(parse({}).errors).toEqual([]);
  });

  it.each([
    ['true', true],
    ['false', false],
  ])('reads includeInactive=%s as a boolean', (value, expected) => {
    const { dto, errors } = parse({ includeInactive: value });

    expect(errors).toEqual([]);
    expect(dto.includeInactive).toBe(expected);
  });

  it('refuses any other includeInactive', () => {
    expect(parse({ includeInactive: 'yes' }).errors).toContain(
      'includeInactive',
    );
  });

  it.each(Object.values(StockStatus))(
    'accepts stockStatus %s',
    (stockStatus) => {
      expect(parse({ stockStatus }).errors).toEqual([]);
    },
  );

  it('refuses an unknown stockStatus', () => {
    expect(parse({ stockStatus: 'SOLD' }).errors).toContain('stockStatus');
  });

  it('refuses a branchId that is not a UUID', () => {
    expect(parse({ branchId: 'main' }).errors).toContain('branchId');
  });

  it('accepts the report catalog and tracking filters', () => {
    const { errors, dto } = parse({
      brandId: '11111111-1111-4111-8111-111111111111',
      categoryId: '22222222-2222-4222-8222-222222222222',
      trackingMethod: TrackingMethod.SERIAL_NUMBER,
    });

    expect(errors).toEqual([]);
    expect(dto.trackingMethod).toBe(TrackingMethod.SERIAL_NUMBER);
  });

  it('refuses invalid report catalog and tracking filters', () => {
    const { errors } = parse({
      brandId: 'brand',
      categoryId: 'category',
      trackingMethod: 'UNKNOWN',
    });

    expect(errors).toEqual(
      expect.arrayContaining(['brandId', 'categoryId', 'trackingMethod']),
    );
  });

  it('trims the search, and ignores an empty one', () => {
    expect(parse({ search: '  iphone  ' }).dto.search).toBe('iphone');

    const { dto, errors } = parse({ search: '   ' });
    expect(errors).toEqual([]);
    expect(dto.search).toBeUndefined();
  });

  it.each([
    ['one character', 'a'],
    ['over 100 characters', 'a'.repeat(101)],
  ])('refuses a search of %s', (_, search) => {
    expect(parse({ search }).errors).toContain('search');
  });

  it('refuses a limit over 200', () => {
    expect(parse({ limit: '201' }).errors).toContain('limit');
  });
});
