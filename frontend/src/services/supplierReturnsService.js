import api from "./api";

export const listSupplierReturns = async (params = {}) => {
  const response = await api.get("/supplier-returns", { params });
  return response.data;
};

export const getSupplierReturn = async (id) => {
  const response = await api.get(`/supplier-returns/${id}`);
  return response.data;
};

export const getPurchaseReturnableItems = async (purchaseId) => {
  const response = await api.get(`/stock-purchases/${purchaseId}/returnable-items`);
  return response.data;
};

export const listPurchaseSupplierReturns = async (purchaseId, params = {}) => {
  const response = await api.get(`/stock-purchases/${purchaseId}/supplier-returns`, { params });
  return response.data;
};

export const createSupplierReturn = async (payload) => {
  const response = await api.post("/supplier-returns", payload);
  return { supplierReturn: response.data, replayed: response.status === 200 };
};
