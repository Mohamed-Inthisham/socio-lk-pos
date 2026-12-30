import api from "./api";

const clean = (value = {}) => Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined && v !== null && v !== ""));
export const listReconciliations = (params = {}) => api.get("/stock-reconciliations", { params: clean(params) }).then((r) => r.data);
export const getReconciliation = (id) => api.get(`/stock-reconciliations/${id}`).then((r) => r.data);
export const createReconciliation = (payload) => api.post("/stock-reconciliations", payload).then((r) => r.data);
export const countReconciliationProduct = (id, productId, payload) => api.patch(`/stock-reconciliations/${id}/products/${productId}/count`, payload).then((r) => r.data);
export const pooledCountReconciliationProduct = (id, productId, payload) => api.patch(`/stock-reconciliations/${id}/products/${productId}/pooled-count`, payload).then((r) => r.data);
export const recountReconciliationProduct = (id, productId, payload = {}) => api.post(`/stock-reconciliations/${id}/products/${productId}/recount`, payload).then((r) => r.data);
export const scanReconciliationIdentifier = (id, productId, payload) => api.post(`/stock-reconciliations/${id}/products/${productId}/scan`, payload).then((r) => r.data);
export const submitReconciliation = (id) => api.post(`/stock-reconciliations/${id}/submit`).then((r) => r.data);
export const reviewReconciliation = (id, payload = {}) => api.post(`/stock-reconciliations/${id}/review`, payload).then((r) => r.data);
export const returnReconciliation = (id, payload) => api.post(`/stock-reconciliations/${id}/return`, payload).then((r) => r.data);
export const rejectReconciliation = (id, payload) => api.post(`/stock-reconciliations/${id}/reject`, payload).then((r) => r.data);
export const acknowledgeReconciliationUnit = (id, unitId, payload) => api.post(`/stock-reconciliations/${id}/units/${unitId}/acknowledge`, payload).then((r) => r.data);
export const cancelReconciliation = (id, payload) => api.post(`/stock-reconciliations/${id}/cancel`, payload).then((r) => r.data);
export const approveReconciliation = (id) => api.post(`/stock-reconciliations/${id}/approve`).then((r) => r.data);
