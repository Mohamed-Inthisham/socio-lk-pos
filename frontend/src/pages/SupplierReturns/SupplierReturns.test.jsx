import { beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import SupplierReturns from "./index";
import { authState, branchesState, renderWithProviders } from "../../test/renderWithProviders";
import { adminUser, cashierUser, mainShop } from "../../test/fixtures";
import * as authService from "../../services/authService";
import * as supplierReturnsService from "../../services/supplierReturnsService";

vi.mock("../../services/authService", () => ({ getCurrentUser: vi.fn() }));
vi.mock("../../services/supplierReturnsService", async (importOriginal) => ({ ...(await importOriginal()), listSupplierReturns: vi.fn() }));

const returnRow = { id: "return-1", return_number: "SR-ABCD1234", reason_code: "DAMAGED", returned_quantity: 1, created_at: "2026-12-01T10:00:00Z", created_by: { full_name: "Manager" }, purchase: { purchase_number: "SP-1001", supplier: { name: "Supplier" }, branch: { name: "Main Shop" } } };

beforeEach(() => { vi.resetAllMocks(); authService.getCurrentUser.mockResolvedValue({ user: adminUser }); supplierReturnsService.listSupplierReturns.mockResolvedValue({ data: [returnRow], meta: { page: 1, limit: 20, total: 1, totalPages: 1 } }); });

describe("SupplierReturns page", () => {
  it("loads and displays return history with a detail action", async () => {
    renderWithProviders(<SupplierReturns />, { route: "/supplier-returns", preloadedState: { auth: authState(adminUser), branches: branchesState([mainShop]) } });
    expect(await screen.findByRole("heading", { name: "Supplier returns" })).toBeInTheDocument();
    expect((await screen.findAllByText("SR-ABCD1234")).length).toBeGreaterThan(0);
    expect(screen.getByRole("cell", { name: "1" })).toBeInTheDocument();
    expect((await screen.findAllByRole("button", { name: "View" })).length).toBeGreaterThan(0);
    await waitFor(() => expect(supplierReturnsService.listSupplierReturns).toHaveBeenCalled());
  });

  it("does not show the create action to Cashier", async () => {
    authService.getCurrentUser.mockResolvedValue({ user: cashierUser });
    supplierReturnsService.listSupplierReturns.mockResolvedValue({ data: [], meta: { page: 1, limit: 20, total: 0, totalPages: 0 } });
    renderWithProviders(<SupplierReturns />, { route: "/supplier-returns", preloadedState: { auth: authState(cashierUser), branches: branchesState([mainShop]) } });
    expect(await screen.findByRole("heading", { name: "Supplier returns" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "New supplier return" })).not.toBeInTheDocument();
  });

  it("sends search and reason filters to the paginated API", async () => {
    const user = userEvent.setup();
    renderWithProviders(<SupplierReturns />, { route: "/supplier-returns", preloadedState: { auth: authState(adminUser), branches: branchesState([mainShop]) } });
    await screen.findByRole("heading", { name: "Supplier returns" });
    await user.type(screen.getByRole("searchbox", { name: "Search supplier returns" }), "SP-1001");
    await user.selectOptions(screen.getByRole("combobox", { name: "Filter by reason" }), "DAMAGED");
    await waitFor(() => expect(supplierReturnsService.listSupplierReturns).toHaveBeenLastCalledWith(expect.objectContaining({ page: 1, search: "SP-1001", reasonCode: "DAMAGED" })));
  });
});
