import { errorMessage } from "./lib.js";

// Everything goes through the gateway that serves this page, so the requests are of the same
// origin and need no CORS.
const API = "/api/v1";

export class ApiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function request(url, options) {
  let response;
  try {
    response = await fetch(url, options);
  } catch {
    throw new ApiError(0, "NETWORK", "No se pudo conectar con el servidor.");
  }
  let body = null;
  try {
    body = await response.json();
  } catch {
    // A proxy error or an empty body has no JSON.
  }
  if (!response.ok) {
    throw new ApiError(response.status, body?.error?.code, errorMessage(response.status, body));
  }
  return body;
}

function query(params = {}) {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== "") search.set(key, value);
  }
  const text = search.toString();
  return text ? `?${text}` : "";
}

const get = (path, params) => request(`${API}${path}${query(params)}`);
const post = (path, body) =>
  request(`${API}${path}`, {
    method: "POST",
    headers: body === undefined ? {} : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

// --- document-service ----------------------------------------------------------------------

export const listDocuments = (params) => get("/documents", params);
export const getDocument = (id) => get(`/documents/${id}`);
export const cancelDocument = (id) => post(`/documents/${id}/cancel`);
export const getDiscrepancies = (id) => get(`/documents/${id}/discrepancies`);
export const createOrder = (body) => post("/orders", body);
export const createDeliveryNote = (body) => post("/delivery-notes", body);
export const createInvoice = (body) => post("/invoices", body);
export const createCorrection = (invoiceId, body) => post(`/invoices/${invoiceId}/corrections`, body);

// --- traceability-service ------------------------------------------------------------------

export const getChain = (invoiceId) => get(`/traceability/documents/${invoiceId}/chain`);
export const getEvents = (id) => get(`/traceability/documents/${id}/events`);
export const getVerification = (id) => get(`/traceability/documents/${id}/verification`);

// --- submission-service --------------------------------------------------------------------

export const listSubmissions = (params) => get("/submissions", params);
export const getSubmission = (id) => get(`/submissions/${id}`);
export const retrySubmission = (id) => post(`/submissions/${id}/retry`);
export const createSubmission = (invoiceId) => post("/submissions", { invoice_id: invoiceId });

// --- helpers -------------------------------------------------------------------------------

// How many items meet some filters, without downloading them: a page of one carries the total.
export async function countOf(lister, params) {
  const page = await lister({ ...params, size: 1 });
  return page.total;
}

// The health of each piece, as the gateway exposes it.
export async function health() {
  const checks = [
    ["Gateway", "/health"],
    ["Documentos", "/health/document-service"],
    ["Trazabilidad", "/health/traceability-service"],
    ["Envíos", "/health/submission-service"],
  ];
  return Promise.all(
    checks.map(async ([name, path]) => {
      try {
        await request(path);
        return { name, ok: true };
      } catch {
        return { name, ok: false };
      }
    }),
  );
}
