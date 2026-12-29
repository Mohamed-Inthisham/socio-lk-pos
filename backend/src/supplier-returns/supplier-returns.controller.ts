import {
  Body,
  Controller,
  Get,
  HttpStatus,
  Ip,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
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
import { CreateSupplierReturnDto } from './dto/create-supplier-return.dto';
import { ListSupplierReturnsQueryDto } from './dto/list-supplier-returns-query.dto';
import { SupplierReturnsService } from './supplier-returns.service';

@ApiTags('Supplier Returns')
@ApiCookieAuth('access_token')
@Controller('supplier-returns')
export class SupplierReturnsController {
  constructor(private readonly service: SupplierReturnsService) {}

  @Post()
  @Roles(UserRole.ADMIN, UserRole.MANAGER)
  @ApiOperation({
    summary: 'Record an inventory-only return to the original supplier',
    description:
      'The request is attributed to the original stock purchase. An unchanged retry with the same client_request_id is replayed safely.',
  })
  @ApiResponse({ status: 201, description: 'Supplier return recorded.' })
  @ApiResponse({ status: 200, description: 'Idempotent replay.' })
  @ApiResponse({
    status: 403,
    description: 'Manager attempted another branch.',
  })
  @ApiResponse({
    status: 409,
    description: 'Quantity, unit status, stock or idempotency conflict.',
  })
  async create(
    @Body() dto: CreateSupplierReturnDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Ip() ip: string,
    @Res({ passthrough: true }) response: Response,
  ) {
    const result = await this.service.create(dto, actor, ip);
    if (!result.created) response.status(HttpStatus.OK);
    return result.supplierReturn;
  }

  @Get()
  @Roles(UserRole.ADMIN, UserRole.MANAGER, UserRole.CASHIER)
  @ApiOperation({
    summary: 'List supplier return history with branch-aware filters',
  })
  @ApiResponse({
    status: 200,
    description: 'Paginated role-safe supplier return summaries.',
  })
  async findAll(
    @Query() query: ListSupplierReturnsQueryDto,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.service.findAll(query, actor);
  }

  @Get(':id')
  @Roles(UserRole.ADMIN, UserRole.MANAGER, UserRole.CASHIER)
  @ApiOperation({ summary: 'View supplier return details' })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiResponse({
    status: 200,
    description: 'Role-safe supplier return details.',
  })
  @ApiResponse({
    status: 403,
    description: 'Return is outside the caller branch.',
  })
  @ApiResponse({ status: 404, description: 'Supplier return not found.' })
  async findOne(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.service.findOne(id, actor);
  }
}
