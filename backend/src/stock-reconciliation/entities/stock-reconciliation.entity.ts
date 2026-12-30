import { Column, CreateDateColumn, Entity, Index, JoinColumn, ManyToOne, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';
import { Branch } from '../../branches/entities/branch.entity';
import { User } from '../../users/entities/user.entity';
import { StockReconciliationScope } from '../enums/stock-reconciliation-scope.enum';
import { StockReconciliationStatus } from '../enums/stock-reconciliation-status.enum';

@Entity('stock_reconciliations')
@Index('idx_stock_reconciliations_branch_created', ['branch_id', 'created_at'])
@Index('uq_stock_reconciliations_request', ['client_request_id'], { unique: true })
export class StockReconciliation {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column({ type: 'uuid' }) branch_id!: string;
  @ManyToOne(() => Branch, { onDelete: 'RESTRICT' }) @JoinColumn({ name: 'branch_id' }) branch?: Branch;
  @Column({ type: 'varchar', length: 20 }) scope_type!: StockReconciliationScope;
  @Column({ type: 'varchar', length: 20 }) status!: StockReconciliationStatus;
  @Column({ type: 'uuid' }) counter_id!: string;
  @ManyToOne(() => User, { onDelete: 'RESTRICT' }) @JoinColumn({ name: 'counter_id' }) counter?: User;
  @Column({ type: 'uuid' }) created_by_id!: string;
  @ManyToOne(() => User, { onDelete: 'RESTRICT' }) @JoinColumn({ name: 'created_by_id' }) created_by?: User;
  @Column({ type: 'uuid', nullable: true }) submitted_by_id!: string | null;
  @Column({ type: 'uuid', nullable: true }) reviewed_by_id!: string | null;
  @Column({ type: 'uuid', nullable: true }) approved_by_id!: string | null;
  @Column({ type: 'varchar', length: 100, nullable: true }) client_request_id!: string | null;
  @Column({ type: 'text', nullable: true }) notes!: string | null;
  @Column({ type: 'text', nullable: true }) review_note!: string | null;
  @Column({ type: 'text', nullable: true }) rejection_reason!: string | null;
  @Column({ type: 'text', nullable: true }) cancellation_reason!: string | null;
  @Column({ type: 'timestamptz', nullable: true }) submitted_at!: Date | null;
  @Column({ type: 'timestamptz', nullable: true }) approved_at!: Date | null;
  @Column({ type: 'timestamptz', nullable: true }) applied_at!: Date | null;
  @CreateDateColumn({ type: 'timestamptz' }) created_at!: Date;
  @UpdateDateColumn({ type: 'timestamptz' }) updated_at!: Date;
}
