import { useEffect } from "react";
import { useDispatch, useSelector } from "react-redux";
import { Routes, Route, Navigate } from "react-router-dom";
import LoginPage from "./pages/LoginPage";
import DashboardDemo from "./pages/DashboardDemo";
import ProductsList from "./pages/ProductsList";
import ProductDetail from "./pages/ProductDetail";
import ProductCreate from "./pages/ProductCreate";
import ProductEdit from "./pages/ProductEdit";
import BarcodeLabels from "./pages/BarcodeLabels";
import ManageBrands from "./pages/ManageBrands";
import ManageCategories from "./pages/ManageCategories";
import RoleProtectedRoute from "./components/auth/RoleProtectedRoute";
import ProtectedRoute from "./components/auth/ProtectedRoute";
import AppLayout from "./components/layout/AppLayout";
import TerminalLayout from "./components/layout/TerminalLayout";
import BranchContextGuard from "./components/pos/BranchContextGuard";
import PosTerminal from "./pages/PosTerminal";
import PhonesToCheck from "./pages/PhonesToCheck";
import RecentSales from "./pages/RecentSales";
import SaleDetail from "./pages/SaleDetail";
import CashDays from "./pages/CashDays";
import SalesArea from "./components/layout/SalesArea";
import SalesOverview from "./pages/SalesOverview";
import Customers from "./pages/Customers";
import CustomerDetail from "./pages/CustomerDetail";
import Suppliers from "./pages/Suppliers";
import InventoryOverview from "./pages/InventoryOverview";
import StockReports from "./pages/StockReports";
import InventoryMovementHistory from "./pages/InventoryMovementHistory";
import ProductUnits from "./pages/ProductUnits";
import ProductUnitDetail from "./pages/ProductUnitDetail";
import Users from "./pages/Users";
import StockPurchases from "./pages/StockPurchases";
import StockPurchaseCreate from "./pages/StockPurchaseCreate";
import StockPurchaseDetail from "./pages/StockPurchaseDetail";
import SupplierReturns from "./pages/SupplierReturns";
import SupplierReturnCreate from "./pages/SupplierReturnCreate";
import SupplierReturnDetail from "./pages/SupplierReturnDetail";
import StockReconciliations from "./pages/StockReconciliations";
import StockReconciliationCreate from "./pages/StockReconciliationCreate";
import StockReconciliationDetail from "./pages/StockReconciliationDetail";
import { restoreSession } from "./store/slices/authSlice";
import { fetchBranches } from "./store/slices/branchesSlice";

