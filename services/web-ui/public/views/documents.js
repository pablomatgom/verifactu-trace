import { listDocuments } from "../api.js";
import { button, el, emptyState, errorState, pagination, skeleton, toast } from "../dom.js";
import { DOCUMENT_LABELS, DOCUMENT_STATUS, buildHash, describeDocumentStatus, formatAmount, formatDate, toCsv } from "../lib.js";
import { card, documentLink, pageHeader, statusBadge, typeBadge } from "./common.js";

const PAGE_SIZE = 20;
const FILTERS = ["type", "status", "customer", "series", "from", "to"];

function select(name, label, options, value) {
  return el(
    "label",
    { class: "field" },
    el("span", {}, label),
    el(
      "select",
      { name },
      el("option", { value: "" }, "Todos"),
      ...Object.entries(options).map(([key, text]) => el("option", { value: key, selected: key === value }, text)),
    ),
  );
}

function input(name, label, value, attrs = {}) {
  return el("label", { class: "field" }, el("span", {}, label), el("input", { name, value: value ?? "", ...attrs }));
}

function download(name, text) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
  const link = el("a", { href: url, download: name });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function documents(root, route) {
  const query = route.query;
  const page = Math.max(1, Number(query.page) || 1);
  const results = el("div", {}, skeleton(6));

  const form = el(
    "form",
    { class: "filters" },
    select("type", "Tipo", DOCUMENT_LABELS, query.type),
    select("status", "Estado", Object.fromEntries(Object.entries(DOCUMENT_STATUS).map(([key, value]) => [key, value.label])), query.status),
    input("customer", "Cliente o NIF", query.customer, { placeholder: "Nombre o NIF" }),
    input("series", "Serie", query.series, { placeholder: "P, A, F o R", maxlength: "10" }),
    input("from", "Desde", query.from, { type: "date" }),
    input("to", "Hasta", query.to, { type: "date" }),
    el(
      "div",
      { class: "filters-actions" },
      button("Filtrar", { variant: "primary", iconName: "search", type: "submit" }),
      el("a", { class: "btn ghost", href: "#/documentos" }, "Limpiar"),
    ),
  );
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const data = new FormData(form);
    const text = (name) => {
      const value = data.get(name);
      return typeof value === "string" ? value.trim() : "";
    };
    location.hash = buildHash(["documentos"], Object.fromEntries(FILTERS.map((name) => [name, text(name)])));
  });

  let current = [];
  const exportButton = button("Exportar CSV", {
    iconName: "list",
    onclick: () => {
      const rows = current.map((item) => [
        item.number,
        DOCUMENT_LABELS[item.type] ?? item.type,
        describeDocumentStatus(item.status).label,
        item.issue_date,
        item.customer.name,
        item.customer.tax_id,
        item.total_net,
        item.total_vat,
        item.total,
      ]);
      download("documentos.csv", toCsv(["Número", "Tipo", "Estado", "Fecha", "Cliente", "NIF", "Base", "IVA", "Total"], rows));
      toast(`${rows.length} documento(s) exportados.`);
    },
  });
  exportButton.disabled = true;

  root.replaceChildren(
    pageHeader(
      "Documentos",
      "Pedidos, albaranes y facturas, con los más recientes primero",
      exportButton,
      el("a", { class: "btn primary", href: "#/nuevo/pedido" }, "Nuevo pedido"),
    ),
    card(null, form),
    card(null, results),
  );

  const load = async () => {
    try {
      const params = Object.fromEntries(FILTERS.map((name) => [name, query[name]]));
      const result = await listDocuments({ ...params, page, size: PAGE_SIZE });
      current = result.items;
      exportButton.disabled = current.length === 0;
      if (result.items.length === 0) {
        results.replaceChildren(
          emptyState("inbox", "No hay documentos", Object.values(params).some(Boolean) ? "Ningún documento cumple los filtros." : "Todavía no se ha registrado ninguno."),
        );
        return;
      }
      results.replaceChildren(
        el(
          "div",
          { class: "table-wrap" },
          el(
            "table",
            { class: "table" },
            el(
              "thead",
              {},
              el(
                "tr",
                {},
                el("th", {}, "Número"),
                el("th", {}, "Tipo"),
                el("th", {}, "Cliente"),
                el("th", { class: "num" }, "Fecha"),
                el("th", {}, "Estado"),
                el("th", { class: "num" }, "Total"),
              ),
            ),
            el(
              "tbody",
              {},
              ...result.items.map((item) =>
                el(
                  "tr",
                  {},
                  el("td", {}, documentLink(item)),
                  el("td", {}, typeBadge(item.type)),
                  el("td", {}, el("div", {}, item.customer.name), el("div", { class: "muted small" }, item.customer.tax_id)),
                  el("td", { class: "num" }, formatDate(item.issue_date)),
                  el("td", {}, statusBadge(item.status)),
                  el("td", { class: "num" }, formatAmount(item.total)),
                ),
              ),
            ),
          ),
        ),
        pagination({
          page: result.page,
          size: result.size,
          total: result.total,
          onPage: (number) => (location.hash = buildHash(["documentos"], { ...query, page: number })),
        }),
      );
    } catch (error) {
      results.replaceChildren(errorState(error.message, load));
    }
  };
  void load();
}
