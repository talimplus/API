import {
  Controller,
  Body,
  Req,
  Post,
  Get,
  Delete,
  Param,
  ParseIntPipe,
  Query,
  Put,
} from '@nestjs/common';
import { StudentsService } from '@/modules/students/students.service';
import { RolesService } from '@/modules/roles/roles.service';
import { StudentPersonalFeeService } from '@/modules/students/student-personal-fee.service';
import { StudentRegistryService } from '@/modules/students/student-registry.service';
import { StudentRegistryRequestsService } from '@/modules/students/student-registry-requests.service';
import { ValidationException } from '@/common/exceptions/validation.exception';
import {
  ClearPersonalFeeDto,
  PreviewClearPersonalFeeDto,
} from '@/modules/students/dto/clear-personal-fee.dto';
import {
  assertCanSetGroupFees,
  assertCanSetPersonalFee,
} from '@/common/permissions/personal-fee.util';
import { OverpaymentMode } from '@/common/enums/overpayment-mode.enum';
import { CreateStudentDto } from '@/modules/students/dto/create-student.dto';
import { UpdateStudentDto } from '@/modules/students/dto/update-student.dto';
import { StudentStatus } from '@/common/enums/students-status.enums';
import { ApiOperation, ApiResponse, ApiTags, ApiQuery } from '@nestjs/swagger';
import { PaginatedStudentResponseDto } from '@/modules/students/dto/paginate-student-response.dto';
import { StudentResponseDto } from '@/modules/students/dto/student-response.dto';
import { RequirePermissions } from '@/decorators/permissions.decorator';
import { UserRole } from '@/common/enums/user-role.enums';
import { CreateStudentDiscountPeriodDto } from '@/modules/students/dto/create-student-discount-period.dto';
import { UpdateStudentDiscountPeriodDto } from '@/modules/students/dto/update-student-discount-period.dto';
import { StudentDiscountPeriodResponseDto } from '@/modules/students/dto/student-discount-period-response.dto';
import { ApiBody } from '@nestjs/swagger';
import { instanceToPlain } from 'class-transformer';
import { StudentReturnLikelihood } from '@/common/enums/student-return-likelihood.enum';
import { ChangeStudentStatusDto } from '@/modules/students/dto/change-student-status.dto';
import { LeaveGroupDto } from '@/modules/students/dto/leave-group.dto';
import { PreviewStudentStartDateDto } from '@/modules/students/dto/preview-student-start-date.dto';
import { StudentPreferredTime } from '@/common/enums/student-preferred-time.enum';
import { WeekDay } from '@/common/enums/group-schedule.enum';
import {
  TransferPreviewDto,
  TransferStudentsDto,
} from '@/modules/students/dto/transfer-students.dto';

@ApiTags('Students')
@Controller('students')
export class StudentsController {
  constructor(
    private readonly studentService: StudentsService,
    private readonly rolesService: RolesService,
    private readonly personalFeeService: StudentPersonalFeeService,
    private readonly registryService: StudentRegistryService,
    private readonly registryRequests: StudentRegistryRequestsService,
  ) {}

  @Get()
  @RequirePermissions('students.view')
  @ApiOperation({ summary: 'Get all students' })
  @ApiResponse({ type: PaginatedStudentResponseDto })
  @ApiQuery({ name: 'centerId', required: false })
  @ApiQuery({ name: 'name', required: false })
  @ApiQuery({ name: 'phone', required: false })
  @ApiQuery({
    name: 'search',
    required: false,
    description: 'Umumiy qidiruv: ism (familiya bilan) yoki telefon raqam',
  })
  @ApiQuery({ name: 'status', required: false })
  @ApiQuery({ name: 'groupId', required: false })
  @ApiQuery({
    name: 'returnLikelihood',
    required: false,
    enum: StudentReturnLikelihood,
  })
  @ApiQuery({
    name: 'preferredTime',
    required: false,
    enum: StudentPreferredTime,
  })
  @ApiQuery({
    name: 'preferredDays',
    required: false,
    type: [String],
    description:
      'Array of preferred days (e.g., preferredDays=monday&preferredDays=tuesday)',
  })
  @ApiQuery({
    name: 'subjectId',
    required: false,
    description: 'Filter by subject ID',
  })
  @ApiQuery({ name: 'page', required: false })
  @ApiQuery({ name: 'perPage', required: false })
  async findAll(
    @Req() req: any,
    @Query('centerId') centerId?: number,
    @Query('name') name?: string,
    @Query('phone') phone?: string,
    @Query('search') search?: string,
    @Query('status') status?: StudentStatus,
    @Query('groupId') groupId?: number,
    @Query('returnLikelihood') returnLikelihood?: StudentReturnLikelihood,
    @Query('preferredTime') preferredTime?: StudentPreferredTime,
    @Query('preferredDays') preferredDays?: string | string[],
    @Query('subjectId') subjectId?: number,
    @Query('page') page?: number,
    @Query('perPage') perPage?: number,
  ) {
    // Handle preferredDays as array (can be single value or array)
    const preferredDaysArray = preferredDays
      ? Array.isArray(preferredDays)
        ? preferredDays
        : [preferredDays]
      : undefined;

    return this.studentService.findAll(
      req.user.organizationId,
      {
        centerId: centerId ? +centerId : undefined,
        name,
        phone,
        search,
        status: status ?? StudentStatus.ACTIVE,
        groupId,
        returnLikelihood,
        preferredTime,
        preferredDays: preferredDaysArray as WeekDay[] | undefined,
        subjectId: subjectId ? +subjectId : undefined,
        page: page ? +page : 1,
        perPage: perPage ? +perPage : 10,
      },
      req.user,
    );
  }

