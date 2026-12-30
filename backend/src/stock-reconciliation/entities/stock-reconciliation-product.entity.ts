import { Column, CreateDateColumn, Entity, Index, JoinColumn, ManyToOne, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';
import { Product } from '../../products/entities/product.entity';
import { StockReconciliation } from './stock-reconciliation.entity';
import { TrackingMethod } from '../../products/enums/tracking-method.enum';

@Entity('stock_reconciliation_products')
@Index('uq_stock_reconciliation_products_product', ['reconciliation_id', 'product_id'], { unique: true })
export class StockReconciliationProduct {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column({ type: 'uuid' }) reconciliation_id!: string;
  @ManyToOne(() => StockReconciliation, { onDelete: 'RESTRICT' }) @JoinColumn({ name: 'reconciliation_id' }) reconciliation?: StockReconciliation;
  @Column({ type: 'uuid' }) product_id!: string;
  @ManyToOne(() => Product, { onDelete: 'RESTRICT' }) @JoinColumn({ name: 'product_id' }) product?: Product;
  @Column({ type: 'varchar', length: 20 }) tracking_method_snapshot!: TrackingMethod;
  @Column({ type: 'boolean' }) manage_stock_snapshot!: boolean;
  @Column({ type: 'integer' }) expected_quantity!: number;
  @Column({ type: 'bigint', nullable: true }) expected_movement_seq!: string | null;
  @Column({ type: 'timestamptz', nullable: true }) expected_stock_updated_at!: Date | null;
  @Column({ type: 'integer', default: 0 }) counted_quantity!: number;
  @Column({ type: 'integer', default: 0 }) pooled_counted_quantity!: number;
  @Column({ type: 'varchar', length: 20, default: 'PENDING' }) count_status!: string;
  @Column({ type: 'boolean', default: false }) stock_changed!: boolean;
  @Column({ type: 'text', nullable: true }) review_note!: string | null;
  @Column({ type: 'integer', default: 0 }) revision!: number;
  @CreateDateColumn({ type: 'timestamptz' }) created_at!: Date;
  @UpdateDateColumn({ type: 'timestamptz' }) updated_at!: Date;
}
