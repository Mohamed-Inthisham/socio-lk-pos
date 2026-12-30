import { IsArray, IsEnum, IsOptional, IsString, IsUUID, MaxLength, ValidateIf } from 'class-validator';
import { StockReconciliationScope } from '../enums/stock-reconciliation-scope.enum';

export class CreateStockReconciliationDto {
  @IsUUID() branch_id!: string;
  @IsEnum(StockReconciliationScope) scope_type!: StockReconciliationScope;
  @ValidateIf((o) => o.scope_type === StockReconciliationScope.SELECTED)
  @IsArray() @IsUUID('4', { each: true }) product_ids?: string[];
  @IsOptional() @IsString() @MaxLength(100) client_request_id?: string;
  @IsOptional() @IsString() @MaxLength(1000) notes?: string;
}
