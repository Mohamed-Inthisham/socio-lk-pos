import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Plus, RefreshCw } from "lucide-react";
import Button from "../../components/common/Button";
import Table from "../../components/common/Table";
import Select from "../../components/common/Select";
import { listBranches } from "../../services/branchesService";
import { listReconciliations } from "../../services/stockReconciliationService";
import usePermissions from "../../hooks/usePermissions";

const labels = { DRAFT: "Draft", COUNTING: "Counting", SUBMITTED: "Submitted", UNDER_REVIEW: "Under review", RETURNED: "Returned", APPLIED: "Applied", REJECTED: "Rejected", CANCELLED: "Cancelled" };
export default function StockReconciliations() {
  const navigate = useNavigate(); const { isAdmin } = usePermissions();
  const [rows, setRows] = useState([]); const [branches, setBranches] = useState([]); const [branchId, setBranchId] = useState(""); const [status, setStatus] = useState("loading"); const [error, setError] = useState("");
  const load = useCallback(async () => { setStatus("loading"); try { const result = await listReconciliations({ branchId: branchId || undefined }); setRows(result.data || []); setStatus("ready"); } catch (e) { setError(e.response?.data?.message || "Could not load reconciliations."); setStatus("error"); } }, [branchId]);
  useEffect(() => { listBranches().then(setBranches).catch(() => setBranches([])); }, []);
  // Loading remote data is an intentional external-system synchronization.
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { load(); }, [load]);
  const columns = [{ key: "created_at", header: "Created", render: (r) => new Date(r.created_at).toLocaleString() }, { key: "scope_type", header: "Scope", render: (r) => r.scope_type === "FULL" ? "Full stock count" : "Selected products" }, { key: "branch", header: "Branch", render: (r) => r.branch?.name || r.branch_id }, { key: "status", header: "Status", render: (r) => labels[r.status] || r.status }, { key: "open", header: "", render: (r) => <Link className="text-cyan-700 hover:underline dark:text-cyan-300" to={`/inventory/reconciliation/${r.id}`}>Open</Link> }];
  return <main className="mx-auto min-h-full max-w-7xl space-y-5 p-4 sm:p-6"><header className="flex flex-col justify-between gap-3 sm:flex-row sm:items-start"><div><p className="text-sm text-slate-500">Inventory</p><h1 className="text-2xl font-bold text-slate-950 dark:text-white">Stock reconciliation</h1><p className="mt-1 text-sm text-slate-500">Count physical stock, review differences, and apply approved corrections.</p></div><Button variant="accent" icon={Plus} label="New reconciliation" onClick={() => navigate("/inventory/reconciliation/new")} /></header><section className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-900 sm:flex-row"><Select name="branch" label="Branch" value={branchId} onChange={(e) => setBranchId(e.target.value)} options={[{ value: "", label: isAdmin ? "All branches" : "My branch" }, ...branches.map((b) => ({ value: b.id, label: b.name }))]} /><Button variant="secondary" icon={RefreshCw} label="Refresh" onClick={load} /></section><section className="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-900">{status === "error" ? <div className="p-6 text-red-600" role="alert">{error}</div> : <Table columns={columns} data={rows} loading={status === "loading"} emptyMessage="No reconciliations found." ariaLabel="Stock reconciliations" />}</section></main>;
}
