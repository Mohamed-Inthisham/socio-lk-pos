import { ProductUnitStatus } from '../../product-units/enums/product-unit-status.enum';
import { TrackingMethod } from '../../products/enums/tracking-method.enum';
import { SupplierReturnReason } from '../enums/supplier-return-reason.enum';

export class SupplierReturnPurchaseSummaryDto {
  id!: string;
  purchase_number!: string;
  supplier!: { id: string; name: string };
  branch!: { id: string; name: string };
}

export class SupplierReturnUnitDto {
  id!: string;
  imei_number!: string | null;
  serial_number!: string | null;
  status!: ProductUnitStatus;
}

export class SupplierReturnProductDto {
  id!: string;
  name!: string;
  sku!: string;
  tracking_method!: TrackingMethod;
}

export class SupplierReturnLineCashierDto {
  id!: string;
  stock_purchase_item_id!: string;
  product!: SupplierReturnProductDto;
  quantity!: number;
  pooled_quantity!: number;
  units!: SupplierReturnUnitDto[];
}

export class SupplierReturnLineCostDto extends SupplierReturnLineCashierDto {
  unit_cost_snapshot!: string;
  line_cost_total!: string;
}

export class SupplierReturnCashierDto {
  id!: string;
  return_number!: string;
  stock_purchase_id!: string;
  purchase!: SupplierReturnPurchaseSummaryDto;
  reason_code!: SupplierReturnReason;
  note!: string | null;
  created_by!: { id: string; full_name: string };
  created_at!: Date;
  lines!: SupplierReturnLineCashierDto[];
}

export class SupplierReturnCostDto extends SupplierReturnCashierDto {
  declare lines: SupplierReturnLineCostDto[];
}

export class SupplierReturnSummaryDto {
  id!: string;
  return_number!: string;
  stock_purchase_id!: string;
  returned_quantity!: number;
  purchase!: SupplierReturnPurchaseSummaryDto;
  reason_code!: SupplierReturnReason;
  note!: string | null;
  created_by!: { id: string; full_name: string };
  created_at!: Date;
}

export type SupplierReturnResponseDto =
  | SupplierReturnCashierDto
  | SupplierReturnCostDto;

export class ReturnableUnitDto extends SupplierReturnUnitDto {
  eligible!: boolean;
  reason!: string | null;
}

export class ReturnablePurchaseItemDto {
  stock_purchase_item_id!: string;
  product!: SupplierReturnProductDto;
  purchased_quantity!: number;
  returned_quantity!: number;
  remaining_quantity!: number;
  remaining_pooled_quantity!: number;
  returnable_quantity!: number;
  eligible!: boolean;
  reason!: string | null;
  units!: ReturnableUnitDto[];
}

export class ReturnablePurchaseItemsDto {
  purchase!: SupplierReturnPurchaseSummaryDto;
  items!: ReturnablePurchaseItemDto[];
}
