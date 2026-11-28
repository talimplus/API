import { Body, Controller, Get, Put, Query, Req } from '@nestjs/common';
import { ApiOperation, ApiQuery, ApiResponse, ApiTags } from '@nestjs/swagger';
import { RequirePermissions } from '@/decorators/permissions.decorator';
import { UserRole } from '@/common/enums/user-role.enums';
import { RegistryService } from '@/modules/registry/registry.service';
import {
  SetRegistryEnabledDto,
  SetStatePaymentDto,
} from '@/modules/registry/dto/registry.dto';

/** Admin — tanlangan filial yoki butun tashkilot; boshqalar — o'z filiali. */
function scopeCenter(req: any, centerId?: string | number): number | undefined {
  const isAdmin =
    req.user.role === UserRole.ADMIN || req.user.role === UserRole.SUPER_ADMIN;
  const requested = Number(centerId);
  if (Number.isInteger(requested) && requested > 0) return requested;
  return isAdmin ? undefined : req.user.centerId;
}

@ApiTags('Registry')
@Controller('registry')
export class RegistryController {
  constructor(private readonly registry: RegistryService) {}

  @Get('settings')
  @RequirePermissions('registry.view', 'registry.manage')
  @ApiOperation({
    summary: 'Filiallarda davlat reestri yoqilganmi',
    description:
      "`flaggedStudents` — belgisi bor faol/yangi o'quvchilar soni (o'chirishdan oldin ogohlantirish uchun).",
  })
  @ApiQuery({ name: 'centerId', required: false })
  @ApiResponse({
    schema: {
      example: {
        centers: [
          { centerId: 1, name: 'Asosiy', enabled: true, flaggedStudents: 4 },
        ],
      },
    },
  })
  getSettings(@Req() req: any, @Query('centerId') centerId?: string) {
    return this.registry.getSettings(
      req.user.organizationId,
      scopeCenter(req, centerId),
    );
  }

  @Put('settings')
  @RequirePermissions('registry.manage')
  @ApiOperation({
    summary: 'Filialda davlat reestrini yoqish/o‘chirish (shu oydan)',
    description:
      "O'chirilsa reestr o'quvchilari SHU OYDAN oddiy to'lovga qaytadi, o'tgan oylar tegilmaydi, " +
      "belgilar saqlanadi. Yoqilsa belgili o'quvchilar shu oydan (shu oy pul olinganlar — keyingi oydan).",
  })
  @ApiResponse({
    schema: {
      example: {
        centerId: 1,
        enabled: false,
        effectiveFrom: '2026-11-01',
        affectedStudents: 4,
        deferredStudents: 0,
      },
    },
  })
  setEnabled(@Req() req: any, @Body() dto: SetRegistryEnabledDto) {
    return this.registry.setEnabled(
      req.user.organizationId,
      dto.centerId,
      dto.enabled,
      req.user?.userId ?? null,
    );
  }

  @Get('months')
  @RequirePermissions('registry.view')
  @ApiOperation({
    summary: 'Reestr oylari (tablar) — har oy jami',
    description:
      "Reestr birinchi yoqilgan oydan joriy oygacha (ko'pi bilan 24 oy), yangidan eskiga: " +
      "o'quvchilar soni, reestr summasi, o'qituvchilarga berilgan, davlat puli, foyda.",
  })
  @ApiQuery({ name: 'centerId', required: false })
  @ApiResponse({
    schema: {
      example: {
        enabled: true,
        months: [
          {
            forMonth: '2026-11',
            students: 4,
            rows: 4,
            registryAmount: 1600000,
            teacherShare: 800000,
            stateAmount: 2000000,
            profit: 1200000,
          },
        ],
      },
    },
  })
  months(@Req() req: any, @Query('centerId') centerId?: string) {
    return this.registry.months(
      req.user.organizationId,
      scopeCenter(req, centerId),
    );
  }

  @Get('month')
  @RequirePermissions('registry.view')
  @ApiOperation({
    summary: 'Bitta oy: jami, filiallar, o‘qituvchilar, o‘quvchilar',
    description:
      "O'qituvchiga berilgan = reestr summasi (guruh narxi × o'tilgan darslar ulushi) × o'qituvchi foizi. " +
      "Foyda = davlat puli − o'qituvchilarga berilgan (davlat puli kiritilmagan bo'lsa `null`).",
  })
  @ApiQuery({ name: 'forMonth', required: true, example: '2026-11' })
  @ApiQuery({ name: 'centerId', required: false })
  month(
    @Req() req: any,
    @Query('forMonth') forMonth: string,
    @Query('centerId') centerId?: string,
  ) {
    return this.registry.month(
      req.user.organizationId,
      forMonth,
      scopeCenter(req, centerId),
    );
  }

  @Put('state-payments')
  @RequirePermissions('registry.manage')
  @ApiOperation({
    summary: 'Davlat shu oy uchun filialga tushirgan pulni kiritish',
    description: '`amount: null` — kiritilgan summani o‘chirish.',
  })
  @ApiResponse({
    schema: { example: { centerId: 1, forMonth: '2026-11', amount: 2000000 } },
  })
  setStatePayment(@Req() req: any, @Body() dto: SetStatePaymentDto) {
    return this.registry.setStatePayment(
      req.user.organizationId,
      dto,
      req.user?.userId ?? null,
    );
  }
}
