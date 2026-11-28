import { ApiProperty } from '@nestjs/swagger';
import {
  IsBoolean,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';

export class SetRegistryEnabledDto {
  @ApiProperty({ example: 1, description: 'Filial' })
  @IsInt()
  centerId: number;

  @ApiProperty({
    example: true,
    description:
      "SHU OYDAN kuchga kiradi. O'chirilsa reestr o'quvchilari shu oydan oddiy to'lovga qaytadi " +
      '(belgilari saqlanadi); yoqilsa shu oy pul olinganlar keyingi oydan reestrga o‘tadi.',
  })
  @IsBoolean()
  enabled: boolean;
}

export class SetStatePaymentDto {
  @ApiProperty({ example: 1 })
  @IsInt()
  centerId: number;

  @ApiProperty({
    example: '2026-11',
    description: 'Oy (YYYY-MM), kelajak emas',
  })
  @Matches(/^\d{4}-\d{2}$/)
  forMonth: string;

  @ApiProperty({
    example: 12500000,
    nullable: true,
    description:
      "Davlat shu oy uchun tushirgan pul (so'm). `null` — kiritilganini o'chirish",
  })
  @ValidateIf((_, v) => v !== null)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  amount: number | null;

  @ApiProperty({ required: false, example: "To'lov topshirig'i №45" })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string | null;
}
