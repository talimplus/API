import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  ManyToOne,
  CreateDateColumn,
  OneToOne,
  OneToMany,
  ManyToMany,
  JoinTable,
  JoinColumn,
} from 'typeorm';
import { StudentStatus } from '@/common/enums/students-status.enums';
import { Payment } from '@/modules/payments/entities/payment.entity';
import { Center } from '@/modules/centers/entities/centers.entity';
import { Group } from '@/modules/groups/entities/groups.entity';
import { User } from '@/modules/users/entities/user.entity';
import { Attendance } from '@/modules/attendance/entities/attendance.entity';
import { StudentDiscountPeriod } from '@/modules/students/entities/student-discount-period.entity';
import { WeekDay } from '@/common/enums/group-schedule.enum';
import { StudentPreferredTime } from '@/common/enums/student-preferred-time.enum';
import { StudentReturnLikelihood } from '@/common/enums/student-return-likelihood.enum';
import { Subject } from '@/modules/subjects/entities/subjects.entity';

@Entity('students')
export class Student {
  @PrimaryGeneratedColumn()
  id: number;

  @Column()
  firstName: string;

  @Column()
  lastName: string;

  @Column()
  phone: string;

  @Column({ nullable: true })
  secondPhone?: string | null;

  @Column({ type: 'date', nullable: true })
  birthDate?: Date | null;

  @Column({ type: 'text', nullable: true })
  comment?: string | null;

  @Column({ type: 'text', nullable: true })
  heardAboutUs?: string | null;

  @Column({ type: 'text', nullable: true })
  preferredTime?: StudentPreferredTime | null;

  @Column({ type: 'text', array: true, nullable: true })
  preferredDays?: WeekDay[] | null;

  /**
   * O'quvchining haqiqiy dars kunlari — biriktirilgan guruh(lar)ning jadval
   * kunlaridan avtomatik hisoblanib yoziladi (guruh biriktirilganda/o'zgartirilganda).
   * `preferredDays` (xohlagan kunlar) dan farqli — bu guruhdan kelib chiqadi.
   */
  @Column({ type: 'text', array: true, nullable: true })
  studyDays?: WeekDay[] | null;

  @Column({ nullable: true })
  passportSeries?: string | null;

  @Column({ nullable: true })
  passportNumber?: string | null;

  @Column({ nullable: true })
  jshshir?: string | null;

  @OneToMany(() => Payment, (payment) => payment.student)
  payments: Payment[];

  @Column({ type: 'numeric', nullable: true })
  monthlyFee: number;

  /**
   * Universal discount percent (0..100). Applies to all payments for this student.
   * Examples: referral, voucher, manual discount.
   */
  @Column({ type: 'numeric', default: 0 })
  discountPercent: number;

  /**
   * Doimiy chegirma summada (so'm/oy) — `discountPercent` ning jufti. Faqat
   * to'liq oylarga qo'llanadi (oy o'rtasida kelsa — keyingi oydan).
   */
  @Column({ type: 'numeric', default: 0 })
  discountAmount: number;

  @Column({ type: 'text', nullable: true })
  discountReason?: string | null;

  /**
   * Birinchi N oy tekin (0 — yo'q). Davr o'quvchining birinchi darsi
   * sanasidan N kalendar oy; shu oraliqdagi darslar to'lovga kirmaydi.
   */
  @Column({ type: 'smallint', default: 0 })
  freeMonths: number;

  /**
   * Davlat reestrida (admin oxirgi kiritgan belgi — forma/ro'yxat uchun).
   * Pul hisobi tarixdan: `student_registry_periods` + filial sozlamasi.
   */
  @Column({ default: false })
  isRegistry: boolean;

  @Column({ type: 'enum', enum: StudentStatus, default: StudentStatus.NEW })
  status: StudentStatus;

  @Column({ type: 'enum', enum: StudentReturnLikelihood, nullable: true })
  returnLikelihood?: StudentReturnLikelihood | null;

  /**
   * Timestamp when student first became ACTIVE.
   * If unknown historically, fallback to createdAt at runtime.
   */
  @Column({ type: 'timestamp', nullable: true })
  activatedAt?: Date | null;

  /**
   * Timestamp when student became STOPPED (used for refunds / billing end boundary).
   */
  @Column({ type: 'timestamp', nullable: true })
  stoppedAt?: Date | null;

  @ManyToOne(() => Center, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'centerId' })
  center: Center;

  @Column()
  centerId: number;

  @OneToMany(() => Attendance, (a) => a.student)
  attendance: Attendance[];

  @ManyToMany(() => Group, (group) => group.students)
  @JoinTable()
  groups: Group[];

  @OneToMany(() => StudentDiscountPeriod, (d) => d.student)
  discountPeriods: StudentDiscountPeriod[];

  @OneToOne(() => User, (user) => user.student, {
    nullable: true,
    onDelete: 'CASCADE',
  })
  user: User;

  @ManyToOne(() => Subject, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'subjectId' })
  subject?: Subject | null;

  @Column({ nullable: true })
  subjectId?: number | null;

  // O'quvchining barcha fanlari (cheklanmagan) — faqat ma'lumot, to'lovga
  // ta'sir qilmaydi. `subjectId` — shu ro'yxatdagi birinchi fanning nusxasi.
  @ManyToMany(() => Subject)
  @JoinTable({
    name: 'student_subjects',
    joinColumn: { name: 'studentId', referencedColumnName: 'id' },
    inverseJoinColumn: { name: 'subjectId', referencedColumnName: 'id' },
  })
  subjects?: Subject[];

  @CreateDateColumn({ type: 'timestamp' })
  createdAt: Date;
}
