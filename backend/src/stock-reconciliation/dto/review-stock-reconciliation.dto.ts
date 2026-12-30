import { IsOptional, IsString, MaxLength } from 'class-validator';

export class ReviewStockReconciliationDto {
  @IsOptional() @IsString() @MaxLength(2000) note?: string;
}
