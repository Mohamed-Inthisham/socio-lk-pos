import { IsEnum, IsString, MaxLength } from 'class-validator';

export enum ReconciliationIdentifierType { IMEI = 'IMEI', SERIAL_NUMBER = 'SERIAL_NUMBER' }

export class ScanStockReconciliationDto {
  @IsString() @MaxLength(100) identifier!: string;
  @IsEnum(ReconciliationIdentifierType) identifier_type!: ReconciliationIdentifierType;
}
