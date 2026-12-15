import { createCorrection, createDeliveryNote, createInvoice, createOrder, getDocument, listDocuments } from "../api.js";
import { button, el, emptyState, errorState, icon, skeleton, toast } from "../dom.js";
import {
  MAX_REASON,
  buildOrder,
  buildQuantities,
  estimateTotals,
  formatAmount,
  formatQuantity,
  parseNumber,
  validateReason,
} from "../lib.js";
import { busy, card, documentHref, pageHeader } from "./common.js";

const KINDS = [
  { key: "pedido", label: "Pedido", icon: "file" },
  { key: "albaran", label: "Albarán", icon: "truck" },
  { key: "factura", label: "Factura", icon: "receipt" },
  { key: "rectificativa", label: "Rectificativa", icon: "undo" },
];

function tabs(active) {
  return el(
    "nav",
    { class: "tabs", "aria-label": "Qué crear" },
    ...KINDS.map(({ key, label, icon: name }) =>
      el("a", { class: `tab${key === active ? " active" : ""}`, href: `#/nuevo/${key}`, "aria-current": key === active ? "page" : null }, icon(name, 16), label),
    ),
  );
}

function problems(list) {
  return el("div", { class: "notice error", role: "alert" }, icon("alert", 18), el("ul", {}, ...list.map((text) => el("li", {}, text))));
}

// Shows the problems of a form above its button, or nothing if there are none.
function reporter(slot) {
  return (list) => slot.replaceChildren(...(list.length ? [problems(list)] : []));
}

function field(label, control, hint) {
  return el("label", { class: "field" }, el("span", {}, label), control, hint ? el("small", { class: "muted" }, hint) : null);
}

async function submit(event, errorsSlot, { build, send, label }) {
  event.preventDefault();
  const report = reporter(errorsSlot);
  const result = build();
  report(result.errors);
  if (result.errors.length) return;
  const submitButton = event.submitter;
  await busy(submitButton, async () => {
    try {
      const created = await send(result.body);
      toast(`${label} ${created.number} creado.`);
      location.hash = documentHref(created.id);
    } catch (error) {
      report([error.message]);
    }
  });
}

// --- Order ---------------------------------------------------------------------------------

function lineRow(onChange, remove) {
  const cell = (name, attrs) => el("td", {}, el("input", { name, "aria-label": name, oninput: onChange, ...attrs }));
  return el(
    "tr",
    {},
    cell("description", { placeholder: "Descripción", required: true, maxlength: "200" }),
    cell("quantity", { inputmode: "decimal", placeholder: "1", required: true }),
    cell("unit_price", { inputmode: "decimal", placeholder: "0,00", required: true }),
    cell("vat_rate", { inputmode: "decimal", placeholder: "21", value: "21" }),
    el("td", {}, el("button", { class: "icon-btn", type: "button", title: "Quitar la línea", "aria-label": "Quitar la línea", onclick: remove }, icon("x", 16))),
  );
}

function readRows(tbody) {
  return [...tbody.querySelectorAll("tr")].map((row) => ({
    description: row.querySelector("[name=description]").value,
    quantity: row.querySelector("[name=quantity]").value,
    unit_price: row.querySelector("[name=unit_price]").value,
    vat_rate: row.querySelector("[name=vat_rate]").value,
  }));
}

function orderForm() {
  const errors = el("div", {});
  const totals = el("dl", { class: "totals" });
  const tbody = el("tbody", {});

  const refresh = () => {
    const lines = readRows(tbody).map((line) => ({
      quantity: parseNumber(line.quantity),
      unit_price: parseNumber(line.unit_price),
      vat_rate: line.vat_rate === "" ? 21 : parseNumber(line.vat_rate),
    }));
    const { net, vat, total } = estimateTotals(lines);
    totals.replaceChildren(
      el("dt", {}, "Base (estimada)"), el("dd", {}, formatAmount(net)),
      el("dt", {}, "IVA (estimado)"), el("dd", {}, formatAmount(vat)),
      el("dt", { class: "grand" }, "Total (estimado)"), el("dd", { class: "grand" }, formatAmount(total)),
    );
  };
  const addLine = () => {
    const row = lineRow(refresh, () => {
      if (tbody.children.length > 1) {
        row.remove();
        refresh();
      }
    });
    tbody.append(row);
    refresh();
    return row;
  };
  addLine();

  const name = el("input", { name: "name", required: true, maxlength: "200", autocomplete: "off" });
  const taxId = el("input", { name: "tax_id", required: true, maxlength: "20", autocomplete: "off" });

  const form = el(
    "form",
    { class: "form", novalidate: true },
    el("div", { class: "form-grid" }, field("Cliente", name), field("NIF / CIF", taxId)),
    el("h3", {}, "Líneas"),
    el(
      "div",
      { class: "table-wrap" },
      el(
        "table",
        { class: "table lines-edit" },
        el("thead", {}, el("tr", {}, el("th", {}, "Descripción"), el("th", {}, "Cantidad"), el("th", {}, "Precio"), el("th", {}, "IVA %"), el("th", {}))),
        tbody,
      ),
    ),
    button("Añadir línea", { variant: "ghost", iconName: "plus", onclick: () => addLine().querySelector("input").focus() }),
    totals,
    errors,
    el("div", { class: "form-actions" }, button("Crear pedido", { variant: "primary", type: "submit", iconName: "check" })),
  );
  form.addEventListener("submit", (event) =>
    submit(event, errors, {
      label: "Pedido",
      build: () => buildOrder({ name: name.value, taxId: taxId.value, lines: readRows(tbody) }),
      send: createOrder,
    }),
  );
  return card("Nuevo pedido", form);
}

