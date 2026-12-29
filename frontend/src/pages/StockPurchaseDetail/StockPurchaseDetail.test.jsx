import { vi } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Route, Routes, useNavigate } from "react-router-dom";
import StockPurchaseDetail from "./index";
import * as stockPurchasesService from "../../services/stockPurchasesService";
import * as supplierReturnsService from "../../services/supplierReturnsService";
import { renderWithProviders } from "../../test/renderWithProviders";

vi.mock("../../services/stockPurchasesService");
vi.mock("../../services/supplierReturnsService", () => ({
  listPurchaseSupplierReturns: vi.fn(),
  getPurchaseReturnableItems: vi.fn(),
}));

const purchase = {
  id: "purchase-1",
  purchase_number: "SP-0000ABCD",
  supplier_invoice_number: null,
  total_amount: "2000.00",
  purchase_date: "2026-11-02",
  notes: null,
  supplier: { id: "supplier-1", name: "Colombo Wholesale" },
  branch: { id: "branch-main", name: "Main Shop" },
  created_by: { id: "user-manager", full_name: "Nimal Silva" },
  items: [
    {
      id: "line-1",
      product_name_snapshot: "UGREEN Cable",
      product_sku_snapshot: "SKU-CABLE",
      quantity: 5,
      unit_buying_price: "400.00",
      unit_selling_price: null,
      line_total: "2000.00",
      imei_numbers: [],
      serial_numbers: [],
    },
  ],
  payments: [],
};

const NOTICE = "This purchase was already recorded. Showing the existing purchase.";
const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};

const renderAt = (route) =>
  renderWithProviders(
    <Routes>
      <Route path="/stock-purchases/:id" element={<StockPurchaseDetail />} />
    </Routes>,
    { route },
  );

const ChangePurchase = () => {
  const navigate = useNavigate();
  return <button type="button" onClick={() => navigate("/stock-purchases/purchase-2")}>Change purchase</button>;
};

