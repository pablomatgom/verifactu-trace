import { cancelDocument, getChain, getDiscrepancies, getDocument, getEvents, getVerification } from "../api.js";
import { badge, button, confirmDialog, copyText, el, emptyState, errorState, skeleton, toast } from "../dom.js";
import {
  DOCUMENT_LABELS,
  describeVerification,
  documentActions,
  formatAmount,
  formatDate,
  formatDateTime,
  formatQuantity,
  isInvoice,
} from "../lib.js";
import { busy, card, documentHref, documentLink, facts, pageHeader, statusBadge, typeBadge } from "./common.js";
import { submissionPanel } from "./submission-panel.js";

const ACTIONS = {
  deliver: (doc) => el("a", { class: "btn primary", href: `#/nuevo/albaran?order=${doc.id}` }, "Crear albarán"),
  invoice: (doc) => el("a", { class: "btn primary", href: `#/nuevo/factura?note=${doc.id}` }, "Emitir factura"),
  correct: (doc) => el("a", { class: "btn secondary", href: `#/nuevo/rectificativa?invoice=${doc.id}` }, "Rectificar"),
};

function linesTable(doc) {
  const hasSource = doc.lines.some((line) => line.source_line);
  return el(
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
          el("th", {}, "#"),
          el("th", {}, "Descripción"),
          hasSource ? el("th", {}, "Línea origen") : null,
          el("th", { class: "num" }, "Cantidad"),
          el("th", { class: "num" }, "Precio"),
          el("th", { class: "num" }, "IVA"),
          el("th", { class: "num" }, "Importe"),
        ),
      ),
      el(
        "tbody",
        {},
        ...doc.lines.map((line) => {
          const origin = line.source_line ? String(line.source_line) : "";
          return el(
            "tr",
            {},
            el("td", {}, String(line.position)),
            el("td", {}, line.description),
            hasSource ? el("td", { class: "muted" }, origin) : null,
            el("td", { class: "num" }, formatQuantity(line.quantity)),
            el("td", { class: "num" }, formatAmount(line.unit_price)),
            el("td", { class: "num" }, `${formatQuantity(line.vat_rate)} %`),
            el("td", { class: "num" }, formatAmount(line.quantity * line.unit_price)),
          );
        }),
      ),
    ),
  );
}

function totals(doc) {
  return el(
    "dl",
    { class: "totals" },
    el("dt", {}, "Base imponible"),
    el("dd", {}, formatAmount(doc.total_net)),
    el("dt", {}, "IVA"),
    el("dd", {}, formatAmount(doc.total_vat)),
    el("dt", { class: "grand" }, "Total"),
    el("dd", { class: "grand" }, formatAmount(doc.total)),
  );
}

// The order, the delivery note and the invoice, as steps; the current one is marked.
function chainPanel(invoice) {
  const body = el("div", {}, skeleton(2));
  const load = async () => {
    try {
      const { chain } = await getChain(invoice.id);
      const steps = chain.map((item) =>
        el(
          "li",
          {},
          el(
            "a",
            { class: `chain-step${item.id === invoice.id ? " current" : ""}`, href: documentHref(item.id), "aria-current": item.id === invoice.id ? "page" : null },
            el("span", { class: "chain-type" }, DOCUMENT_LABELS[item.type] ?? item.type),
            el("strong", { class: "figure" }, item.number),
            el("span", { class: "muted" }, formatDate(item.issue_date)),
          ),
        ),
      );
      body.replaceChildren(el("ol", { class: "chain" }, ...steps));
    } catch (error) {
      body.replaceChildren(errorState(error.message, load));
    }
  };
  void load();
  return card("Cadena documental", body);
}

// Differences between the documents of the chain. A partial delivery is a difference too.
function discrepanciesPanel(doc) {
  const body = el("div", {}, skeleton(2));
  const load = async () => {
    try {
      const report = await getDiscrepancies(doc.id);
      if (report.discrepancies.length === 0) {
        body.replaceChildren(
          el("p", { class: "notice ok" }, `Los ${report.compared.length} documentos de la cadena coinciden línea a línea.`),
        );
        return;
      }
      body.replaceChildren(
        el("p", { class: "muted" }, "Una entrega parcial también aparece aquí: no tiene por qué ser un error, pero es una diferencia entre los documentos."),
        el(
          "div",
          { class: "table-wrap" },
          el(
            "table",
            { class: "table" },
            el("thead", {}, el("tr", {}, el("th", {}, "Línea"), el("th", {}, "Campo"), el("th", {}, "Documento anterior"), el("th", {}, "Documento posterior"))),
            el(
              "tbody",
              {},
              ...report.discrepancies.map((item) => {
                // The later document may not have the line at all (then `line` is null).
                const targetLine = item.target.line ? ` (línea ${item.target.line})` : "";
                return el(
                  "tr",
                  {},
                  el("td", {}, item.description),
                  el("td", {}, item.field),
                  el("td", {}, `${item.source.number} (línea ${item.source.line}): `, el("strong", {}, formatQuantity(item.source.value))),
                  el("td", {}, `${item.target.number}${targetLine}: `, el("strong", {}, formatQuantity(item.target.value))),
                );
              }),
            ),
          ),
        ),
      );
    } catch (error) {
      body.replaceChildren(errorState(error.message, load));
    }
  };
  void load();
  return card("Discrepancias entre documentos", body);
}