// --- Pickers for the other documents -------------------------------------------------------

// A select with the documents of one kind that can be used, and what to show when one is chosen.
function picker({ label, params, selectedId, render }) {
  const detail = el("div", {});
  const select = el("select", { name: "source", required: true }, el("option", { value: "" }, "Cargando…"));
  const holder = el("div", {}, field(label, select), detail);

  const choose = async (id) => {
    if (!id) {
      detail.replaceChildren();
      return;
    }
    detail.replaceChildren(skeleton(3));
    try {
      detail.replaceChildren(render(await getDocument(id)));
    } catch (error) {
      detail.replaceChildren(errorState(error.message, () => choose(id)));
    }
  };
  select.addEventListener("change", () => choose(select.value));

  listDocuments({ ...params, status: "ISSUED", size: 100 })
    .then((page) => {
      if (page.items.length === 0) {
        holder.replaceChildren(emptyState("inbox", "No hay documentos disponibles", "Crea antes el documento del que parte este."));
        return;
      }
      select.replaceChildren(
        el("option", { value: "" }, "Elige uno…"),
        ...page.items.map((item) => el("option", { value: item.id, selected: item.id === selectedId }, `${item.number} · ${item.customer.name} · ${formatAmount(item.total)}`)),
      );
      if (selectedId && page.items.some((item) => item.id === selectedId)) choose(selectedId);
    })
    .catch((error) => holder.replaceChildren(errorState(error.message)));
  return { holder, select };
}

function quantityInputs(doc, defaultValue) {
  return doc.lines.map((line) => ({
    line,
    input: el("input", { class: "qty", inputmode: "decimal", "aria-label": `Cantidad de la línea ${line.position}`, value: defaultValue(line) }),
  }));
}

function quantityTable(rows, columnLabel) {
  return el(
    "div",
    { class: "table-wrap" },
    el(
      "table",
      { class: "table" },
      el("thead", {}, el("tr", {}, el("th", {}, "#"), el("th", {}, "Descripción"), el("th", { class: "num" }, "En el documento"), el("th", { class: "num" }, columnLabel))),
      el(
        "tbody",
        {},
        ...rows.map(({ line, input }) =>
          el("tr", {}, el("td", {}, String(line.position)), el("td", {}, line.description), el("td", { class: "num" }, formatQuantity(line.quantity)), el("td", { class: "num" }, input)),
        ),
      ),
    ),
  );
}

// --- Delivery note -------------------------------------------------------------------------

function deliveryNoteForm(query) {
  const errors = el("div", {});
  let rows = [];
  let orderId = "";
  const { holder, select } = picker({
    label: "Pedido",
    params: { type: "ORDER" },
    selectedId: query.order,
    render: (order) => {
      orderId = order.id;
      rows = quantityInputs(order, (line) => String(line.quantity));
      return el(
        "div",
        {},
        el("p", { class: "muted" }, `Cliente: ${order.customer.name}. Indica cuánto se entrega de cada línea; una línea a 0 no se entrega. Las cantidades de todos los albaranes no pueden superar las pedidas.`),
        quantityTable(rows, "A entregar"),
      );
    },
  });
  const form = el("form", { class: "form", novalidate: true }, holder, errors, el("div", { class: "form-actions" }, button("Crear albarán", { variant: "primary", type: "submit", iconName: "check" })));
  form.addEventListener("submit", (event) =>
    submit(event, errors, {
      label: "Albarán",
      build: () => {
        if (!select.value) return { errors: ["Elige el pedido."], body: null };
        const { errors: list, lines } = buildQuantities(rows.map(({ line, input }) => ({ position: line.position, value: input.value })), "order_line");
        if (!list.length && lines.length === 0) list.push("Indica la cantidad de al menos una línea.");
        return { errors: list, body: { order_id: orderId, lines } };
      },
      send: createDeliveryNote,
    }),
  );
  return card("Nuevo albarán", form);
}

