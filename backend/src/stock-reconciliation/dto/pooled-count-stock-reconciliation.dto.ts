import { IsInt, IsOptional, IsString, MaxLength, Min } from 'class-validator';

export class PooledCountStockReconciliationDto {
  @IsInt() @Min(0) pooled_counted_quantity!: number;
  @IsOptional() @IsString() @MaxLength(500) note?: string;
}
