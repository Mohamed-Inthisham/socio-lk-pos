import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { SupplierReturn } from './entities/supplier-return.entity';
import { SupplierReturnLine } from './entities/supplier-return-line.entity';
import { SupplierReturnLineUnit } from './entities/supplier-return-line-unit.entity';
import { StockModule } from '../stock/stock.module';
import { ProductUnitsModule } from '../product-units/product-units.module';
import { SupplierReturnsController } from './supplier-returns.controller';
import { SupplierReturnsPurchasesController } from './supplier-returns-purchases.controller';
import { SupplierReturnsService } from './supplier-returns.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      SupplierReturn,
      SupplierReturnLine,
      SupplierReturnLineUnit,
    ]),
    StockModule,
    ProductUnitsModule,
  ],
  controllers: [SupplierReturnsController, SupplierReturnsPurchasesController],
  providers: [SupplierReturnsService],
  exports: [SupplierReturnsService],
})
export class SupplierReturnsModule {}