  @Get('/all')
  @RequirePermissions('students.view')
  @ApiOperation({ summary: 'Get all students without pagination' })
  @ApiResponse({ type: [StudentResponseDto] })
  @ApiQuery({ name: 'centerId', required: false })
  async getAllStudents(@Req() req: any, @Query('centerId') centerId?: number) {
    const isAdmin =
      req.user.role === UserRole.ADMIN ||
      req.user.role === UserRole.SUPER_ADMIN;

    const effectiveCenterId = isAdmin
      ? centerId
        ? +centerId
        : undefined
      : req.user.centerId;

    const rows = effectiveCenterId
      ? await this.studentService.getAllByOrganizationAndCenter(
          req.user.organizationId,
          effectiveCenterId,
        )
      : await this.studentService.getAllByOrganization(req.user.organizationId);
    const plain: any[] = (instanceToPlain(rows) as any[]) ?? [];

    if (!isAdmin) {
      for (const r of plain) {
        delete r.passportSeries;
        delete r.passportNumber;
        delete r.jshshir;
      }
    }
    return plain;
  }

  @Get('/referrals')
  @RequirePermissions('students.view')
  async findAllReferrals(@Req() req: any) {
    return this.studentService.getReferredStudents(
      req.user.organizationId,
      req.user.centerId,
    );
  }

  @Get(':id')
  @RequirePermissions('students.view')
  @ApiOperation({ summary: 'Get student by id' })
  @ApiResponse({ type: StudentResponseDto })
  async findOne(@Req() req: any, @Param('id', ParseIntPipe) id: number) {
    const student: any = await this.studentService.findById(
      req.user.organizationId,
      id,
    );
    // Reestr belgisi qaysi kundan — formadagi sana maydoni uchun.
    student.registryFrom = await this.registryService.currentFrom(
      id,
      !!student.isRegistry,
    );
    // Admin tasdig'ini kutayotgan belgi (forma "kutilmoqda" deb ko'rsatadi).
    student.registryRequest = await this.registryRequests.pendingFor(id);
    return student;
  }

  @Post()
  @RequirePermissions('students.create')
  @ApiOperation({ summary: 'Create student' })
  @ApiResponse({ type: StudentResponseDto })
  async create(@Body() dto: CreateStudentDto, @Req() req: any) {
    await assertCanSetPersonalFee(this.rolesService, req.user, dto.monthlyFee);
    await assertCanSetGroupFees(this.rolesService, req.user, dto.groupFees);
    const isAdmin =
      req.user.role === UserRole.ADMIN ||
      req.user.role === UserRole.SUPER_ADMIN;
    const isRegistry = dto.isRegistry;
    const registryFrom = dto.registryFrom;
    await this.registryService.assertCanSet(
      req.user,
      isAdmin ? (dto.centerId ?? req.user.centerId) : req.user.centerId,
      isRegistry,
    );
    delete dto.isRegistry;
    delete dto.registryFrom;
    delete dto.registryIncludePaid;
    const created: any = await this.studentService.create(
      dto,
      req.user.centerId,
      req.user.organizationId,
      req.user.role,
    );
    if (isRegistry && created?.id) {
      const res = await this.registryRequests.applyOrRequest(
        req.user,
        created.id,
        (await this.registryService.currentFlag(created.id)).centerId,
        true,
        { fromDate: registryFrom, includePaidMonths: true },
      );
      created.isRegistry = !!res.registry;
      created.registry = res.registry;
      created.registryRequest = res.registryRequest;
    }
    return created;
  }

