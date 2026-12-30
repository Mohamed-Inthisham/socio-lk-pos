import { vi } from "vitest";
import api from "./api";
import { acknowledgeReconciliationUnit, cancelReconciliation, pooledCountReconciliationProduct, recountReconciliationProduct } from "./stockReconciliationService";

vi.mock("./api", () => ({ default: { get: vi.fn(), post: vi.fn(), patch: vi.fn() } }));

describe("stock reconciliation service endpoints", () => {
  beforeEach(() => vi.clearAllMocks());

  it("uses dedicated pooled-count and recount endpoints", async () => {
    api.patch.mockResolvedValue({ data: { id: "r" } }); api.post.mockResolvedValue({ data: { id: "r" } });
    await pooledCountReconciliationProduct("r", "p", { pooled_counted_quantity: 2 });
    await recountReconciliationProduct("r", "p", { note: "refresh" });
    expect(api.patch).toHaveBeenCalledWith("/stock-reconciliations/r/products/p/pooled-count", { pooled_counted_quantity: 2 });
    expect(api.post).toHaveBeenCalledWith("/stock-reconciliations/r/products/p/recount", { note: "refresh" });
  });

  it("keeps acknowledgement and cancellation on explicit workflow endpoints", async () => {
    api.post.mockResolvedValue({ data: { id: "r" } });
    await acknowledgeReconciliationUnit("r", "u", { reason: "verified" }); await cancelReconciliation("r", { reason: "no longer needed" });
    expect(api.post).toHaveBeenNthCalledWith(1, "/stock-reconciliations/r/units/u/acknowledge", { reason: "verified" });
    expect(api.post).toHaveBeenNthCalledWith(2, "/stock-reconciliations/r/cancel", { reason: "no longer needed" });
  });
});
