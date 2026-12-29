import { beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import SupplierReturnCreate from "./index";
import { authState, branchesState, renderWithProviders } from "../../test/renderWithProviders";
import { adminUser, mainShop } from "../../test/fixtures";
import * as stockPurchasesService from "../../services/stockPurchasesService";
import * as supplierReturnsService from "../../services/supplierReturnsService";
import * as requestId from "../../utils/requestId";

vi.mock("../../services/stockPurchasesService", async (importOriginal) => ({ ...(await importOriginal()), listStockPurchases: vi.fn() }));
vi.mock("../../services/supplierReturnsService", async (importOriginal) => ({ ...(await importOriginal()), getPurchaseReturnableItems: vi.fn(), createSupplierReturn: vi.fn() }));
vi.mock("../../utils/requestId", () => ({ newClientRequestId: vi.fn() }));

const purchase = { id: "purchase-1", purchase_number: "SP-1001", supplier: { name: "Supplier" }, branch: { name: "Main Shop" } };
const returnable = { purchase, items: [{ stock_purchase_item_id: "item-1", product: { name: "Phone", sku: "SKU-1", tracking_method: "SERIAL_NUMBER" }, returnable_quantity: 3, remaining_pooled_quantity: 2, eligible: true, units: [{ id: "unit-1", serial_number: "SERIAL-1", imei_number: null, status: "IN_STOCK", eligible: true }] }] };

beforeEach(() => { vi.resetAllMocks(); requestId.newClientRequestId.mockReturnValue("request-1"); stockPurchasesService.listStockPurchases.mockResolvedValue([purchase]); supplierReturnsService.getPurchaseReturnableItems.mockResolvedValue(returnable); supplierReturnsService.createSupplierReturn.mockResolvedValue({ supplierReturn: { id: "return-1" }, replayed: false }); });

describe("SupplierReturnCreate", () => {
  it("loads returnable items and enforces identified plus unidentified quantity", async () => {
    const user = userEvent.setup();
    renderWithProviders(<SupplierReturnCreate />, { route: "/supplier-returns/new?purchaseId=purchase-1", preloadedState: { auth: authState(adminUser), branches: branchesState([mainShop]) } });
    expect(await screen.findByText("Phone")).toBeInTheDocument();
    expect(screen.getByText(/Identified 0 \+ unidentified 0 = requested 0/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Review return" })).toBeDisabled();
    await user.click(screen.getByText(/SERIAL-1/));
    expect(screen.getByRole("button", { name: "Review return" })).not.toBeDisabled();
  });

  it("keeps one client request id through review and submission", async () => {
    const user = userEvent.setup();
    renderWithProviders(<SupplierReturnCreate />, { route: "/supplier-returns/new?purchaseId=purchase-1", preloadedState: { auth: authState(adminUser), branches: branchesState([mainShop]) } });
    await screen.findByText("Phone");
    await user.click(screen.getByText(/SERIAL-1/));
    await user.click(screen.getByRole("button", { name: "Review return" }));
    await user.click(screen.getByRole("button", { name: "Submit return" }));
    await waitFor(() => expect(supplierReturnsService.createSupplierReturn).toHaveBeenCalledWith(expect.objectContaining({ client_request_id: "request-1", items: [expect.objectContaining({ product_unit_ids: ["unit-1"], quantity: 1, pooled_quantity: 0 })] })));
  });

  it("rejects unidentified quantity above the remaining amount", async () => {
    const user = userEvent.setup();
    renderWithProviders(<SupplierReturnCreate />, { route: "/supplier-returns/new?purchaseId=purchase-1", preloadedState: { auth: authState(adminUser), branches: branchesState([mainShop]) } });
    await screen.findByText("Phone");
    await user.clear(screen.getByRole("spinbutton", { name: "Quantity" }));
    await user.type(screen.getByRole("spinbutton", { name: "Quantity" }), "3");
    await user.clear(screen.getByRole("spinbutton", { name: "Unidentified quantity" }));
    await user.type(screen.getByRole("spinbutton", { name: "Unidentified quantity" }), "3");
    expect(screen.getByRole("button", { name: "Review return" })).toBeDisabled();
    expect(screen.getByRole("spinbutton", { name: "Unidentified quantity" })).toHaveAttribute("max", "2");
  });

  it("accepts unidentified quantity at the remaining limit", async () => {
    const user = userEvent.setup();
    renderWithProviders(<SupplierReturnCreate />, { route: "/supplier-returns/new?purchaseId=purchase-1", preloadedState: { auth: authState(adminUser), branches: branchesState([mainShop]) } });
    await screen.findByText("Phone");
    await user.clear(screen.getByRole("spinbutton", { name: "Quantity" }));
    await user.type(screen.getByRole("spinbutton", { name: "Quantity" }), "2");
    await user.clear(screen.getByRole("spinbutton", { name: "Unidentified quantity" }));
    await user.type(screen.getByRole("spinbutton", { name: "Unidentified quantity" }), "2");
    expect(screen.getByRole("button", { name: "Review return" })).not.toBeDisabled();
  });

  it("rejects unidentified quantity when the remaining amount is zero", async () => {
    const user = userEvent.setup();
    supplierReturnsService.getPurchaseReturnableItems.mockResolvedValue({ ...returnable, items: [{ ...returnable.items[0], remaining_pooled_quantity: 0 }] });
    renderWithProviders(<SupplierReturnCreate />, { route: "/supplier-returns/new?purchaseId=purchase-1", preloadedState: { auth: authState(adminUser), branches: branchesState([mainShop]) } });
    await screen.findByText("Phone");
    await user.clear(screen.getByRole("spinbutton", { name: "Quantity" }));
    await user.type(screen.getByRole("spinbutton", { name: "Quantity" }), "1");
    await user.clear(screen.getByRole("spinbutton", { name: "Unidentified quantity" }));
    await user.type(screen.getByRole("spinbutton", { name: "Unidentified quantity" }), "1");
    expect(screen.getByRole("button", { name: "Review return" })).toBeDisabled();
  });

  it("rejects pooled quantities when remaining pooled quantity is missing", async () => {
    const user = userEvent.setup();
    const itemWithoutRemaining = { ...returnable.items[0] };
    delete itemWithoutRemaining.remaining_pooled_quantity;
    supplierReturnsService.getPurchaseReturnableItems.mockResolvedValue({ ...returnable, items: [itemWithoutRemaining] });
    renderWithProviders(<SupplierReturnCreate />, { route: "/supplier-returns/new?purchaseId=purchase-1", preloadedState: { auth: authState(adminUser), branches: branchesState([mainShop]) } });
    await screen.findByText("Phone");
    await user.clear(screen.getByRole("spinbutton", { name: "Quantity" }));
    await user.type(screen.getByRole("spinbutton", { name: "Quantity" }), "1");
    await user.clear(screen.getByRole("spinbutton", { name: "Unidentified quantity" }));
    await user.type(screen.getByRole("spinbutton", { name: "Unidentified quantity" }), "1");
    expect(screen.getByRole("button", { name: "Review return" })).toBeDisabled();
  });

  it.each([
    ["null", null],
    ["empty string", ""],
    ["malformed string", "not-a-number"],
    ["negative value", -1],
    ["non-integer value", 1.5],
  ])("rejects %s remaining pooled quantity", async (_label, remaining) => {
    const user = userEvent.setup();
    supplierReturnsService.getPurchaseReturnableItems.mockResolvedValue({ ...returnable, items: [{ ...returnable.items[0], remaining_pooled_quantity: remaining }] });
    renderWithProviders(<SupplierReturnCreate />, { route: "/supplier-returns/new?purchaseId=purchase-1", preloadedState: { auth: authState(adminUser), branches: branchesState([mainShop]) } });
    await screen.findByText("Phone");
    await user.clear(screen.getByRole("spinbutton", { name: "Quantity" }));
    await user.type(screen.getByRole("spinbutton", { name: "Quantity" }), "1");
    await user.clear(screen.getByRole("spinbutton", { name: "Unidentified quantity" }));
    await user.type(screen.getByRole("spinbutton", { name: "Unidentified quantity" }), "1");
    expect(screen.getByRole("button", { name: "Review return" })).toBeDisabled();
  });

  it("accepts a numeric-string remaining pooled quantity at the exact limit", async () => {
    const user = userEvent.setup();
    supplierReturnsService.getPurchaseReturnableItems.mockResolvedValue({ ...returnable, items: [{ ...returnable.items[0], remaining_pooled_quantity: "2" }] });
    renderWithProviders(<SupplierReturnCreate />, { route: "/supplier-returns/new?purchaseId=purchase-1", preloadedState: { auth: authState(adminUser), branches: branchesState([mainShop]) } });
    await screen.findByText("Phone");
    await user.clear(screen.getByRole("spinbutton", { name: "Quantity" }));
    await user.type(screen.getByRole("spinbutton", { name: "Quantity" }), "2");
    await user.clear(screen.getByRole("spinbutton", { name: "Unidentified quantity" }));
    await user.type(screen.getByRole("spinbutton", { name: "Unidentified quantity" }), "2");
    expect(screen.getByRole("button", { name: "Review return" })).not.toBeDisabled();
  });

  it("accepts zero remaining pooled quantity when unidentified quantity is zero", async () => {
    const user = userEvent.setup();
    supplierReturnsService.getPurchaseReturnableItems.mockResolvedValue({ ...returnable, items: [{ ...returnable.items[0], remaining_pooled_quantity: 0 }] });
    renderWithProviders(<SupplierReturnCreate />, { route: "/supplier-returns/new?purchaseId=purchase-1", preloadedState: { auth: authState(adminUser), branches: branchesState([mainShop]) } });
    await screen.findByText("Phone");
    await user.click(screen.getByText(/SERIAL-1/));
    expect(screen.getByRole("button", { name: "Review return" })).not.toBeDisabled();
  });
});
