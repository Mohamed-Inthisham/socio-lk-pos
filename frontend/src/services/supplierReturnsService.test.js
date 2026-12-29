import { beforeEach, describe, expect, it, vi } from "vitest";
import api from "./api";
import { createSupplierReturn, getPurchaseReturnableItems, listPurchaseSupplierReturns, listSupplierReturns } from "./supplierReturnsService";

vi.mock("./api", () => ({ default: { get: vi.fn(), post: vi.fn() } }));

describe("supplierReturnsService", () => {
  beforeEach(() => vi.clearAllMocks());

  it("uses the paginated supplier returns endpoint with filters", async () => {
    api.get.mockResolvedValue({ data: { data: [], meta: { total: 0 } } });
    await expect(listSupplierReturns({ page: 2, limit: 20, reasonCode: "DAMAGED" })).resolves.toEqual({ data: [], meta: { total: 0 } });
    expect(api.get).toHaveBeenCalledWith("/supplier-returns", { params: { page: 2, limit: 20, reasonCode: "DAMAGED" } });
  });

  it("loads returnable items and purchase history from their nested endpoints", async () => {
    api.get.mockResolvedValue({ data: { items: [] } });
    await getPurchaseReturnableItems("purchase-1");
    await listPurchaseSupplierReturns("purchase-1", { page: 1, limit: 50 });
    expect(api.get).toHaveBeenNthCalledWith(1, "/stock-purchases/purchase-1/returnable-items");
    expect(api.get).toHaveBeenNthCalledWith(2, "/stock-purchases/purchase-1/supplier-returns", { params: { page: 1, limit: 50 } });
  });

  it("posts one stable idempotent payload and reports a replay", async () => {
    const payload = { client_request_id: "request-1", stock_purchase_id: "purchase-1", reason_code: "DAMAGED", note: null, items: [] };
    api.post.mockResolvedValue({ status: 200, data: { id: "return-1" } });
    await expect(createSupplierReturn(payload)).resolves.toEqual({ supplierReturn: { id: "return-1" }, replayed: true });
    expect(api.post).toHaveBeenCalledWith("/supplier-returns", payload);
  });
});
