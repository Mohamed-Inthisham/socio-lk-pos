export enum StockReconciliationStatus {
  DRAFT = 'DRAFT',
  COUNTING = 'COUNTING',
  SUBMITTED = 'SUBMITTED',
  UNDER_REVIEW = 'UNDER_REVIEW',
  RETURNED = 'RETURNED',
  APPROVED = 'APPROVED',
  APPLIED = 'APPLIED',
  REJECTED = 'REJECTED',
  CANCELLED = 'CANCELLED',
}

export const ACTIVE_RECONCILIATION_STATUSES = [
  StockReconciliationStatus.DRAFT,
  StockReconciliationStatus.COUNTING,
  StockReconciliationStatus.SUBMITTED,
  StockReconciliationStatus.UNDER_REVIEW,
  StockReconciliationStatus.RETURNED,
  StockReconciliationStatus.APPROVED,
] as const;