  // MUHIM: `:id` li POST yo'llaridan OLDIN turishi kerak, aks holda
  // "transfer" id deb qabul qilinadi.
  @Post('transfer/preview')
  @RequirePermissions('students.transfer')
  @ApiOperation({
    summary: "Ko'chirishdan oldingi ma'lumot (qarz / ortiqcha to'lov)",
    description:
      "Har bir o'quvchining eski guruhdagi qarzi va ortiqcha to'lagan puli. " +
      "Qarz ko'chirishni bloklamaydi — u eski guruhda qoladi.",
  })
  @ApiBody({ type: TransferPreviewDto })
  async previewTransfer(@Req() req: any, @Body() dto: TransferPreviewDto) {
    return this.studentService.previewTransfer(req.user.organizationId, dto);
  }

  @Post('transfer')
  @RequirePermissions('students.transfer')
  @ApiOperation({
    summary: "O'quvchilarni boshqa guruhga ko'chirish",
    description:
      "Eski guruh ko'chirish sanasigacha, yangi guruh shu sanadan boshlab " +
      "hisoblanadi. Ortiqcha to'langan pul yangi guruh to'loviga o'tadi, " +
      'qarz esa eski guruhda qoladi. `closeSourceGroup` bilan eski guruh ' +
      'yopiladi (odam kam qolgan guruh holati).',
  })
  @ApiBody({ type: TransferStudentsDto })
  async transfer(@Req() req: any, @Body() dto: TransferStudentsDto) {
    return this.studentService.transferStudents(
      req.user.organizationId,
      dto,
      req.user,
    );
  }

  @Post(':id/start-date/preview')
  @RequirePermissions('students.changeStatus', 'students.update')
  @ApiOperation({
    summary: "O'qishni boshlagan sanani orqaga qo'yishning ta'siri (preview)",
    description:
      'Hech narsa yozmaydi. `groupIds` siz — birinchi faollashtirish ' +
      '(`change-status` dagi `startDate`), `groupIds` bilan — tahrirda yangi ' +
      "guruhga qo'shilgan sana (`groupJoinedAt`). Javobda o'zgaradigan to'lov " +
      "qatorlari, jami summalar va o'qituvchi oyligi berilgan oylar.",
  })
  @ApiBody({ type: PreviewStudentStartDateDto })
  previewStartDate(
    @Req() req: any,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: PreviewStudentStartDateDto,
  ) {
    return this.studentService.previewStartDate(
      req.user.organizationId,
      id,
      dto,
    );
  }

  @Post(':id/personal-fee/clear/preview')
  @RequirePermissions('students.personalFee')
  @ApiOperation({
    summary: "Shaxsiy narxni olib tashlashning ta'siri (preview)",
    description:
      "Hech narsa yozmaydi. Tanlangan oydan guruh narxi ishlatilsa o'zgaradigan " +
      "to'lov qatorlari (to'langan oylar ham). Javob: `{ fromMonth, defaultFromMonth, " +
      'minMonth, personalFee, rows, totals, paidSalaryMonths }` — `rows/totals/' +
      'paidSalaryMonths` start-date preview bilan bir xil shakl.',
  })
  @ApiBody({ type: PreviewClearPersonalFeeDto })
  previewClearPersonalFee(
    @Req() req: any,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: PreviewClearPersonalFeeDto,
  ) {
    return this.personalFeeService.preview(
      req.user.organizationId,
      id,
      dto.groupId,
      dto.fromDate,
    );
  }

  @Post(':id/personal-fee/clear')
  @RequirePermissions('students.personalFee')
  @ApiOperation({
    summary: 'Shaxsiy narxni olib tashlash — tanlangan sanadan guruh narxi',
    description:
      'Faqat `groupId` guruhida: `student_group_fees` da `fromDate` dan narx 0, shu ' +
      "oydan joriy oygacha shu guruh to'lovlari majburan qayta hisoblanadi (PAID ham). " +
      "Guruh narxi qimmat bo'lsa farq qarz bo'ladi; arzon bo'lsa ortiqcha pul avval " +
      "o'quvchining boshqa ochiq qarzlariga o'tadi, qolgani `overpayment` bo'yicha: " +
      '`refund` — kassir qaytardi (`refundedAmount`), `carry` (default) — kredit ' +
      '(`creditAmount`, keyingi oylarga). Javob: `{ studentId, groupId, fromMonth, ' +
      'overpayment, overpaidAmount, refundedAmount, carriedAmount, appliedAmount, waitingAmount }`.',
  })
  @ApiBody({ type: ClearPersonalFeeDto })
  clearPersonalFee(
    @Req() req: any,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ClearPersonalFeeDto,
  ) {
    return this.personalFeeService.apply(
      req.user.organizationId,
      id,
      dto.groupId,
      dto.fromDate,
      dto.overpayment ?? OverpaymentMode.CARRY,
      req.user?.userId ?? null,
    );
  }

