import { IsOptional, IsString, MaxLength } from 'class-validator';

export class RecountStockReconciliationDto {
  @IsOptional() @IsString() @MaxLength(500) note?: string;
}