describe("StockPurchaseDetail: already-recorded notice (Phase 1 T1c)", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    stockPurchasesService.getStockPurchase.mockResolvedValue(purchase);
    supplierReturnsService.listPurchaseSupplierReturns.mockResolvedValue({ data: [], meta: { page: 1, limit: 50, total: 0, totalPages: 0 } });
    supplierReturnsService.getPurchaseReturnableItems.mockResolvedValue({ items: [] });
  });

  it("shows the notice when the create page found the purchase already recorded (200)", async () => {
    renderAt({ pathname: "/stock-purchases/purchase-1", state: { alreadyRecorded: true } });

    await screen.findByRole("heading", { name: "SP-0000ABCD" });
    expect(screen.getByRole("status")).toHaveTextContent(NOTICE);
  });

  it("shows no notice for a purchase opened any other way", async () => {
    renderAt("/stock-purchases/purchase-1");

    await screen.findByRole("heading", { name: "SP-0000ABCD" });
    expect(screen.queryByText(NOTICE)).not.toBeInTheDocument();
  });

  it("shows a history error and retries it without hiding returnable data", async () => {
    const user = userEvent.setup();
    supplierReturnsService.listPurchaseSupplierReturns.mockRejectedValue(new Error("history unavailable"));
    supplierReturnsService.getPurchaseReturnableItems.mockResolvedValue({ items: [{ stock_purchase_item_id: "line-1", product: { name: "UGREEN Cable" }, returned_quantity: 1, remaining_quantity: 4 }] });
    renderAt("/stock-purchases/purchase-1");
    await screen.findByRole("heading", { name: "SP-0000ABCD" });
    expect(await screen.findByText("Couldn't load supplier return history.")).toBeInTheDocument();
    expect(screen.getByText(/Returned 1/)).toBeInTheDocument();
    supplierReturnsService.listPurchaseSupplierReturns.mockResolvedValueOnce({ data: [], meta: { page: 1, limit: 50, total: 0, totalPages: 0 } });
    const historyCalls = supplierReturnsService.listPurchaseSupplierReturns.mock.calls.length;
    const returnableCalls = supplierReturnsService.getPurchaseReturnableItems.mock.calls.length;
    await user.click(screen.getByRole("button", { name: "Retry supplier return history" }));
    await waitFor(() => expect(screen.getByText("No supplier returns have been recorded.")).toBeInTheDocument());
    expect(supplierReturnsService.listPurchaseSupplierReturns.mock.calls.length).toBe(historyCalls + 1);
    expect(supplierReturnsService.getPurchaseReturnableItems.mock.calls.length).toBe(returnableCalls);
  });

  it("shows a returnable-items error and retries it independently", async () => {
    const user = userEvent.setup();
    supplierReturnsService.listPurchaseSupplierReturns.mockResolvedValue({ data: [{ id: "return-1", return_number: "SR-1", reason_code: "DAMAGED", created_at: "2026-11-02" }], meta: { page: 1, limit: 50, total: 1, totalPages: 1 } });
    supplierReturnsService.getPurchaseReturnableItems.mockRejectedValue(new Error("returnable unavailable"));
    renderAt("/stock-purchases/purchase-1");
    await screen.findByRole("heading", { name: "SP-0000ABCD" });
    expect(await screen.findByText("Couldn't load returnable inventory.")).toBeInTheDocument();
    expect(screen.getByText("SR-1")).toBeInTheDocument();
    supplierReturnsService.getPurchaseReturnableItems.mockResolvedValueOnce({ items: [] });
    const historyCalls = supplierReturnsService.listPurchaseSupplierReturns.mock.calls.length;
    const returnableCalls = supplierReturnsService.getPurchaseReturnableItems.mock.calls.length;
    await user.click(screen.getByRole("button", { name: "Retry returnable inventory" }));
    await waitFor(() => expect(screen.getByText("No returnable inventory is available.")).toBeInTheDocument());
    expect(supplierReturnsService.getPurchaseReturnableItems.mock.calls.length).toBe(returnableCalls + 1);
    expect(supplierReturnsService.listPurchaseSupplierReturns.mock.calls.length).toBe(historyCalls);
  });

  it("keeps previously loaded history visible when a retry fails", async () => {
    const user = userEvent.setup();
    const history = { data: [{ id: "return-1", return_number: "SR-1", reason_code: "DAMAGED", created_at: "2026-11-02" }], meta: { page: 1, limit: 50, total: 1, totalPages: 1 } };
    supplierReturnsService.listPurchaseSupplierReturns.mockResolvedValueOnce(history).mockRejectedValue(new Error("history unavailable"));
    supplierReturnsService.getPurchaseReturnableItems.mockResolvedValue({ items: [] });
    renderWithProviders(<><Routes><Route path="/stock-purchases/:id" element={<StockPurchaseDetail />} /></Routes><ChangePurchase /></>, { route: "/stock-purchases/purchase-1" });
    await screen.findByText("SR-1");
    await user.click(screen.getByRole("button", { name: "Change purchase" }));
    await screen.findByText("Couldn't load supplier return history.");
    supplierReturnsService.listPurchaseSupplierReturns.mockRejectedValueOnce(new Error("history retry failed"));
    await user.click(screen.getByRole("button", { name: "Retry supplier return history" }));
    expect(await screen.findByText("Couldn't load supplier return history.")).toBeInTheDocument();
    expect(screen.getByText("SR-1")).toBeInTheDocument();
  });

  it("keeps previously loaded returnable data visible when a retry fails", async () => {
    const user = userEvent.setup();
    supplierReturnsService.listPurchaseSupplierReturns.mockResolvedValue({ data: [], meta: { page: 1, limit: 50, total: 0, totalPages: 0 } });
    const items = { items: [{ stock_purchase_item_id: "line-1", product: { name: "UGREEN Cable" }, returned_quantity: 1, remaining_quantity: 4 }] };
    supplierReturnsService.getPurchaseReturnableItems.mockResolvedValueOnce(items).mockRejectedValue(new Error("returnable unavailable"));
    renderWithProviders(<><Routes><Route path="/stock-purchases/:id" element={<StockPurchaseDetail />} /></Routes><ChangePurchase /></>, { route: "/stock-purchases/purchase-1" });
    await screen.findByText(/Returned 1/);
    await user.click(screen.getByRole("button", { name: "Change purchase" }));
    await screen.findByText("Couldn't load returnable inventory.");
    supplierReturnsService.getPurchaseReturnableItems.mockRejectedValueOnce(new Error("returnable retry failed"));
    await user.click(screen.getByRole("button", { name: "Retry returnable inventory" }));
    expect(await screen.findByText("Couldn't load returnable inventory.")).toBeInTheDocument();
    expect(screen.getByText(/Returned 1/)).toBeInTheDocument();
  });

  it("ignores an older history success that resolves after the newer purchase succeeds", async () => {
    const user = userEvent.setup();
    const older = deferred();
    const newer = deferred();
    supplierReturnsService.listPurchaseSupplierReturns.mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise);
    supplierReturnsService.getPurchaseReturnableItems.mockResolvedValue({ items: [] });
    renderWithProviders(<><Routes><Route path="/stock-purchases/:id" element={<StockPurchaseDetail />} /></Routes><ChangePurchase /></>, { route: "/stock-purchases/purchase-1" });
    await waitFor(() => expect(supplierReturnsService.listPurchaseSupplierReturns).toHaveBeenCalledTimes(1));
    await user.click(screen.getByRole("button", { name: "Change purchase" }));
    await waitFor(() => expect(supplierReturnsService.listPurchaseSupplierReturns).toHaveBeenCalledTimes(2));
    newer.resolve({ data: [{ id: "new", return_number: "SR-NEW", reason_code: "DAMAGED", created_at: "2026-11-02" }], meta: {} });
    await screen.findByText("SR-NEW");
    older.resolve({ data: [{ id: "old", return_number: "SR-OLD", reason_code: "DAMAGED", created_at: "2026-11-02" }], meta: {} });
    await waitFor(() => expect(screen.queryByText("SR-OLD")).not.toBeInTheDocument());
    expect(screen.getByText("SR-NEW")).toBeInTheDocument();
  });

  it("ignores an older history failure after a newer success", async () => {
    const user = userEvent.setup();
    const older = deferred();
    const newer = deferred();
    supplierReturnsService.listPurchaseSupplierReturns.mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise);
    supplierReturnsService.getPurchaseReturnableItems.mockResolvedValue({ items: [] });
    renderWithProviders(<><Routes><Route path="/stock-purchases/:id" element={<StockPurchaseDetail />} /></Routes><ChangePurchase /></>, { route: "/stock-purchases/purchase-1" });
    await waitFor(() => expect(supplierReturnsService.listPurchaseSupplierReturns).toHaveBeenCalledTimes(1));
    await user.click(screen.getByRole("button", { name: "Change purchase" }));
    await waitFor(() => expect(supplierReturnsService.listPurchaseSupplierReturns).toHaveBeenCalledTimes(2));
    newer.resolve({ data: [{ id: "new", return_number: "SR-NEW", reason_code: "DAMAGED", created_at: "2026-11-02" }], meta: {} });
    await screen.findByText("SR-NEW");
    older.reject(new Error("old request failed"));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.queryByText("Couldn't load supplier return history.")).not.toBeInTheDocument();
    expect(screen.getByText("SR-NEW")).toBeInTheDocument();
  });

  it("invalidates returnable-item requests when the purchase changes", async () => {
    const user = userEvent.setup();
    const older = deferred();
    const newer = deferred();
    supplierReturnsService.listPurchaseSupplierReturns.mockResolvedValue({ data: [], meta: {} });
    supplierReturnsService.getPurchaseReturnableItems.mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise);
    renderWithProviders(<><Routes><Route path="/stock-purchases/:id" element={<StockPurchaseDetail />} /></Routes><ChangePurchase /></>, { route: "/stock-purchases/purchase-1" });
    await waitFor(() => expect(supplierReturnsService.getPurchaseReturnableItems).toHaveBeenCalledTimes(1));
    await user.click(screen.getByRole("button", { name: "Change purchase" }));
    await waitFor(() => expect(supplierReturnsService.getPurchaseReturnableItems).toHaveBeenCalledTimes(2));
    newer.resolve({ items: [{ stock_purchase_item_id: "new", product: { name: "New item" }, returned_quantity: 0, remaining_quantity: 2 }] });
    await screen.findByText("New item");
    older.resolve({ items: [{ stock_purchase_item_id: "old", product: { name: "Old item" }, returned_quantity: 0, remaining_quantity: 1 }] });
    await waitFor(() => expect(screen.queryByText("Old item")).not.toBeInTheDocument());
    expect(screen.getByText("New item")).toBeInTheDocument();
  });
});
