import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { Student } from '@/modules/students/entities/students.entity';
import { Center } from '@/modules/centers/entities/centers.entity';

/**
 * O'quvchining reestr belgisi tarixi (KUN aniqligida). Dars kuni uchun qiymat —
 * `fromDate <= kun` ga mos ENG OXIRGI qator; mos qator bo'lmasa — reestr YO'Q.
 */
@Entity('student_registry_periods')
export class StudentRegistryPeriod {
  @PrimaryGeneratedColumn()
  id: number;

  @ManyToOne(() => Student, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'studentId' })
  student: Student;

  @Column()
  studentId: number;

  @Column({ type: 'date' })
  fromDate: Date;

  @Column()
  isRegistry: boolean;

  @Column({ type: 'int', nullable: true })
  changedById: number | null;

  @CreateDateColumn({ type: 'timestamp' })
  createdAt: Date;
}

/** Filialda reestr yoqilgan/o'chirilgan tarixi (oy aniqligida, qoida yuqoridagidek). */
@Entity('center_registry_periods')
export class CenterRegistryPeriod {
  @PrimaryGeneratedColumn()
  id: number;

  @ManyToOne(() => Center, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'centerId' })
  center: Center;

  @Column()
  centerId: number;

  @Column({ type: 'date' })
  fromMonth: Date;

  @Column()
  enabled: boolean;

  @Column({ type: 'int', nullable: true })
  changedById: number | null;

  @CreateDateColumn({ type: 'timestamp' })
  createdAt: Date;
}

/** Davlat shu oy uchun filialga tushirib bergan pul (qo'lda kiritiladi). */
@Entity('registry_state_payments')
export class RegistryStatePayment {
  @PrimaryGeneratedColumn()
  id: number;

  @ManyToOne(() => Center, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'centerId' })
  center: Center;

  @Column()
  centerId: number;

  @Column({ type: 'date' })
  forMonth: Date;

  @Column({ type: 'numeric', precision: 14, scale: 2, default: 0 })
  amount: number;

  @Column({ type: 'text', nullable: true })
  note: string | null;

  @Column({ type: 'int', nullable: true })
  updatedById: number | null;

  @CreateDateColumn({ type: 'timestamp' })
  createdAt: Date;

  @UpdateDateColumn({ type: 'timestamp' })
  updatedAt: Date;
}
