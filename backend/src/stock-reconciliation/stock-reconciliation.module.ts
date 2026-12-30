import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { StockReconciliation } from './entities/stock-reconciliation.entity';
import { StockReconciliationProduct } from './entities/stock-reconciliation-product.entity';
import { StockReconciliationUnit } from './entities/stock-reconciliation-unit.entity';
import { StockReconciliationEvent } from './entities/stock-reconciliation-event.entity';
import { StockReconciliationController } from './stock-reconciliation.controller';
import { StockReconciliationService } from './stock-reconciliation.service';
import { StockModule } from '../stock/stock.module';

@Module({
  imports: [TypeOrmModule.forFeature([StockReconciliation, StockReconciliationProduct, StockReconciliationUnit, StockReconciliationEvent]), StockModule],
  controllers: [StockReconciliationController],
  providers: [StockReconciliationService],
})
export class StockReconciliationModule {}
