import { Column, CreateDateColumn, Entity, Index, JoinColumn, ManyToOne, PrimaryGeneratedColumn } from 'typeorm';
import { ProductUnit } from '../../product-units/entities/product-unit.entity';
import { User } from '../../users/entities/user.entity';
import { StockReconciliationProduct } from './stock-reconciliation-product.entity';
import { StockReconciliationObservation } from '../enums/stock-reconciliation-observation.enum';

@Entity('stock_reconciliation_units')
@Index('uq_stock_reconciliation_units_unit', ['reconciliation_product_id', 'product_unit_id'], { unique: true, where: 'product_unit_id IS NOT NULL' })
@Index('idx_stock_reconciliation_units_identifier', ['reconciliation_product_id', 'identifier_value'])
export class StockReconciliationUnit {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column({ type: 'uuid' }) reconciliation_product_id!: string;
  @ManyToOne(() => StockReconciliationProduct, { onDelete: 'RESTRICT' }) @JoinColumn({ name: 'reconciliation_product_id' }) reconciliation_product?: StockReconciliationProduct;
  @Column({ type: 'uuid', nullable: true }) product_unit_id!: string | null;
  @ManyToOne(() => ProductUnit, { onDelete: 'RESTRICT', nullable: true }) @JoinColumn({ name: 'product_unit_id' }) product_unit?: ProductUnit | null;
  @Column({ type: 'varchar', length: 20 }) identifier_type!: string;
  @Column({ type: 'varchar', length: 100 }) identifier_value!: string;
  @Column({ type: 'varchar', length: 100, nullable: true }) expected_imei!: string | null;
  @Column({ type: 'varchar', length: 100, nullable: true }) expected_imei_number!: string | null;
  @Column({ type: 'varchar', length: 100, nullable: true }) expected_serial_number!: string | null;
  @Column({ type: 'varchar', length: 20, nullable: true }) expected_status!: string | null;
  @Column({ type: 'varchar', length: 20 }) observation!: StockReconciliationObservation;
  @Column({ type: 'boolean', default: false }) acknowledged!: boolean;
  @Column({ type: 'text', nullable: true }) acknowledgement_reason!: string | null;
  @Column({ type: 'uuid', nullable: true }) acknowledged_by_id!: string | null;
  @ManyToOne(() => User, { onDelete: 'RESTRICT', nullable: true }) @JoinColumn({ name: 'acknowledged_by_id' }) acknowledged_by?: User | null;
  @Column({ type: 'timestamptz', nullable: true }) scanned_at!: Date | null;
  @Column({ type: 'uuid', nullable: true }) scanned_by_id!: string | null;
  @CreateDateColumn({ type: 'timestamptz' }) created_at!: Date;
}
