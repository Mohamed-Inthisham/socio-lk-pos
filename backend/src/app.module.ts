import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { validateEnv } from './config/validate-env';
import { TypedConfigModule } from './config/config.module';
import { TypedConfigService } from './config/typed-config.service';
import { buildTypeOrmConfig } from './config/typeorm.config';
import { buildThrottlerOptions } from './config/throttle';
import { UsersModule } from './users/users.module';
import { AuthModule } from './auth/auth.module';
import { AuditLogModule } from './audit-log/audit-log.module';
import { RoleAwareSerializerInterceptor } from './common/interceptors/role-aware-serializer.interceptor';
import { BranchesModule } from './branches/branches.module';
import { BrandsModule } from './brands/brands.module';
import { CategoriesModule } from './categories/categories.module';
import { SkuBarcodeCountersModule } from './sku-barcode-counters/sku-barcode-counters.module';
import { ProductsModule } from './products/products.module';
import { StockModule } from './stock/stock.module';
import { SuppliersModule } from './suppliers/suppliers.module';
import { SaleNumberCountersModule } from './sale-number-counters/sale-number-counters.module';
import { SalesModule } from './sales/sales.module';
import { CustomersModule } from './customers/customers.module';
import { ProductUnitsModule } from './product-units/product-units.module';
import { PhonePurchasesModule } from './phone-purchases/phone-purchases.module';
import { ApprovalsModule } from './approvals/approvals.module';
import { CashDaysModule } from './cash-days/cash-days.module';
import { StockPurchasesModule } from './stock-purchases/stock-purchases.module';
import { BarcodeLabelsModule } from './barcode-labels/barcode-labels.module';
import { SupplierReturnsModule } from './supplier-returns/supplier-returns.module';
import { StockReconciliationModule } from './stock-reconciliation/stock-reconciliation.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      validate: validateEnv,
    }),
    TypedConfigModule,
    TypeOrmModule.forRootAsync({
      imports: [TypedConfigModule],
      inject: [TypedConfigService],
      useFactory: (config: TypedConfigService) => buildTypeOrmConfig(config),
    }),
    ThrottlerModule.forRootAsync({
      imports: [TypedConfigModule],
      inject: [TypedConfigService],
      useFactory: (config: TypedConfigService) =>
        buildThrottlerOptions({
          limit: config.get('LOGIN_THROTTLE_LIMIT'),
          ttlSeconds: config.get('LOGIN_THROTTLE_TTL_SECONDS'),
        }),
    }),
    UsersModule,
    AuthModule,
    AuditLogModule,
    BranchesModule,
    BrandsModule,
    CategoriesModule,
    SkuBarcodeCountersModule,
    ProductsModule,
    StockModule,
    SuppliersModule,
    SaleNumberCountersModule,
    SalesModule,
    CustomersModule,
    ProductUnitsModule,
    PhonePurchasesModule,
    ApprovalsModule,
    CashDaysModule,
    StockPurchasesModule,
    BarcodeLabelsModule,
    SupplierReturnsModule,
    StockReconciliationModule,
  ],
  controllers: [AppController],
  providers: [
    AppService,
    {
      provide: APP_GUARD,
      useClass: ThrottlerGuard,
    },
    // Honours @Exclude() on entities (User.password_hash,
    // RefreshToken.token_hash) for every response, and keeps cost prices
    // from cashiers (INV-F3). Registered here rather than in main.ts so
    // e2e apps built from AppModule get it too.
    {
      provide: APP_INTERCEPTOR,
      useClass: RoleAwareSerializerInterceptor,
    },
  ],
})
export class AppModule {}
