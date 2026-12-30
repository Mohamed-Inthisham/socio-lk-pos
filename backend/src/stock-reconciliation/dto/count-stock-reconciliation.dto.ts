import { IsInt, IsOptional, IsString, MaxLength, Min } from 'class-validator';

export class CountStockReconciliationDto {
  @IsInt() @Min(0) counted_quantity!: number;
  @IsOptional() @IsString() @MaxLength(500) note?: string;
}
