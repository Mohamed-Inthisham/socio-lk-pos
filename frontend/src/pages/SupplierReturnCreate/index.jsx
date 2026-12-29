/* eslint-disable react-hooks/set-state-in-effect */
import { useEffect, useMemo, useState } from "react";
import { ArrowLeft, Check, LoaderCircle } from "lucide-react";
import { useNavigate, useSearchParams } from "react-router-dom";
import Button from "../../components/common/Button";
import InputField from "../../components/common/InputField";
import { listStockPurchases } from "../../services/stockPurchasesService";
import { createSupplierReturn, getPurchaseReturnableItems } from "../../services/supplierReturnsService";
import { newClientRequestId } from "../../utils/requestId";

const panel = "rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900";
const reasonLabels = { DAMAGED: "Damaged", DEFECTIVE: "Defective", WRONG_ITEM: "Wrong item", EXCESS_STOCK: "Excess stock", WARRANTY: "Warranty", OTHER: "Other" };

const errorMessage = (error) => error.response?.data?.message || error.message || "Couldn’t complete the supplier return.";

export default function SupplierReturnCreate() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const [purchases, setPurchases] = useState([]);
  const [purchaseId, setPurchaseId] = useState(searchParams.get("purchaseId") || "");
  const [purchaseData, setPurchaseData] = useState(null);
  const [lines, setLines] = useState({});
  const [reason, setReason] = useState("DAMAGED");
  const [note, setNote] = useState("");
  const [step, setStep] = useState("form");
  const [status, setStatus] = useState("idle");
  const [error, setError] = useState("");
  const [clientRequestId] = useState(() => newClientRequestId());

  useEffect(() => { listStockPurchases().then(setPurchases).catch(() => setPurchases([])); }, []);
  // The selected purchase controls which returnable inventory is loaded.
  useEffect(() => {
    if (!purchaseId) { setPurchaseData(null); setLines({}); return undefined; }
    let live = true;
    setStatus("loading"); setError("");
    getPurchaseReturnableItems(purchaseId).then((result) => {
      if (!live) return;
      setPurchaseData(result);
      setLines(Object.fromEntries((result.items || []).map((item) => [item.stock_purchase_item_id, { quantity: 0, pooled_quantity: 0, product_unit_ids: [] }])));
      setStatus("idle");
    }).catch((err) => { if (live) { setError(errorMessage(err)); setStatus("error"); } });
    return () => { live = false; };
  }, [purchaseId]);

  const updateLine = (id, changes) => setLines((current) => ({ ...current, [id]: { ...current[id], ...changes } }));
  const toggleUnit = (item, unitId) => {
    const current = lines[item.stock_purchase_item_id] || {};
    const ids = current.product_unit_ids || [];
    updateLine(item.stock_purchase_item_id, { product_unit_ids: ids.includes(unitId) ? ids.filter((id) => id !== unitId) : [...ids, unitId], quantity: ids.includes(unitId) ? Math.max(0, Number(current.quantity || 0) - 1) : Number(current.quantity || 0) + 1 });
  };
  const selectedItems = useMemo(() => (purchaseData?.items || []).filter((item) => Number(lines[item.stock_purchase_item_id]?.quantity || 0) > 0), [purchaseData, lines]);
  const validation = useMemo(() => {
    if (!purchaseId) return "Select an original stock purchase.";
    if (!selectedItems.length) return "Select at least one item to return.";
    if (reason === "OTHER" && !note.trim()) return "Add a note when the reason is Other.";
    if (note.length > 500) return "Note must be 500 characters or fewer.";
    for (const item of selectedItems) {
      const line = lines[item.stock_purchase_item_id];
      const quantity = Number(line.quantity || 0);
      const pooled = Number(line.pooled_quantity || 0);
      if (!Number.isInteger(quantity) || quantity < 1) return `${item.product.name}: quantity must be a positive integer.`;
      if (quantity > item.returnable_quantity) return `${item.product.name}: quantity exceeds the returnable quantity.`;
      const rawRemainingPooled = item.remaining_pooled_quantity;
      const remainingPooledText = typeof rawRemainingPooled === "string" ? rawRemainingPooled.trim() : null;
      if (rawRemainingPooled === null || rawRemainingPooled === undefined || (remainingPooledText !== null && !/^-?\d+$/.test(remainingPooledText)) || (remainingPooledText === null && typeof rawRemainingPooled !== "number")) return `${item.product.name}: remaining unidentified quantity is unavailable.`;
      const remainingPooled = Number(remainingPooledText ?? rawRemainingPooled);
      if (!Number.isInteger(remainingPooled) || remainingPooled < 0) return `${item.product.name}: remaining unidentified quantity is unavailable.`;
      if (pooled > remainingPooled) return `${item.product.name}: unidentified quantity exceeds the remaining unidentified quantity.`;
      if (line.product_unit_ids.length + pooled !== quantity) return `${item.product.name}: identified units plus unidentified quantity must equal quantity.`;
      if (item.product.tracking_method === "IMEI" && (pooled > 0 || line.product_unit_ids.length !== quantity)) return `${item.product.name}: IMEI returns require identified units.`;
    }
    return "";
  }, [purchaseId, selectedItems, lines, reason, note]);
  const payload = () => ({ client_request_id: clientRequestId, stock_purchase_id: purchaseId, reason_code: reason, note: note.trim() || null, items: selectedItems.map((item) => { const line = lines[item.stock_purchase_item_id]; return { stock_purchase_item_id: item.stock_purchase_item_id, quantity: Number(line.quantity), pooled_quantity: Number(line.pooled_quantity), product_unit_ids: line.product_unit_ids }; }) });
  const submit = async () => {
    setStatus("saving"); setError("");
    try { const result = await createSupplierReturn(payload()); setStatus("saved"); navigate(`/supplier-returns/${result.supplierReturn.id}`, { state: { replayed: result.replayed } }); }
    catch (err) { setError(errorMessage(err)); setStatus("error"); }
  };

  return <div className="mx-auto max-w-5xl space-y-5 p-4 sm:p-6">
    <Button variant="secondary" icon={ArrowLeft} label="Supplier returns" onClick={() => navigate("/supplier-returns")} />
    <header><h1 className="text-2xl font-semibold">New supplier return</h1><p className="mt-1 text-sm text-slate-500">Select inventory from an original purchase and review it before submission.</p></header>
    {error && <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700 dark:border-red-900 dark:bg-red-950/30 dark:text-red-300">{error}</p>}
    <section className={`${panel} space-y-4 p-5`} aria-label="Original purchase"><h2 className="font-semibold">Original purchase</h2><InputField label="Stock purchase" name="supplier-return-purchase" type="select" placeholder="Select a purchase" value={purchaseId} onChange={(event) => setPurchaseId(event.target.value)} options={purchases.map((purchase) => ({ value: purchase.id, label: `${purchase.purchase_number} · ${purchase.supplier?.name || "Unknown supplier"} · ${purchase.branch?.name || "Unknown branch"}` }))} />{purchaseData?.purchase && <div className="grid gap-3 rounded-lg bg-slate-50 p-4 text-sm dark:bg-slate-800 sm:grid-cols-3"><div><span className="text-xs uppercase text-slate-500">Purchase</span><p className="font-medium">{purchaseData.purchase.purchase_number}</p></div><div><span className="text-xs uppercase text-slate-500">Supplier</span><p className="font-medium">{purchaseData.purchase.supplier?.name}</p></div><div><span className="text-xs uppercase text-slate-500">Branch</span><p className="font-medium">{purchaseData.purchase.branch?.name}</p></div></div>}</section>
    {status === "loading" ? <div className="flex items-center gap-2 text-sm text-slate-500"><LoaderCircle className="animate-spin" size={16} />Loading returnable inventory…</div> : purchaseData && <section className={`${panel} space-y-4 p-5`} aria-label="Returnable products"><h2 className="font-semibold">Returnable products</h2>{purchaseData.items.length === 0 && <p className="text-sm text-slate-500">This purchase has no returnable inventory.</p>}{purchaseData.items.map((item) => { const line = lines[item.stock_purchase_item_id] || { quantity: 0, pooled_quantity: 0, product_unit_ids: [] }; const disabled = !item.eligible; return <article key={item.stock_purchase_item_id} className={`rounded-lg border p-4 ${disabled ? "border-slate-200 opacity-60 dark:border-slate-700" : "border-slate-200 dark:border-slate-700"}`}><div className="flex flex-wrap items-start justify-between gap-3"><div><h3 className="font-semibold">{item.product.name}</h3><p className="font-mono text-xs text-slate-500">{item.product.sku} · {item.product.tracking_method}</p></div><span className="text-sm text-slate-500">{item.returnable_quantity} returnable</span></div>{disabled ? <p className="mt-2 text-sm text-amber-700 dark:text-amber-300">{item.reason || "Not returnable"}</p> : <div className="mt-4 space-y-4"><div className="grid gap-3 sm:grid-cols-2"><InputField label="Quantity" name={`return-quantity-${item.stock_purchase_item_id}`} type="number" min="0" max={item.returnable_quantity} step="1" value={line.quantity} onChange={(event) => updateLine(item.stock_purchase_item_id, { quantity: Math.max(0, Number(event.target.value) || 0) })} hint={`Maximum ${item.returnable_quantity}`} /><InputField label="Unidentified quantity" name={`return-pooled-${item.stock_purchase_item_id}`} type="number" min="0" max={item.remaining_pooled_quantity} step="1" value={line.pooled_quantity} disabled={item.product.tracking_method === "IMEI"} onChange={(event) => updateLine(item.stock_purchase_item_id, { pooled_quantity: Math.max(0, Number(event.target.value) || 0) })} hint={item.product.tracking_method === "IMEI" ? "IMEI returns require identified units" : `Maximum ${item.remaining_pooled_quantity}`} /></div>{item.units?.length > 0 && <div><p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">Identified units</p><div className="grid gap-2 sm:grid-cols-2">{item.units.map((unit) => <label key={unit.id} className={`flex items-center gap-2 rounded-md border p-2 text-sm ${unit.eligible ? "cursor-pointer" : "opacity-50"}`}><input type="checkbox" disabled={!unit.eligible} checked={line.product_unit_ids.includes(unit.id)} onChange={() => toggleUnit(item, unit.id)} /><span className="font-mono">{unit.imei_number || unit.serial_number || unit.id}</span><span className="ml-auto text-xs text-slate-500">{unit.status}</span></label>)}</div></div>}<p className="text-xs text-slate-500">Identified {line.product_unit_ids.length} + unidentified {line.pooled_quantity} = requested {line.quantity}</p></div>}</article>; })}</section>}
    {purchaseData && <section className={`${panel} space-y-4 p-5`} aria-label="Return reason"><h2 className="font-semibold">Reason and note</h2><InputField label="Reason" name="supplier-return-reason" type="select" value={reason} onChange={(event) => setReason(event.target.value)} options={Object.entries(reasonLabels).map(([value, label]) => ({ value, label }))} required /><InputField label="Note" name="supplier-return-note" type="textarea" rows={3} maxLength={500} value={note} onChange={(event) => setNote(event.target.value)} hint={`${note.length}/500 characters`} /></section>}
    {purchaseData && <div className="flex justify-end gap-3"><Button variant="secondary" label="Cancel" onClick={() => navigate("/supplier-returns")} /><Button variant="accent" icon={Check} label="Review return" disabled={!!validation} onClick={() => setStep("review")} /></div>}
    {step === "review" && <div className="fixed inset-0 z-40 flex items-center justify-center bg-slate-950/60 p-4"><div className={`${panel} max-h-[90vh] w-full max-w-2xl overflow-y-auto p-6`} role="dialog" aria-modal="true" aria-label="Review supplier return"><h2 className="text-xl font-semibold">Review supplier return</h2><p className="mt-1 text-sm text-slate-500">{purchaseData.purchase.purchase_number} · {purchaseData.purchase.supplier?.name}</p><div className="mt-5 space-y-3">{selectedItems.map((item) => { const line = lines[item.stock_purchase_item_id]; return <div key={item.stock_purchase_item_id} className="rounded-lg bg-slate-50 p-3 text-sm dark:bg-slate-800"><div className="flex justify-between"><span className="font-medium">{item.product.name}</span><span>{line.quantity} units</span></div><p className="mt-1 text-xs text-slate-500">Identified {line.product_unit_ids.length} · unidentified {line.pooled_quantity}</p></div>; })}<p className="text-sm"><span className="font-medium">Reason:</span> {reasonLabels[reason]}{note && ` · ${note}`}</p></div><div className="mt-6 flex justify-end gap-3"><Button variant="secondary" label="Back to edit" onClick={() => setStep("form")} disabled={status === "saving"} /><Button variant="accent" label="Submit return" loading={status === "saving"} onClick={submit} /></div></div></div>}
  </div>;
}
