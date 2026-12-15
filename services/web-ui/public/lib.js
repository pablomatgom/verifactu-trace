// Pure functions of the page: no DOM and no network, so they can be tested with `node --test`.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const DOCUMENT_LABELS = {
  ORDER: "Pedido",
  DELIVERY_NOTE: "Albarán",
  INVOICE: "Factura",
  CORRECTIVE_INVOICE: "Factura rectificativa",
};

export const DOCUMENT_STATUS = {
  ISSUED: { label: "Emitido", tone: "ok" },
  CANCELLED: { label: "Anulado", tone: "muted" },
};

export const SUBMISSION_STATES = {
  PENDING: { label: "Pendiente", tone: "wait" },
  SENT: { label: "Enviando", tone: "wait" },
  RETRYING: { label: "Reintentando", tone: "wait" },
  ACCEPTED: { label: "Aceptada", tone: "ok" },
  REJECTED: { label: "Rechazada", tone: "error" },
  FAILED: { label: "Fallida", tone: "error" },
};

// A submission still on its way: the page asks again until it is final.
export const IN_PROGRESS = ["PENDING", "SENT", "RETRYING"];

export function isUuid(text) {
  return UUID.test(text.trim());
}

// A number such as F-2026-000001 is compared without caring for capitals or surrounding spaces.
export function sameNumber(documentNumber, text) {
  return documentNumber.toLowerCase() === text.trim().toLowerCase();
}

// Only a FAILED or REJECTED submission can be sent again: the API answers 409 for the others.
export function canRetry(status) {
  return status === "FAILED" || status === "REJECTED";
}

export function describeSubmission(submission) {
  const state = SUBMISSION_STATES[submission.status] ?? { label: submission.status, tone: "wait" };
  return { ...state, retryable: canRetry(submission.status) };
}

export function describeDocumentStatus(status) {
  return DOCUMENT_STATUS[status] ?? { label: status, tone: "muted" };
}

// What the verification of a chain says, in words. `firstInvalidSequence` is where it breaks.
export function describeVerification(result) {
  if (result.valid) {
    return {
      valid: true,
      text: `Cadena íntegra: ${result.events_checked} evento(s) comprobados.`,
    };
  }
  return {
    valid: false,
    text:
      `Cadena rota en el evento ${result.first_invalid_sequence}: ` +
      "sus datos se modificaron, se sustituyó o falta el evento anterior. " +
      "Los eventos posteriores ya no son fiables.",
    firstInvalidSequence: result.first_invalid_sequence,
  };
}

// What can be done with a document, according to what the API allows (see docs/api.md):
// an order or a delivery note can be cancelled, an invoice never, only corrected.
export function documentActions(document) {
  if (document.status !== "ISSUED") return [];
  switch (document.type) {
    case "ORDER":
      return ["deliver", "cancel"];
    case "DELIVERY_NOTE":
      return ["invoice", "cancel"];
    case "INVOICE":
      return ["correct"];
    default:
      return [];
  }
}

// Whether a document is an invoice, and so is registered in the chain of events and submitted.
export function isInvoice(document) {
  return document.type === "INVOICE" || document.type === "CORRECTIVE_INVOICE";
}

// The API answers {"error": {"code", "message"}}; anything else (a proxy, a timeout) has no body.
export function errorMessage(status, body) {
  const error = body?.error;
  if (error?.message) {
    return `${error.message} (${error.code})`;
  }
  if (status === 502 || status === 503 || status === 504) {
    return "El servicio no responde. Inténtalo de nuevo en unos segundos.";
  }
  return `Error inesperado (HTTP ${status}).`;
}

export function formatAmount(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) {
    return String(value);
  }
  return new Intl.NumberFormat("es-ES", { style: "currency", currency: "EUR" }).format(number);
}

export function formatQuantity(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return String(value);
  return new Intl.NumberFormat("es-ES", { maximumFractionDigits: 3 }).format(number);
}

export function formatDate(iso) {
  if (!iso) return "";
  const [year, month, day] = iso.slice(0, 10).split("-");
  return `${day}/${month}/${year}`;
}

export function formatDateTime(iso) {
  if (!iso) {
    return "";
  }
  return new Intl.DateTimeFormat("es-ES", { dateStyle: "short", timeStyle: "medium" }).format(
    new Date(iso),
  );
}

// --- Routes: the page keeps its state in the hash, so a view can be bookmarked and shared -------

// "#/documentos/abc?type=INVOICE&page=2" -> { path: ["documentos", "abc"], query: {type, page} }
export function parseRoute(hash) {
  const text = hash.replace(/^#/, "");
  const [pathPart, queryPart = ""] = text.split("?");
  const path = pathPart.split("/").filter(Boolean).map(decodeURIComponent);
  const query = Object.fromEntries(new URLSearchParams(queryPart));
  return { path, query };
}

// Empty values are left out, so an unset filter does not show up in the address.
export function buildHash(path, query = {}) {
  const base = `#/${path.map(encodeURIComponent).join("/")}`;
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== null && value !== "") params.set(key, value);
  }
  const text = params.toString();
  return text ? `${base}?${text}` : base;
}

