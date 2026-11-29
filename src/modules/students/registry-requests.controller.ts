import {
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { ApiOperation, ApiQuery, ApiResponse, ApiTags } from '@nestjs/swagger';
import { RequirePermissions } from '@/decorators/permissions.decorator';
import { UserRole } from '@/common/enums/user-role.enums';
import { StudentRegistryRequestsService } from '@/modules/students/student-registry-requests.service';
import {
  ApproveRegistryRequestDto,
  RejectRegistryRequestDto,
} from '@/modules/students/dto/registry-request.dto';

/** Admin — tanlangan filial yoki butun tashkilot; boshqalar — o'z filiali. */
function scopeCenter(req: any, centerId?: string): number | undefined {
  const isAdmin =
    req.user.role === UserRole.ADMIN || req.user.role === UserRole.SUPER_ADMIN;
  const requested = Number(centerId);
  if (Number.isInteger(requested) && requested > 0) return requested;
  return isAdmin ? undefined : req.user.centerId;
}

/**
 * Reestr belgisini tasdiqlash: `registry.approve` siz xodim o'quvchi formasida
 * qo'ygan (yoki olib tashlagan) belgi shu yerda kutadi.
 */
@ApiTags('Registry')
@Controller('registry/requests')
export class RegistryRequestsController {
  constructor(private readonly requests: StudentRegistryRequestsService) {}

  @Get()
  @RequirePermissions('registry.approve')
  @ApiOperation({
    summary: 'Reestr so‘rovlari (default — kutilayotganlar)',
    description:
      '`status`: pending | approved | rejected | cancelled. Kutilayotgan "qo\'yish" so\'rovida ' +
      "`paidMonths` — o'sha kundan beri to'langan oylar (tasdiqlashda so'raladi).",
  })
  @ApiQuery({ name: 'status', required: false })
  @ApiQuery({ name: 'centerId', required: false })
  @ApiQuery({ name: 'page', required: false })
  @ApiQuery({ name: 'limit', required: false })
  @ApiResponse({
    schema: {
      example: {
        items: [
          {
            id: 3,
            studentId: 801,
            studentName: 'Aliyev Vali',
            studentPhone: '+998901234567',
            groups: 'Ingliz A1',
            centerId: 7,
            centerName: 'Asosiy',
            status: 'pending',
            isRegistry: true,
            currentIsRegistry: false,
            fromDate: '2026-10-15',
            includePaidMonths: true,
            paidMonths: [{ forMonth: '2026-10-01', amount: 370000 }],
            requestedBy: 'Reception Ali',
            reviewedBy: null,
            createdAt: '2026-11-29T10:00:00.000Z',
            reviewedAt: null,
            rejectReason: null,
          },
        ],
        total: 1,
        page: 1,
        limit: 20,
      },
    },
  })
  list(
    @Req() req: any,
    @Query('status') status?: string,
    @Query('centerId') centerId?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    return this.requests.list(req.user.organizationId, {
      status,
      centerId: scopeCenter(req, centerId),
      page: Number(page) || 1,
      limit: Number(limit) || 20,
    });
  }

  @Get('count')
  @RequirePermissions('registry.approve')
  @ApiOperation({ summary: 'Kutilayotgan reestr so‘rovlari soni' })
  @ApiQuery({ name: 'centerId', required: false })
  @ApiResponse({ schema: { example: { pending: 2 } } })
  count(@Req() req: any, @Query('centerId') centerId?: string) {
    return this.requests.pendingCount(
      req.user.organizationId,
      scopeCenter(req, centerId),
    );
  }

  @Post(':id/approve')
  @RequirePermissions('registry.approve')
  @ApiOperation({
    summary:
      'So‘rovni tasdiqlash — belgi yoziladi va to‘lovlar qayta hisoblanadi',
  })
  @ApiResponse({
    schema: {
      example: {
        id: 3,
        registry: { effectiveFrom: '2026-10-15', deferred: false },
      },
    },
  })
  approve(
    @Req() req: any,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ApproveRegistryRequestDto,
  ) {
    return this.requests.approve(
      req.user.organizationId,
      id,
      req.user,
      dto.includePaidMonths,
    );
  }

  @Post(':id/reject')
  @RequirePermissions('registry.approve')
  @ApiOperation({ summary: 'So‘rovni rad etish — belgi o‘zgarmaydi' })
  @ApiResponse({ schema: { example: { id: 3, status: 'rejected' } } })
  reject(
    @Req() req: any,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: RejectRegistryRequestDto,
  ) {
    return this.requests.reject(
      req.user.organizationId,
      id,
      req.user?.userId ?? null,
      dto.reason,
    );
  }
}