// --- Invoice -------------------------------------------------------------------------------

function invoiceForm(query) {
  const errors = el("div", {});
  let noteId = "";
  const { holder, select } = picker({
    label: "Albarán",
    params: { type: "DELIVERY_NOTE" },
    selectedId: query.note,
    render: (note) => {
      noteId = note.id;
      return el(
        "div",
        {},
        el("p", { class: "muted" }, `Cliente: ${note.customer.name}. La factura incluye lo que entrega el albarán, con los precios y el IVA del pedido. Un albarán solo se factura una vez.`),
        el(
          "dl",
          { class: "totals" },
          el("dt", {}, "Base"), el("dd", {}, formatAmount(note.total_net)),
          el("dt", {}, "IVA"), el("dd", {}, formatAmount(note.total_vat)),
          el("dt", { class: "grand" }, "Total"), el("dd", { class: "grand" }, formatAmount(note.total)),
        ),
      );
    },
  });
  const form = el("form", { class: "form", novalidate: true }, holder, errors, el("div", { class: "form-actions" }, button("Emitir factura", { variant: "primary", type: "submit", iconName: "check" })));
  form.addEventListener("submit", (event) =>
    submit(event, errors, {
      label: "Factura",
      build: () => (select.value ? { errors: [], body: { delivery_note_id: noteId } } : { errors: ["Elige el albarán."], body: null }),
      send: createInvoice,
    }),
  );
  return card("Emitir factura", form);
}

// --- Corrective invoice --------------------------------------------------------------------

function correctionForm(query) {
  const errors = el("div", {});
  let rows = [];
  let invoiceId = "";
  const all = el("input", { type: "checkbox", name: "all" });
  const reason = el("textarea", { name: "reason", rows: "3", maxlength: String(MAX_REASON), placeholder: "Por ejemplo: se devolvieron dos unidades dañadas" });
  const counter = el("small", { class: "muted" }, `0 / ${MAX_REASON}`);
  reason.addEventListener("input", () => (counter.textContent = `${reason.value.length} / ${MAX_REASON}`));

  const { holder, select } = picker({
    label: "Factura que se rectifica",
    params: { type: "INVOICE" },
    selectedId: query.invoice,
    render: (invoice) => {
      invoiceId = invoice.id;
      rows = quantityInputs(invoice, () => "");
      const sync = () => rows.forEach(({ input }) => (input.disabled = all.checked));
      all.addEventListener("change", sync);
      return el(
        "div",
        {},
        el("p", { class: "muted" }, `Cliente: ${invoice.customer.name}. La factura original no se modifica: la rectificativa es otro documento, con cantidades negativas.`),
        el("label", { class: "check" }, all, "Devolver todo lo que aún no se haya rectificado"),
        quantityTable(rows, "A devolver"),
      );
    },
  });

  const form = el(
    "form",
    { class: "form", novalidate: true },
    holder,
    field("Motivo", reason, undefined),
    counter,
    errors,
    el("div", { class: "form-actions" }, button("Emitir rectificativa", { variant: "primary", type: "submit", iconName: "check" })),
  );
  form.addEventListener("submit", (event) =>
    submit(event, errors, {
      label: "Rectificativa",
      build: () => {
        const list = [];
        if (!select.value) list.push("Elige la factura.");
        const reasonProblem = validateReason(reason.value);
        if (reasonProblem) list.push(reasonProblem);
        const body = { reason: reason.value.trim() };
        if (!all.checked && rows.length) {
          const { errors: quantityErrors, lines } = buildQuantities(rows.map(({ line, input }) => ({ position: line.position, value: input.value })), "invoice_line");
          list.push(...quantityErrors);
          if (!quantityErrors.length && lines.length === 0) list.push("Indica qué línea se devuelve, o marca devolver todo.");
          body.lines = lines;
        }
        return { errors: list, body };
      },
      send: (body) => createCorrection(invoiceId, body),
    }),
  );
  return card("Nueva factura rectificativa", form);
}

const FORMS = { pedido: orderForm, albaran: deliveryNoteForm, factura: invoiceForm, rectificativa: correctionForm };

export function create(root, route) {
  const kind = route.path[1] in FORMS ? route.path[1] : "pedido";
  root.replaceChildren(
    pageHeader("Nuevo documento", "Sigue la cadena: pedido, albarán, factura y, si hace falta, rectificativa"),
    tabs(kind),
    FORMS[kind](route.query),
  );
}
