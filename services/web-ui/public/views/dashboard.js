import { countOf, health, listDocuments, listSubmissions, retrySubmission } from "../api.js";
import { button, el, emptyState, errorState, skeleton, toast } from "../dom.js";
import { buildHash, canRetry, formatAmount, formatDate } from "../lib.js";
import { busy, card, documentHref, documentLink, pageHeader, submissionBadge } from "./common.js";

const DOCUMENT_ROWS = [
  { label: "Pedidos", type: "ORDER" },
  { label: "Albaranes", type: "DELIVERY_NOTE" },
  { label: "Facturas", type: "INVOICE" },
  { label: "Rectificativas", type: "CORRECTIVE_INVOICE" },
];

const SUBMISSION_ROWS = [
  { label: "Aceptadas", statuses: ["ACCEPTED"] },
  { label: "En curso", statuses: ["PENDING", "SENT", "RETRYING"] },
  { label: "Rechazadas", statuses: ["REJECTED"], alert: true },
  { label: "Fallidas", statuses: ["FAILED"], alert: true },
];

// A ruled list of figures: the label on the left, the figure on the right, the whole row a link.
function figures(rows) {
  return el(
    "ul",
    { class: "figures" },
    ...rows.map(({ label, value, href, alert }) =>
      el(
        "li",
        {},
        el("a", { href }, el("span", {}, label), el("span", { class: `figure${alert && value > 0 ? " alert" : ""}` }, String(value))),
      ),
    ),
  );
}

// The queue: what has not reached the AEAT and a person has to look at.
function queue(items, reload) {
  if (items.length === 0) {
    return emptyState("check", "Nada pendiente", "No hay envíos rechazados ni fallidos.");
  }
  return el(
    "ul",
    { class: "queue" },
    ...items.map((submission) => {
      const retry = canRetry(submission.status)
        ? el("button", { class: "btn secondary small", type: "button" }, "Reintentar")
        : null;
      if (retry) {
        retry.addEventListener("click", () =>
          busy(retry, async () => {
            try {
              await retrySubmission(submission.id);
              toast("Envío en cola de nuevo.");
              void reload();
            } catch (error) {
              toast(error.message, "error");
            }
          }),
        );
      }
      return el(
        "li",
        {},
        el("a", { class: "doc-link", href: documentHref(submission.invoice_id) }, submission.invoice_number ?? submission.invoice_id.slice(0, 8)),
        submissionBadge(submission),
        el("span", { class: "queue-error" }, submission.last_error ?? ""),
        retry,
      );
    }),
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
      el("thead", {}, el("tr", {}, el("th", {}, "Número"), el("th", {}, "Cliente"), el("th", { class: "num" }, "Fecha"), el("th", { class: "num" }, "Total"))),
      el(
        "tbody",
        {},
        ...items.map((item) =>
          el(
            "tr",
            {},
            el("td", {}, documentLink(item)),
            el("td", {}, item.customer.name),
            el("td", { class: "num" }, formatDate(item.issue_date)),
            el("td", { class: "num" }, formatAmount(item.total)),
          ),
        ),
      ),
    ),
  );
}

// One line of text: every service answers, or the ones that do not are named.
function services(checks) {
  const down = checks.filter(({ ok }) => !ok);
  if (down.length === 0) {
    return el("p", {}, `Los ${checks.length} servicios responden: ${checks.map(({ name }) => name.toLowerCase()).join(", ")}.`);
  }
  return el(
    "p",
    { class: "alert-text", role: "alert" },
    `No responde: ${down.map(({ name }) => name.toLowerCase()).join(", ")}.`,
  );
}

export async function dashboard(root) {
  const queueBox = el("div", {}, skeleton(3));
  const documentsBox = el("div", {}, skeleton(4));
  const submissionsBox = el("div", {}, skeleton(4));
  const recentBox = el("div", {}, skeleton(4));
  const servicesBox = el("div", {}, skeleton(1));

  root.replaceChildren(
    pageHeader(
      "Panel",
      "Lo que hay que revisar, las cifras y las últimas facturas",
      button("Nuevo pedido", { variant: "primary", onclick: () => (location.hash = "#/nuevo/pedido") }),
    ),
    card("Requieren atención", queueBox),
    el("div", { class: "columns" }, card("Documentos", documentsBox), card("Envíos a la AEAT", submissionsBox)),
    card("Últimas facturas", recentBox, {
      actions: el("a", { class: "text-link", href: buildHash(["documentos"], { type: "INVOICE" }) }, "Ver todas las facturas"),
    }),
    card("Estado del sistema", servicesBox),
  );

  const load = async (target, work) => {
    try {
      target.replaceChildren(await work());
    } catch (error) {
      target.replaceChildren(errorState(error.message, () => dashboard(root)));
    }
  };

  void load(queueBox, async () => {
    const [rejected, failed] = await Promise.all([
      listSubmissions({ status: "REJECTED", size: 5 }),
      listSubmissions({ status: "FAILED", size: 5 }),
    ]);
    return queue([...rejected.items, ...failed.items].slice(0, 6), () => dashboard(root));
  });

  void load(documentsBox, async () => {
    const totals = await Promise.all(DOCUMENT_ROWS.map(({ type }) => countOf(listDocuments, { type })));
    return figures(DOCUMENT_ROWS.map((row, index) => ({ label: row.label, value: totals[index], href: buildHash(["documentos"], { type: row.type }) })));
  });

  void load(submissionsBox, async () => {
    const totals = await Promise.all(
      SUBMISSION_ROWS.map(async ({ statuses }) => {
        const counts = await Promise.all(statuses.map((value) => countOf(listSubmissions, { status: value })));
        return counts.reduce((sum, value) => sum + value, 0);
      }),
    );
    return figures(
      SUBMISSION_ROWS.map((row, index) => ({
        label: row.label,
        value: totals[index],
        alert: row.alert,
        href: buildHash(["envios"], { status: row.statuses.length === 1 ? row.statuses[0] : "" }),
      })),
    );
  });

  void load(recentBox, async () => recentTable((await listDocuments({ type: "INVOICE", size: 6 })).items));
  void load(servicesBox, async () => services(await health()));
}
