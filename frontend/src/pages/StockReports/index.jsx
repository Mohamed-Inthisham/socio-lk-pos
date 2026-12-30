import InventoryOverview from "../InventoryOverview";

/**
 * Stock Reports Stage 1 uses the existing stock overview query and table.
 * InventoryOverview owns the filters, pagination, stock classification and
 * safe selling-price-only response rendering; this page provides the
 * dedicated report route without duplicating any inventory logic.
 */
export default function StockReports() {
  return <InventoryOverview reportMode />;
}
