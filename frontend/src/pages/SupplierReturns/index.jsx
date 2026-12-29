import { useCallback, useEffect, useMemo, useState } from "react";
import { Eye, Plus, RotateCcw, Search } from "lucide-react";
import { useNavigate } from "react-router-dom";
import Button from "../../components/common/Button";
import InputField from "../../components/common/InputField";
import Table from "../../components/common/Table";
import usePermissions from "../../hooks/usePermissions";
import { listSupplierReturns } from "../../services/supplierReturnsService";

const panel = "rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900";
const reasonLabels = { DAMAGED: "Damaged", DEFECTIVE: "Defective", WRONG_ITEM: "Wrong item", EXCESS_STOCK: "Excess stock", WARRANTY: "Warranty", OTHER: "Other" };
const dateLabel = (value) => value ? new Date(value).toLocaleDateString("en-LK", { year: "numeric", month: "short", day: "numeric" }) : "—";

export default function SupplierReturns() {
  const navigate = useNavigate();
  const { isAdmin, isManager } = usePermissions();
  const [query, setQuery] = useState({ page: 1, limit: 20, search: "", reasonCode: "" });
  const [result, setResult] = useState({ data: [], meta: { page: 1, limit: 20, total: 0, totalPages: 0 } });
  const [status, setStatus] = useState("loading");
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    setStatus("loading"); setError("");
    try {
      const response = await listSupplierReturns({ page: query.page, limit: query.limit, ...(query.reasonCode && { reasonCode: query.reasonCode }) });
      setResult(response); setStatus("ready");
    } catch (err) { setError(err.response?.data?.message || "Couldn’t load supplier returns."); setStatus("error"); }
  }, [query.page, query.limit, query.reasonCode]);
  // The effect synchronizes the page with the backend whenever filters change.
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { load(); }, [load]);

  const rows = useMemo(() => {
    const search = query.search.trim().toLowerCase();
    if (!search) return result.data;
    return result.data.filter((row) => [row.return_number, row.stock_purchase_id, row.purchase?.purchase_number, row.purchase?.supplier?.name, row.purchase?.branch?.name, row.created_by?.full_name].some((value) => String(value || "").toLowerCase().includes(search)));
  }, [result.data, query.search]);
  const columns = useMemo(() => [
    { key: "return_number", header: "Return", primary: true, render: (row) => <span className="font-semibold text-slate-900 dark:text-slate-100">{row.return_number}</span> },
    { key: "purchase", header: "Purchase", render: (row) => row.purchase?.purchase_number || "—" },
    { key: "supplier", header: "Supplier", render: (row) => row.purchase?.supplier?.name || "—" },
    { key: "branch", header: "Branch", render: (row) => row.purchase?.branch?.name || "—" },
    { key: "reason", header: "Reason", render: (row) => reasonLabels[row.reason_code] || row.reason_code },
    { key: "quantity", header: "Returned quantity", align: "right", render: (row) => row.returned_quantity ?? "—" },
    { key: "created_by", header: "Created by", render: (row) => row.created_by?.full_name || "—" },
    { key: "created_at", header: "Created", render: (row) => dateLabel(row.created_at) },
    { key: "view", header: "", align: "right", render: (row) => <Button size="sm" variant="ghost" icon={Eye} label="View" onClick={(event) => { event.stopPropagation(); navigate(`/supplier-returns/${row.id}`); }} /> },
  ], [navigate]);
  const setFilter = (name) => (event) => setQuery((current) => ({ ...current, [name]: event.target.value, page: 1 }));

  return <div className="mx-auto max-w-7xl space-y-5 p-4 sm:p-6">
    <header className="flex flex-wrap items-end justify-between gap-4"><div><h1 className="text-2xl font-semibold">Supplier returns</h1><p className="mt-1 text-sm text-slate-500 dark:text-slate-400">Inventory returned to the original supplier.</p></div>{(isAdmin || isManager) && <Button icon={Plus} label="New supplier return" onClick={() => navigate("/supplier-returns/new")} />}</header>
    <section className={`${panel} overflow-hidden`} aria-label="Supplier return history">
      <div className="flex flex-col gap-3 border-b border-slate-200 p-4 dark:border-slate-800 sm:flex-row sm:items-center"><div className="min-w-0 flex-1"><InputField aria-label="Search supplier returns" name="supplier-return-search" type="search" icon={Search} placeholder="Search return, purchase, supplier or branch" value={query.search} onChange={setFilter("search")} /></div><div className="sm:w-52"><InputField aria-label="Filter by reason" name="supplier-return-reason" type="select" value={query.reasonCode} onChange={setFilter("reasonCode")} options={[{ value: "", label: "All reasons" }, ...Object.entries(reasonLabels).map(([value, label]) => ({ value, label }))]} /></div></div>
      {error && <div className="m-4 space-y-3"><p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700 dark:border-red-900 dark:bg-red-950/30 dark:text-red-300">{error}</p><Button variant="secondary" label="Try again" onClick={load} /></div>}
      {status === "ready" && rows.length === 0 ? <div className="flex flex-col items-center px-5 py-14 text-center"><RotateCcw size={28} className="mb-3 text-slate-400" /><p className="font-medium">{query.search ? "No returns match your search." : "No supplier returns yet."}</p></div> : <Table columns={columns} data={rows} loading={status === "loading"} onRowClick={(row) => navigate(`/supplier-returns/${row.id}`)} emptyMessage="No supplier returns found." ariaLabel="Supplier return history" />}
      {status === "ready" && result.meta?.totalPages > 1 && <div className="flex items-center justify-between border-t border-slate-200 p-4 text-sm dark:border-slate-800"><span className="text-slate-500">Page {result.meta.page} of {result.meta.totalPages}</span><div className="flex gap-2"><Button size="sm" variant="secondary" label="Previous" disabled={result.meta.page <= 1} onClick={() => setQuery((current) => ({ ...current, page: current.page - 1 }))} /><Button size="sm" variant="secondary" label="Next" disabled={result.meta.page >= result.meta.totalPages} onClick={() => setQuery((current) => ({ ...current, page: current.page + 1 }))} /></div></div>}
    </section>
  </div>;
}
