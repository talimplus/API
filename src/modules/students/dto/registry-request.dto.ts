import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsOptional, IsString, MaxLength } from 'class-validator';

export class ApproveRegistryRequestDto {
  @ApiPropertyOptional({
    description:
      "O'sha kundan beri to'langan oylar ham reestrga kirsinmi (berilmasa — so'rovchining javobi). " +
      "`true` — to'langan pul ortiqcha bo'ladi, `false` — reestr oxirgi to'langan oydan keyingi oydan.",
  })
  @IsOptional()
  @IsBoolean()
  includePaidMonths?: boolean;
}

export class RejectRegistryRequestDto {
  @ApiPropertyOptional({ description: 'Rad etish sababi' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}