export function pageCount(total, size) {
  return Math.max(1, Math.ceil(total / size));
}

// The page numbers to offer: the first, the last and a few around the current one.
export function pageWindow(current, last, around = 2) {
  const pages = [];
  for (let page = 1; page <= last; page += 1) {
    if (page === 1 || page === last || Math.abs(page - current) <= around) pages.push(page);
  }
  return pages;
}

// --- Forms ---------------------------------------------------------------------------------

// A number typed by a person: "10,5" and "10.5" are the same.
export function parseNumber(text) {
  const clean = String(text).trim().replace(",", ".");
  if (clean === "" || !/^-?\d+(\.\d+)?$/.test(clean)) return NaN;
  return Number(clean);
}

function decimals(number) {
  const [, fraction = ""] = String(number).split(".");
  return fraction.length;
}

// Only an estimate for the person filling the form: the server computes the real amounts.
export function estimateTotals(lines) {
  let net = 0;
  let vat = 0;
  for (const line of lines) {
    const amount = line.quantity * line.unit_price;
    if (!Number.isFinite(amount)) continue;
    net += amount;
    vat += (amount * (Number.isFinite(line.vat_rate) ? line.vat_rate : 0)) / 100;
  }
  const round = (value) => Math.round(value * 100) / 100;
  return { net: round(net), vat: round(vat), total: round(net + vat) };
}

// Turns what was typed in the order form into the body of the request, or the list of problems.
export function buildOrder(form) {
  const errors = [];
  const name = form.name.trim();
  const taxId = form.taxId.trim();
  if (!name) errors.push("Indica el nombre del cliente.");
  if (!taxId) errors.push("Indica el NIF o CIF del cliente.");

  const lines = [];
  form.lines.forEach((line, index) => {
    const label = `Línea ${index + 1}`;
    const description = line.description.trim();
    const quantity = parseNumber(line.quantity);
    const price = parseNumber(line.unit_price);
    const vat = line.vat_rate === "" ? 21 : parseNumber(line.vat_rate);
    if (!description) errors.push(`${label}: falta la descripción.`);
    if (Number.isNaN(quantity) || quantity <= 0) errors.push(`${label}: la cantidad debe ser mayor que cero.`);
    else if (decimals(quantity) > 3) errors.push(`${label}: la cantidad admite hasta 3 decimales.`);
    if (Number.isNaN(price) || price < 0) errors.push(`${label}: el precio no puede ser negativo.`);
    else if (decimals(price) > 2) errors.push(`${label}: el precio admite hasta 2 decimales.`);
    if (Number.isNaN(vat) || vat < 0 || vat > 100) errors.push(`${label}: el IVA debe estar entre 0 y 100.`);
    lines.push({ description, quantity, unit_price: price, vat_rate: vat });
  });
  if (lines.length === 0) errors.push("El pedido necesita al menos una línea.");

  return {
    errors,
    body: { customer: { name, tax_id: taxId }, lines },
  };
}

// The quantity to deliver or to return for each line; a line left at zero is not sent.
export function buildQuantities(inputs, key) {
  const errors = [];
  const lines = [];
  inputs.forEach(({ position, value }) => {
    const quantity = parseNumber(value === "" ? "0" : value);
    if (Number.isNaN(quantity) || quantity < 0) {
      errors.push(`Línea ${position}: la cantidad no es válida.`);
    } else if (decimals(quantity) > 3) {
      errors.push(`Línea ${position}: la cantidad admite hasta 3 decimales.`);
    } else if (quantity > 0) {
      lines.push({ [key]: position, quantity });
    }
  });
  return { errors, lines };
}

export const MAX_REASON = 300;

export function validateReason(reason) {
  const text = reason.trim();
  if (!text) return "Indica el motivo de la rectificación.";
  if (text.length > MAX_REASON) return `El motivo admite hasta ${MAX_REASON} caracteres.`;
  return null;
}

// --- Export --------------------------------------------------------------------------------

// A cell that starts with = + - or @ would run as a formula in a spreadsheet: it gets a quote.
function csvCell(value) {
  let text = value === null || value === undefined ? "" : String(value);
  if (/^[=+\-@]/.test(text) && !/^-?\d+([.,]\d+)?$/.test(text)) text = `'${text}`;
  return /[";\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

// Semicolons and a byte-order mark, so that Excel in Spanish opens it with the right columns.
export function toCsv(header, rows) {
  const lines = [header, ...rows].map((row) => row.map(csvCell).join(";"));
  return `﻿${lines.join("\r\n")}\r\n`;
}
