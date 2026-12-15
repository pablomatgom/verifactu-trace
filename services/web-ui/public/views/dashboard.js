import { countOf, health, listDocuments, listSubmissions, retrySubmission } from "../api.js";
import { badge, button, el, emptyState, errorState, icon, skeleton, toast } from "../dom.js";
import { buildHash, canRetry, formatAmount, formatDate } from "../lib.js";
import { busy, card, documentHref, documentLink, pageHeader, statusBadge, submissionBadge } from "./common.js";

const DOCUMENT_KPIS = [
  { label: "Pedidos", type: "ORDER", icon: "file" },
  { label: "Albaranes", type: "DELIVERY_NOTE", icon: "truck" },
  { label: "Facturas", type: "INVOICE", icon: "receipt" },
  { label: "Rectificativas", type: "CORRECTIVE_INVOICE", icon: "undo" },
];

function kpi({ label, value, iconName, href, tone = "" }) {
  return el(
    "a",
    { class: `kpi ${tone}`, href },
    el("span", { class: "kpi-icon" }, icon(iconName, 20)),
    el("span", { class: "kpi-body" }, el("span", { class: "kpi-value" }, String(value)), el("span", { class: "kpi-label" }, label)),
  );
}

function healthPanel(checks) {
  return el(
    "ul",
    { class: "health" },
    ...checks.map(({ name, ok }) =>
      el("li", {}, el("span", { class: `dot ${ok ? "ok" : "error"}` }), name, el("span", { class: "muted" }, ok ? "Operativo" : "No responde")),
    ),
  );
}

function recentTable(items) {
  if (items.length === 0) {
    return emptyState("inbox", "Todavía no hay facturas", "Crea un pedido y sigue la cadena hasta emitir la primera.");
  }
  return el(
    "div",
    { class: "table-wrap" },
    el(
      "table",
      { class: "table" },
      el("thead", {}, el("tr", {}, el("th", {}, "Número"), el("th", {}, "Cliente"), el("th", {}, "Fecha"), el("th", { class: "num" }, "Total"))),
      el(
        "tbody",
        {},
        ...items.map((item) =>
          el(
            "tr",
            {},
            el("td", {}, documentLink(item)),
            el("td", {}, item.customer.name),
            el("td", {}, formatDate(item.issue_date)),
            el("td", { class: "num" }, formatAmount(item.total)),
          ),
        ),
      ),
    ),
  );
}

export async function dashboard(root) {
  const documentsCard = el("div", { class: "kpis" }, skeleton(1));
  const submissionsCard = el("div", { class: "kpis" }, skeleton(1));
  const attention = el("div", {}, skeleton(3));
  const recent = el("div", {}, skeleton(4));
  const status = el("div", {}, skeleton(2));

  root.replaceChildren(
    pageHeader("Panel", "Resumen de documentos, envíos a la AEAT y estado del sistema", button("Nuevo pedido", { variant: "primary", iconName: "plus", onclick: () => (location.hash = "#/nuevo/pedido") })),
    el("h2", { class: "section-title" }, "Documentos"),
    documentsCard,
    el("h2", { class: "section-title" }, "Envíos a la AEAT"),
    submissionsCard,
    el(
      "div",
      { class: "grid two" },
      card("Requieren atención", attention),
      card("Estado del sistema", status),
    ),
    card("Últimas facturas", recent, {
      actions: el("a", { class: "btn ghost small", href: buildHash(["documentos"], { type: "INVOICE" }) }, "Ver todas", icon("arrow", 14)),
    }),
  );

  const load = async (target, work, fallback) => {
    try {
      target.replaceChildren(await work());
    } catch (error) {
      target.replaceChildren(errorState(error.message, fallback));
    }
  };

  load(documentsCard, async () => {
    const totals = await Promise.all(DOCUMENT_KPIS.map(({ type }) => countOf(listDocuments, { type })));
    return el(
      "div",
      { class: "kpis-row" },
      ...DOCUMENT_KPIS.map((item, index) =>
        kpi({ label: item.label, value: totals[index], iconName: item.icon, href: buildHash(["documentos"], { type: item.type }) }),
      ),
    );
  }, () => dashboard(root));

  load(submissionsCard, async () => {
    const groups = [
      { label: "Aceptadas", statuses: ["ACCEPTED"], tone: "ok", icon: "check" },
      { label: "En curso", statuses: ["PENDING", "SENT", "RETRYING"], tone: "wait", icon: "send" },
      { label: "Rechazadas", statuses: ["REJECTED"], tone: "error", icon: "x" },
      { label: "Fallidas", statuses: ["FAILED"], tone: "error", icon: "alert" },
    ];
    const totals = await Promise.all(
      groups.map(async ({ statuses }) => {
        const counts = await Promise.all(statuses.map((value) => countOf(listSubmissions, { status: value })));
        return counts.reduce((sum, value) => sum + value, 0);
      }),
    );
    return el(
      "div",
      { class: "kpis-row" },
      ...groups.map((group, index) =>
        kpi({ label: group.label, value: totals[index], iconName: group.icon, tone: group.tone, href: buildHash(["envios"], { status: group.statuses.length === 1 ? group.statuses[0] : "" }) }),
      ),
    );
  }, () => dashboard(root));

  load(attention, async () => {
    const [rejected, failed] = await Promise.all([
      listSubmissions({ status: "REJECTED", size: 5 }),
      listSubmissions({ status: "FAILED", size: 5 }),
    ]);
    const items = [...rejected.items, ...failed.items].slice(0, 6);
    if (items.length === 0) {
      return emptyState("check", "Todo en orden", "No hay envíos rechazados ni fallidos.");
    }
    return el(
      "ul",
      { class: "attention" },
      ...items.map((submission) => {
        const row = el("li", {});
        const retry = canRetry(submission.status)
          ? el("button", { class: "btn secondary small", type: "button" }, icon("refresh", 14), "Reintentar")
          : null;
        if (retry) {
          retry.addEventListener("click", () =>
            busy(retry, async () => {
              try {
                await retrySubmission(submission.id);
                toast("Envío en cola de nuevo.");
                dashboard(root);
              } catch (error) {
                toast(error.message, "error");
              }
            }),
          );
        }
        row.append(
          el("a", { class: "doc-link", href: documentHref(submission.invoice_id) }, submission.invoice_number ?? submission.invoice_id.slice(0, 8)),
          submissionBadge(submission),
          el("span", { class: "muted grow" }, submission.last_error ?? ""),
          retry,
        );
        return row;
      }),
    );
  }, () => dashboard(root));

  load(status, async () => healthPanel(await health()), () => dashboard(root));

  load(recent, async () => recentTable((await listDocuments({ type: "INVOICE", size: 6 })).items), () => dashboard(root));
}