function App() {
  const dispatch = useDispatch();
  const { initialized, loading, isAuthenticated } = useSelector(
    (state) => state.auth,
  );
  const branchesInitialized = useSelector(
    (state) => state.branches.initialized,
  );

  // Try to restore session on app load — hits /auth/me via cookies.
  // If valid, populates auth state; if 401, silently marks as logged out.
  useEffect(() => {
    dispatch(restoreSession());
  }, [dispatch]);

  // Load branches once, after auth is established. Branches are app-wide
  // reference data now (header selector, product forms, stock UI), so it
  // makes sense to fetch them at the shell level rather than page-by-page.
  //
  // Gated on isAuthenticated to avoid a guaranteed 401 during the brief
  // window between mount and restoreSession resolving. Page-level dispatches
  // in ProductsList/ProductCreate/ProductEdit remain as defensive no-ops —
  // by the time those pages mount, branches are almost always already
  // initialized here.
  useEffect(() => {
    if (isAuthenticated && !branchesInitialized) {
      dispatch(fetchBranches());
    }
  }, [dispatch, isAuthenticated, branchesInitialized]);

  // Guard against browser back-forward cache (bfcache) restoring an
  // authenticated page after logout.
  //
  // Browsers cache the FROZEN DOM of pages when the user navigates away.
  // On Back, they restore the cached page without re-running React. That
  // means a logged-out user pressing Back could briefly see the previous
  // logged-in page — a real data leak on shared devices.
  //
  // On pageshow with event.persisted=true, the page came from bfcache.
  // We force a full reload so ProtectedRoute runs and redirects to login.
  useEffect(() => {
    const handlePageShow = (event) => {
      if (event.persisted) {
        window.location.reload();
      }
    };
    window.addEventListener("pageshow", handlePageShow);
    return () => window.removeEventListener("pageshow", handlePageShow);
  }, []);

  // Show loading screen while restoring session
  if (!initialized && loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-900">
        <div className="text-center">
          <div className="w-12 h-12 border-4 border-cyan-400 border-t-transparent rounded-full animate-spin mx-auto mb-4"></div>
          <p className="text-slate-300">Loading...</p>
        </div>
      </div>
    );
  }

  return (
    <Routes>
      {/* Public routes — no layout, standalone pages */}
      <Route path="/login" element={<LoginPage />} />

      {/* Default redirect */}
      <Route path="/" element={<Navigate to="/dashboard" replace />} />

      {/*
        Protected routes wrapped in AppLayout.
        The parent route's element is <ProtectedRoute><AppLayout /></ProtectedRoute>,
        and AppLayout contains an <Outlet /> where each child route's element
        renders. Child routes inherit the AppLayout shell (header + sidebar)
        automatically — no need to wrap each one.
      */}
      <Route
        element={
          <ProtectedRoute>
            <AppLayout />
          </ProtectedRoute>
        }
      >
        <Route path="/dashboard" element={<DashboardDemo />} />
        <Route path="/products" element={<ProductsList />} />
        <Route
          path="/barcode-labels"
          element={
            <RoleProtectedRoute allowedRoles={["admin", "manager"]}>
              <BarcodeLabels />
            </RoleProtectedRoute>
          }
        />
        {/*
          IMPORTANT: /products/new MUST be defined before /products/:id.
          Otherwise React Router matches "new" as a UUID param and renders
          ProductDetail with id="new".
        */}
        <Route
          path="/products/new"
          element={
            <RoleProtectedRoute allowedRoles={["admin"]}>
              <ProductCreate />
            </RoleProtectedRoute>
          }
        />
        <Route path="/products/:id" element={<ProductDetail />} />
        <Route
          path="/products/:id/edit"
          element={
            <RoleProtectedRoute allowedRoles={["admin"]}>
              <ProductEdit />
            </RoleProtectedRoute>
          }
        />

        <Route path="/brands" element={<ManageBrands />} />
        <Route path="/categories" element={<ManageCategories />} />
        <Route path="/customers" element={<Customers />} />
        <Route path="/customers/:id" element={<CustomerDetail />} />
        <Route path="/suppliers" element={<Suppliers />} />
        {/* Users (Task 2.4): admins only; the backend refuses everyone else */}
        <Route
          path="/users"
          element={
            <RoleProtectedRoute allowedRoles={["admin"]}>
              <Users />
            </RoleProtectedRoute>
          }
        />
        <Route
          path="/stock-purchases"
          element={
            <RoleProtectedRoute allowedRoles={["admin", "manager"]}>
              <StockPurchases />
            </RoleProtectedRoute>
          }
        />
        <Route
          path="/stock-purchases/new"
          element={
            <RoleProtectedRoute allowedRoles={["admin", "manager"]}>
              <StockPurchaseCreate />
            </RoleProtectedRoute>
          }
        />
        <Route
          path="/stock-purchases/:id"
          element={
            <RoleProtectedRoute allowedRoles={["admin", "manager"]}>
              <StockPurchaseDetail />
            </RoleProtectedRoute>
          }
        />
        <Route path="/supplier-returns" element={<SupplierReturns />} />
        <Route
          path="/supplier-returns/new"
          element={
            <RoleProtectedRoute allowedRoles={["admin", "manager"]}>
              <SupplierReturnCreate />
            </RoleProtectedRoute>
          }
        />
        <Route path="/supplier-returns/:id" element={<SupplierReturnDetail />} />
        <Route
          path="/inventory"
          element={
            <RoleProtectedRoute allowedRoles={["admin", "manager"]}>
              <InventoryOverview />
            </RoleProtectedRoute>
          }
        />
        <Route
          path="/stock-reports"
          element={
            <RoleProtectedRoute allowedRoles={["admin", "manager"]}>
              <StockReports />
            </RoleProtectedRoute>
          }
        />
        <Route
          path="/inventory/movements"
          element={
            <RoleProtectedRoute allowedRoles={["admin", "manager"]}>
              <InventoryMovementHistory />
            </RoleProtectedRoute>
          }
        />
        <Route
          path="/inventory/units"
          element={
            <RoleProtectedRoute allowedRoles={["admin", "manager"]}>
              <ProductUnits />
            </RoleProtectedRoute>
          }
        />
        <Route
          path="/inventory/units/:id"
          element={
            <RoleProtectedRoute allowedRoles={["admin", "manager"]}>
              <ProductUnitDetail />
            </RoleProtectedRoute>
          }
        />
        <Route path="/inventory/reconciliation" element={<RoleProtectedRoute allowedRoles={["admin", "manager"]}><StockReconciliations /></RoleProtectedRoute>} />
        <Route path="/inventory/reconciliation/new" element={<RoleProtectedRoute allowedRoles={["admin", "manager"]}><StockReconciliationCreate /></RoleProtectedRoute>} />
        <Route path="/inventory/reconciliation/:id" element={<RoleProtectedRoute allowedRoles={["admin", "manager"]}><StockReconciliationDetail /></RoleProtectedRoute>} />
        <Route element={<SalesArea />}>
          <Route
            path="/sales"
            element={<SalesOverview />}
          />
          <Route path="/sales/history" element={<RecentSales salesPath="/sales/history" exitPath="/sales" exitLabel="Sales overview" />} />
          <Route path="/sales/history/:id" element={<SaleDetail salesPath="/sales/history" requireOpenDay />} />
          <Route path="/cash-days" element={<CashDays />} />
          <Route path="/cash-days/:id" element={<CashDays />} />
        </Route>
      </Route>

      {/*
        POS terminal — full-screen TerminalLayout instead of AppLayout.
        BranchContextGuard sits outside the layout so the terminal never
        renders without a resolved branch (admins pick one first).
      */}
      <Route
        element={
          <ProtectedRoute>
            <RoleProtectedRoute allowedRoles={["admin", "manager", "cashier"]}>
              <BranchContextGuard>
                <TerminalLayout />
              </BranchContextGuard>
            </RoleProtectedRoute>
          </ProtectedRoute>
        }
      >
        <Route path="/pos" element={<PosTerminal />} />
        {/* Recent sales and a sale's detail (P6-1) */}
        <Route path="/pos/sales" element={<RecentSales />} />
        <Route path="/pos/sales/:id" element={<SaleDetail />} />
        {/* Phones to check (P7-7): admins and managers; a cashier lands back on /pos */}
        <Route
          path="/pos/inspection"
          element={
            <RoleProtectedRoute allowedRoles={["admin", "manager"]} fallbackPath="/pos">
              <PhonesToCheck />
            </RoleProtectedRoute>
          }
        />
      </Route>

      {/* 404 fallback */}
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}

export default App;
