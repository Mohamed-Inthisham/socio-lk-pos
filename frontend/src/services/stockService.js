import api from "./api";

/**
 * Stock Service
 *
 * Wraps the /stock endpoints. Stock rows are auto-created at quantity=0 when
 * a product is created, so `createStock` is only used for the rare case of
 * manually seeding a product+branch row that somehow doesn't exist.
 *
 * Adjustment note: PATCH /stock/:id sets an ABSOLUTE quantity, not a delta.
 * If a receiving flow needs "+5 units", the caller must fetch current quantity,
 * add 5, and PATCH the total.
 */

/**
 * List stock rows with optional filters.
 *
 * @param {Object} [filters]
 * @param {string}  [filters.productId]    - Filter to one product's stock across branches
 * @param {string}  [filters.branchId]     - Filter to one branch's stock across products
 * @param {boolean} [filters.lowStockOnly] - Only rows where low_stock_alert=true
 *                                            AND stock tracking is enabled
 * @returns {Promise<Array>} Stock rows with nested product/branch
 */
export const listStock = async (filters = {}) => {
  const params = Object.fromEntries(
    Object.entries(filters).filter(
      ([, v]) => v !== undefined && v !== null && v !== "",
    ),
  );

  const response = await api.get("/stock", {
    params: Object.keys(params).length ? params : undefined,
  });
  return response.data;
};

/**
 * The inventory overview (GET /stock/overview): one row per product with its
 * stock, plus summary figures. Admins and managers only. Carries the selling
 * price only, never a buying or cost price.
 *
 * Empty values are left out (the backend refuses an empty branchId or
 * stockStatus); false stays, so includeInactive=false is sent.
 *
 * @param {Object} [params] - { page?, limit?, branchId?, includeInactive?,
 *   stockStatus?, search? }; an unknown param is a 400
 * @returns {Promise<{data: Array, summary: Object, meta: Object}>}
 */
export const getStockOverview = async (params = {}) => {
  const query = Object.fromEntries(
    Object.entries(params).filter(
      ([, v]) => v !== undefined && v !== null && v !== "",
    ),
  );

  const response = await api.get("/stock/overview", { params: query });
  return response.data;
};

/**
 * Get current stock grouped by product category and brand. The backend uses
 * the same branch scope and stock classification as getStockOverview and
 * deliberately returns all statuses even when a table stockStatus filter is
 * supplied.
 */
export const getStockOverviewBreakdown = async (params = {}) => {
  const query = Object.fromEntries(
    Object.entries(params).filter(
      ([, v]) => v !== undefined && v !== null && v !== "",
    ),
  );

  const response = await api.get("/stock/overview/breakdown", { params: query });
  return response.data;
};

/** Read-only, paginated movement history for Admins and Managers. */
export const getStockMovements = async (filters = {}) => {
  const params = Object.fromEntries(
    Object.entries(filters).filter(
      ([, value]) => value !== undefined && value !== null && value !== "",
    ),
  );
  const response = await api.get("/stock/movements", { params });
  return response.data;
};

/**
 * Get a single stock row by ID.
 *
 * @param {string} id - Stock UUID
 * @returns {Promise<Object>} Stock row with nested product/branch
 */
export const getStock = async (id) => {
  const response = await api.get(`/stock/${id}`);
  return response.data;
};

/**
 * Get all stock rows for one product (one row per branch).
 *
 * Used by the product detail view to show stock levels across every branch.
 *
 * @param {string} productId - Product UUID
 * @returns {Promise<Array>} Stock rows for the product
 */
export const getStockByProduct = async (productId) => {
  const response = await api.get(`/stock/by-product/${productId}`);
  return response.data;
};

/**
 * Manually create a stock row (admin only).
 *
 * Rare — stock rows are auto-created with the product. Use only if a row is
 * genuinely missing (data-migration cleanup, etc). Returns 409 if a row for
 * this product+branch already exists.
 *
 * @param {Object} payload - CreateStockDto shape
 * @returns {Promise<Object>} Newly created stock row
 */
export const createStock = async (payload) => {
  const response = await api.post("/stock", payload);
  return response.data;
};

/**
 * Adjust a stock row (admin only).
 *
 * IMPORTANT: `quantity` is absolute, not a delta. To add stock, the caller
 * must fetch current quantity, add the delta, and PATCH the total.
 *
 * A changed `quantity` goes with `expected_quantity`, the quantity the user
 * saw: if the stock moved meanwhile the backend answers 409
 * STOCK_QUANTITY_CHANGED (with current_quantity) and writes nothing.
 *
 * @param {string} id      - Stock UUID
 * @param {Object} payload - UpdateStockDto (quantity, expected_quantity,
 *                           min_quantity, manage_stock)
 * @returns {Promise<Object>} Updated stock row
 */
export const updateStock = async (id, payload) => {
  const response = await api.patch(`/stock/${id}`, payload);
  return response.data;
};

export const writeOffStock = async (id, payload) => {
  const response = await api.post(`/stock/${id}/write-off`, payload);
  return response.data;
};