  @Post(':id/leave-group')
  @RequirePermissions('students.changeStatus')
  @ApiOperation({
    summary: "O'quvchi bitta guruhda o'qishni to'xtatadi",
    description:
      "A'zolik shu sanada yopiladi, guruh to'lovlari shu sanagacha qayta " +
      "hisoblanadi (ortiqcha pul o'quvchining kreditiga — boshqa qarzlariga o'tadi, " +
      'avtomatik qaytarilmaydi; qarz shu guruhda qoladi), ' +
      "boshqa guruhlariga tegilmaydi. Oxirgi tugamagan guruhi bo'lsa o'quvchi " +
      "`stopped` bo'ladi (`returnLikelihood` majburiy). Javob: " +
      '`{ studentId, groupId, stopDate, studentStopped, creditAmount, remainingDebt }`.',
  })
  @ApiBody({ type: LeaveGroupDto })
  leaveGroup(
    @Req() req: any,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: LeaveGroupDto,
  ) {
    return this.studentService.leaveGroup(
      req.user.organizationId,
      id,
      dto,
      req.user?.userId ?? null,
    );
  }

  @Get(':id/registry-check')
  @RequirePermissions('students.registry', 'registry.approve')
  @ApiOperation({
    summary:
      "Reestrga kiritishdan oldin: `from` kunidan beri o'quvchi pul to'lagan oylar (ogohlantirish uchun)",
  })
  @ApiQuery({ name: 'from', required: true, example: '2026-10-01' })
  @ApiResponse({
    status: 200,
    schema: {
      example: {
        from: '2026-10-01',
        paidMonths: [{ forMonth: '2026-10-01', amount: 400000 }],
      },
    },
  })
  async registryCheck(
    @Param('id', ParseIntPipe) id: number,
    @Query('from') from: string,
    @Req() req: any,
  ) {
    await this.studentService.findById(req.user.organizationId, id);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from ?? '')) {
      throw new ValidationException({
        from: "Sana YYYY-MM-DD ko'rinishida bo'lsin",
      });
    }
    return this.registryService.check(id, from);
  }

  @Get(':id/reactivation')
  @RequirePermissions('students.changeStatus')
  @ApiOperation({
    summary:
      "Qayta faollashtirish oynasi uchun: status o'zgargan kun (default va eng erta sana) va bugun",
  })
  @ApiResponse({
    status: 200,
    schema: {
      example: {
        status: 'stopped',
        statusChangedOn: '2026-11-03',
        today: '2026-11-11',
        groups: [{ id: 12, name: 'IELTS-3', finished: false }],
      },
    },
  })
  async reactivation(@Req() req: any, @Param('id', ParseIntPipe) id: number) {
    return this.studentService.reactivationInfo(req.user.organizationId, id);
  }

  @Put('change-status/:id')
  @RequirePermissions('students.changeStatus')
  @ApiOperation({ summary: 'Change student status' })
  @ApiResponse({ type: StudentResponseDto })
  @ApiBody({ type: ChangeStudentStatusDto, required: false })
  async changeStatus(
    @Req() req: any,
    @Param('id', ParseIntPipe) id: number,
    @Query('status') status: StudentStatus,
    @Body() body?: Partial<ChangeStudentStatusDto>,
  ) {
    const effectiveStatus = (body?.status ?? status) as StudentStatus;
    return this.studentService.changeStatus(
      req.user.organizationId,
      id,
      effectiveStatus,
      body,
      req.user?.userId ?? null,
    );
  }

  @Put(':id')
  @RequirePermissions('students.update')
  @ApiOperation({ summary: 'Update student' })
  @ApiResponse({ type: StudentResponseDto })
  async update(
    @Req() req: any,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateStudentDto,
  ) {
    if (dto.monthlyFee !== undefined || dto.groupFees?.length) {
      const current: any = await this.studentService.findById(
        req.user.organizationId,
        id,
      );
      await assertCanSetPersonalFee(
        this.rolesService,
        req.user,
        dto.monthlyFee,
        current?.monthlyFee,
      );
      await assertCanSetGroupFees(
        this.rolesService,
        req.user,
        dto.groupFees,
        new Map(
          (current?.groupFees ?? []).map((g: any) => [g.groupId, g.monthlyFee]),
        ),
      );
    }
    const isRegistry = dto.isRegistry;
    const registryFrom = dto.registryFrom
      ? dto.registryFrom.slice(0, 10)
      : undefined;
    const registryIncludePaid = !!dto.registryIncludePaid;
    delete dto.isRegistry;
    delete dto.registryFrom;
    delete dto.registryIncludePaid;
    let registryCurrent: {
      isRegistry: boolean;
      centerId: number | null;
    } | null = null;
    let registryDateChanged = false;
    if (isRegistry !== undefined) {
      // Tashkilot chegarasi — `findById` (boshqa tashkilot o'quvchisi 404).
      await this.studentService.findById(req.user.organizationId, id);
      registryCurrent = await this.registryService.currentFlag(id);
      registryDateChanged =
        !!registryFrom &&
        isRegistry === registryCurrent.isRegistry &&
        registryFrom !==
          (await this.registryService.currentFrom(id, isRegistry));
      await this.registryService.assertCanSet(
        req.user,
        registryCurrent.centerId,
        isRegistry,
        registryCurrent.isRegistry,
        registryDateChanged,
      );
    }
    const updated: any = await this.studentService.update(
      req.user.organizationId,
      id,
      dto,
      req.user?.userId ?? null,
    );
    if (
      registryCurrent &&
      (isRegistry !== registryCurrent.isRegistry || registryDateChanged)
    ) {
      const res = await this.registryRequests.applyOrRequest(
        req.user,
        id,
        registryCurrent.centerId,
        isRegistry,
        { fromDate: registryFrom, includePaidMonths: registryIncludePaid },
      );
      if (updated && typeof updated === 'object') {
        // So'rov bo'lsa belgi hali o'zgarmagan.
        updated.isRegistry = res.registry
          ? isRegistry
          : registryCurrent.isRegistry;
        updated.registry = res.registry;
        updated.registryRequest = res.registryRequest;
      }
    }
    return updated;
  }

  @Get(':id/discount-periods')
  @RequirePermissions('students.discounts')
  @ApiOperation({ summary: 'List student discount periods' })
  @ApiResponse({ type: [StudentDiscountPeriodResponseDto] })
  async listDiscountPeriods(
    @Req() req: any,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.studentService.listDiscountPeriods(req.user.organizationId, id);
  }

  @Post(':id/discount-periods')
  @RequirePermissions('students.discounts')
  @ApiOperation({ summary: 'Create student discount period' })
  @ApiBody({ type: CreateStudentDiscountPeriodDto })
  @ApiResponse({ type: StudentDiscountPeriodResponseDto })
  async createDiscountPeriod(
    @Req() req: any,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: CreateStudentDiscountPeriodDto,
  ) {
    return this.studentService.createDiscountPeriod(
      req.user.organizationId,
      id,
      dto,
    );
  }

  @Put(':id/discount-periods/:periodId')
  @RequirePermissions('students.discounts')
  @ApiOperation({ summary: 'Update student discount period' })
  @ApiBody({ type: UpdateStudentDiscountPeriodDto })
  @ApiResponse({ type: StudentDiscountPeriodResponseDto })
  async updateDiscountPeriod(
    @Req() req: any,
    @Param('id', ParseIntPipe) id: number,
    @Param('periodId', ParseIntPipe) periodId: number,
    @Body() dto: UpdateStudentDiscountPeriodDto,
  ) {
    return this.studentService.updateDiscountPeriod(
      req.user.organizationId,
      id,
      periodId,
      dto,
    );
  }

  @Delete(':id')
  @RequirePermissions('students.delete')
  @ApiOperation({
    summary: 'Delete student (only NEW, without payments/attendance)',
  })
  @ApiResponse({ schema: { example: { success: true } } })
  async remove(@Req() req: any, @Param('id', ParseIntPipe) id: number) {
    return this.studentService.remove(req.user.organizationId, id);
  }

  @Delete(':id/discount-periods/:periodId')
  @RequirePermissions('students.discounts')
  @ApiOperation({ summary: 'Delete student discount period' })
  @ApiResponse({ schema: { example: { success: true } } })
  async deleteDiscountPeriod(
    @Req() req: any,
    @Param('id', ParseIntPipe) id: number,
    @Param('periodId', ParseIntPipe) periodId: number,
  ) {
    return this.studentService.deleteDiscountPeriod(
      req.user.organizationId,
      id,
      periodId,
    );
  }
}
