import { Column, CreateDateColumn, Entity, Index, JoinColumn, ManyToOne, PrimaryGeneratedColumn } from 'typeorm';
import { StockReconciliation } from './stock-reconciliation.entity';
import { User } from '../../users/entities/user.entity';

@Entity('stock_reconciliation_events')
@Index('idx_stock_reconciliation_events_reconciliation', ['reconciliation_id', 'created_at'])
export class StockReconciliationEvent {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column({ type: 'uuid' }) reconciliation_id!: string;
  @ManyToOne(() => StockReconciliation, { onDelete: 'RESTRICT' }) @JoinColumn({ name: 'reconciliation_id' }) reconciliation?: StockReconciliation;
  @Column({ type: 'varchar', length: 40 }) event_type!: string;
  @Column({ type: 'uuid' }) actor_id!: string;
  @ManyToOne(() => User, { onDelete: 'RESTRICT' }) @JoinColumn({ name: 'actor_id' }) actor?: User;
  @Column({ type: 'varchar', length: 20, nullable: true }) from_status!: string | null;
  @Column({ type: 'varchar', length: 20, nullable: true }) to_status!: string | null;
  @Column({ type: 'jsonb', nullable: true }) details!: Record<string, unknown> | null;
  @CreateDateColumn({ type: 'timestamptz' }) created_at!: Date;
}
