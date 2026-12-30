import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiCookieAuth, ApiTags } from '@nestjs/swagger';
import { Roles } from '../auth/decorators/roles.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { AuthenticatedUser } from '../auth/strategies/jwt.strategy';
import { UserRole } from '../users/enums/user-role.enum';
import { StockReconciliationService } from './stock-reconciliation.service';
import { CreateStockReconciliationDto } from './dto/create-stock-reconciliation.dto';
import { CountStockReconciliationDto } from './dto/count-stock-reconciliation.dto';
import { ScanStockReconciliationDto } from './dto/scan-stock-reconciliation.dto';
import { ReviewStockReconciliationDto } from './dto/review-stock-reconciliation.dto';
import { AcknowledgeDiscrepancyDto } from './dto/acknowledge-discrepancy.dto';
import { ReconciliationReasonDto } from './dto/reason.dto';
import { StockReconciliationStatus } from './enums/stock-reconciliation-status.enum';
import { PooledCountStockReconciliationDto } from './dto/pooled-count-stock-reconciliation.dto';
import { RecountStockReconciliationDto } from './dto/recount-stock-reconciliation.dto';

@ApiTags('Stock Reconciliation')
@ApiCookieAuth('access_token')
@Controller('stock-reconciliations')
@Roles(UserRole.ADMIN, UserRole.MANAGER)
export class StockReconciliationController {
  constructor(private readonly service: StockReconciliationService) {}
  private actor(user: AuthenticatedUser) { return { id: user.id, full_name: user.full_name, role: user.role, branch_id: user.branch_id }; }

  @Post() create(@Body() dto: CreateStockReconciliationDto, @CurrentUser() user: AuthenticatedUser) { return this.service.create(dto, this.actor(user)); }
  @Get() list(@CurrentUser() user: AuthenticatedUser, @Query('branchId', new ParseUUIDPipe({ optional: true })) branchId?: string, @Query('status') status?: StockReconciliationStatus) { return this.service.list(this.actor(user), branchId, status); }
  @Get(':id') findOne(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthenticatedUser) { return this.service.findOne(id, this.actor(user)); }
  @Patch(':id/products/:productId/count') count(@Param('id', ParseUUIDPipe) id: string, @Param('productId', ParseUUIDPipe) productId: string, @Body() dto: CountStockReconciliationDto, @CurrentUser() user: AuthenticatedUser) { return this.service.count(id, productId, dto, this.actor(user)); }
  @Patch(':id/products/:productId/pooled-count') pooledCount(@Param('id', ParseUUIDPipe) id: string, @Param('productId', ParseUUIDPipe) productId: string, @Body() dto: PooledCountStockReconciliationDto, @CurrentUser() user: AuthenticatedUser) { return this.service.pooledCount(id, productId, dto, this.actor(user)); }
  @Post(':id/products/:productId/recount') recount(@Param('id', ParseUUIDPipe) id: string, @Param('productId', ParseUUIDPipe) productId: string, @Body() dto: RecountStockReconciliationDto, @CurrentUser() user: AuthenticatedUser) { return this.service.recount(id, productId, dto, this.actor(user)); }
  @Post(':id/products/:productId/scan') scan(@Param('id', ParseUUIDPipe) id: string, @Param('productId', ParseUUIDPipe) productId: string, @Body() dto: ScanStockReconciliationDto, @CurrentUser() user: AuthenticatedUser) { return this.service.scan(id, productId, dto, this.actor(user)); }
  @Post(':id/submit') submit(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthenticatedUser) { return this.service.submit(id, this.actor(user)); }
  @Post(':id/review') review(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ReviewStockReconciliationDto, @CurrentUser() user: AuthenticatedUser) { return this.service.review(id, dto, this.actor(user)); }
  @Post(':id/return') returnForCorrection(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ReviewStockReconciliationDto, @CurrentUser() user: AuthenticatedUser) { return this.service.returnForCorrection(id, dto, this.actor(user)); }
  @Post(':id/reject') reject(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ReconciliationReasonDto, @CurrentUser() user: AuthenticatedUser) { return this.service.reject(id, dto, this.actor(user)); }
  @Post(':id/cancel') cancel(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ReconciliationReasonDto, @CurrentUser() user: AuthenticatedUser) { return this.service.cancel(id, dto, this.actor(user)); }
  @Post(':id/units/:unitId/acknowledge') acknowledge(@Param('id', ParseUUIDPipe) id: string, @Param('unitId', ParseUUIDPipe) unitId: string, @Body() dto: AcknowledgeDiscrepancyDto, @CurrentUser() user: AuthenticatedUser) { return this.service.acknowledge(id, unitId, dto, this.actor(user)); }
  @Post(':id/approve') approve(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthenticatedUser) { return this.service.approve(id, this.actor(user)); }
}
