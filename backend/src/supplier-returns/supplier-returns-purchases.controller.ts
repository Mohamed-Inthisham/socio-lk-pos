import { Controller, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import {
  ApiCookieAuth,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { AuthenticatedUser } from '../auth/strategies/jwt.strategy';
import { Roles } from '../auth/decorators/roles.decorator';
import { UserRole } from '../users/enums/user-role.enum';
import { ListSupplierReturnsQueryDto } from './dto/list-supplier-returns-query.dto';
import { SupplierReturnsService } from './supplier-returns.service';

@ApiTags('Stock Purchase Supplier Returns')
@ApiCookieAuth('access_token')
@Controller('stock-purchases')
export class SupplierReturnsPurchasesController {
  constructor(private readonly service: SupplierReturnsService) {}

  @Get(':id/returnable-items')
  @Roles(UserRole.ADMIN, UserRole.MANAGER)
  @ApiOperation({
    summary: 'List a purchase’s returnable items and identified units',
  })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiResponse({
    status: 200,
    description:
      'Purchase items with returned quantities and eligibility reasons.',
  })
  @ApiResponse({
    status: 403,
    description: 'Purchase is outside the manager branch.',
  })
  @ApiResponse({ status: 404, description: 'Stock purchase not found.' })
  async returnableItems(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.service.getReturnableItems(id, actor);
  }

  @Get(':id/supplier-returns')
  @Roles(UserRole.ADMIN, UserRole.MANAGER, UserRole.CASHIER)
  @ApiOperation({ summary: 'List return history for a stock purchase' })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiResponse({
    status: 200,
    description: 'Paginated role-safe supplier return history.',
  })
  @ApiResponse({
    status: 403,
    description: 'Purchase is outside the caller branch.',
  })
  @ApiResponse({ status: 404, description: 'Stock purchase not found.' })
  async history(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: ListSupplierReturnsQueryDto,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.service.findPurchaseHistory(id, query, actor);
  }
}