function eventsList(events, firstInvalidSequence) {
  return el(
    "ol",
    { class: "events" },
    ...events.map((event) => {
      const broken = firstInvalidSequence !== undefined && event.sequence === firstInvalidSequence;
      const untrusted = firstInvalidSequence !== undefined && event.sequence > firstInvalidSequence;
      return el(
        "li",
        { class: `event${broken ? " broken" : ""}${untrusted ? " untrusted" : ""}` },
        el(
          "div",
          { class: "event-head" },
          el("span", { class: "figure event-seq" }, String(event.sequence)),
          el("strong", {}, event.event_type),
          broken ? badge("Aquí se rompe", "error") : null,
          untrusted ? badge("No fiable", "wait") : null,
          el("span", { class: "muted event-time" }, formatDateTime(event.occurred_at)),
        ),
        el("code", { class: "hash", title: event.hash }, event.hash.slice(0, 24)),
        el("details", {}, el("summary", {}, "Datos del evento"), el("pre", {}, JSON.stringify(event.payload, null, 2))),
      );
    }),
  );
}

// The events of an invoice and whether anybody has tampered with them.
function integrityPanel(doc) {
  const body = el("div", {}, skeleton(3));
  const load = async () => {
    body.replaceChildren(skeleton(3));
    try {
      const [verification, history] = await Promise.all([getVerification(doc.id), getEvents(doc.id)]);
      const summary = describeVerification(verification);
      body.replaceChildren(
        el("p", { class: `notice ${summary.valid ? "ok" : "error"}`, role: summary.valid ? "status" : "alert" }, summary.text),
        eventsList(history.events, summary.firstInvalidSequence),
      );
    } catch (error) {
      if (error.code === "EVENTS_NOT_FOUND") {
        body.replaceChildren(emptyState("inbox", "Aún sin eventos", "Los eventos llegan por la cola poco después de emitir la factura."));
      } else {
        body.replaceChildren(errorState(error.message, load));
      }
    }
  };
  void load();
  return card("Integridad de los eventos", body, {
    actions: button("Verificar de nuevo", { variant: "secondary", iconName: "shield", onclick: load }),
  });
}

export async function detail(root, route) {
  const id = route.path[1];
  root.replaceChildren(pageHeader("Documento", null), skeleton(8));

  const show = async () => {
    let doc;
    try {
      doc = await getDocument(id);
    } catch (error) {
      root.replaceChildren(
        pageHeader("Documento", null),
        error.code === "DOCUMENT_NOT_FOUND"
          ? emptyState("search", "No existe ese documento", "Comprueba el identificador.", el("a", { class: "btn secondary", href: "#/documentos" }, "Ir al listado"))
          : errorState(error.message, show),
      );
      return;
    }

    const parent = el("span", {}, "…");
    if (doc.parent_id) {
      getDocument(doc.parent_id)
        .then((origin) => parent.replaceChildren(documentLink(origin), ` (${DOCUMENT_LABELS[origin.type]})`))
        .catch(() => parent.replaceChildren(documentLink({ id: doc.parent_id }, "Ver documento")));
    }

    const actions = documentActions(doc).filter((name) => name !== "cancel").map((name) => ACTIONS[name](doc));
    if (documentActions(doc).includes("cancel")) {
      actions.push(
        button("Anular", {
          variant: "danger",
          iconName: "trash",
          onclick: (event) =>
            busy(event.currentTarget, async () => {
              const ok = await confirmDialog({
                title: `Anular ${DOCUMENT_LABELS[doc.type].toLowerCase()} ${doc.number}`,
                message: "El documento no se borra: se conserva como anulado y su número no se reutiliza. No se puede deshacer.",
                confirmLabel: "Anular",
                danger: true,
              });
              if (!ok) return;
              try {
                await cancelDocument(doc.id);
                toast(`${doc.number} anulado.`);
                void show();
              } catch (error) {
                toast(error.message, "error");
              }
            }),
        }),
      );
    }
    actions.push(button("Copiar id", { variant: "ghost", iconName: "copy", onclick: () => copyText(doc.id, "Identificador copiado") }));

    const sections = [
      el(
        "div",
        { class: "grid two-one" },
        card(
          "Datos",
          facts([
            ["Tipo", typeBadge(doc.type)],
            ["Estado", statusBadge(doc.status)],
            ["Cliente", doc.customer.name],
            ["NIF", doc.customer.tax_id],
            ["Fecha de emisión", formatDate(doc.issue_date)],
            ["Documento anterior", doc.parent_id ? parent : null],
            ["Identificador", el("code", { class: "id" }, doc.id)],
          ]),
        ),
        card("Importes", totals(doc)),
      ),
      card("Líneas", linesTable(doc)),
    ];
    if (doc.type === "INVOICE") sections.push(chainPanel(doc));
    if (doc.type === "DELIVERY_NOTE" || doc.type === "INVOICE") sections.push(discrepanciesPanel(doc));
    if (isInvoice(doc)) sections.push(integrityPanel(doc), submissionPanel(doc.id));

    root.replaceChildren(
      el("nav", { class: "crumbs", "aria-label": "Ruta" }, el("a", { href: "#/documentos" }, "Documentos"), " / ", doc.number),
      el(
        "header",
        { class: "page-header" },
        el("div", {}, el("h1", {}, doc.number, " ", statusBadge(doc.status)), el("p", { class: "muted" }, DOCUMENT_LABELS[doc.type])),
        el("div", { class: "page-actions" }, ...actions),
      ),
      ...sections,
    );
  };
  void show();
}
