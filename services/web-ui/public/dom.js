// Helpers to build the page. Text always goes in as text, never as HTML: the data comes from the
// API (the name of a customer, for example) and must not be able to inject markup.

import { pageWindow } from "./lib.js";

const SVG_NS = "http://www.w3.org/2000/svg";

const ICONS = {
  dashboard: "M3 3h7v9H3z M14 3h7v5h-7z M14 12h7v9h-7z M3 16h7v5H3z",
  file: "M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z M14 2v6h6 M8 13h8 M8 17h8",
  list: "M8 6h13 M8 12h13 M8 18h13 M3 6h.01 M3 12h.01 M3 18h.01",
  plus: "M12 5v14 M5 12h14",
  send: "M22 2 11 13 M22 2l-7 20-4-9-9-4z",
  search: "M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16z M21 21l-4.3-4.3",
  shield: "M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z M9 12l2 2 4-4",
  refresh: "M21 12a9 9 0 1 1-3-6.7 M21 3v6h-6",
  x: "M18 6 6 18 M6 6l12 12",
  check: "M20 6 9 17l-5-5",
  alert: "M12 9v4 M12 17h.01 M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z",
  copy: "M9 9h11v11H9z M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1",
  arrow: "M5 12h14 M12 5l7 7-7 7",
  moon: "M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z",
  sun: "M12 17a5 5 0 1 0 0-10 5 5 0 0 0 0 10z M12 1v2 M12 21v2 M4.2 4.2l1.4 1.4 M18.4 18.4l1.4 1.4 M1 12h2 M21 12h2 M4.2 19.8l1.4-1.4 M18.4 5.6l1.4-1.4",
  trash: "M3 6h18 M8 6V4h8v2 M19 6l-1 14H6L5 6",
  menu: "M3 6h18 M3 12h18 M3 18h18",
  truck:
    "M1 3h15v13H1z M16 8h4l3 3v5h-7z M5.5 21a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z M18.5 21a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z",
  receipt:
    "M4 2v20l3-2 3 2 3-2 3 2 3-2 1 .7V2l-1 .7-3-2-3 2-3-2-3 2z M8 8h8 M8 12h8",
  undo: "M3 7v6h6 M3 13a9 9 0 1 0 3-7.7",
  inbox: "M22 12h-6l-2 3h-4l-2-3H2 M5.5 5h13l3.5 7v6a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-6z",
};

export function icon(name, size = 18) {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  for (const d of (ICONS[name] ?? "").split(" M").map((part, i) => (i ? `M${part}` : part))) {
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("d", d);
    svg.append(path);
  }
  return svg;
}

function append(node, children) {
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    if (Array.isArray(child)) append(node, child);
    else node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
}

// el("button", {class: "btn", onclick: fn, disabled: true}, icon("plus"), "Nuevo")
export function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === "class") node.className = value;
    else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else if (key === "value" || key === "checked" || key === "selected") node[key] = value;
    else node.setAttribute(key, value === true ? "" : value);
  }
  append(node, children);
  return node;
}

export function badge(label, tone = "muted") {
  return el("span", { class: `badge ${tone}` }, label);
}

// The first argument (an icon name) is kept so the callers do not change; an empty state is words.
export function emptyState(_iconName, title, text, action) {
  return el(
    "div",
    { class: "empty" },
    el("h3", {}, title),
    text ? el("p", { class: "muted" }, text) : null,
    action ?? null,
  );
}

export function errorState(message, retry) {
  return el(
    "div",
    { class: "empty error-state", role: "alert" },
    el("h3", {}, "No se ha podido cargar"),
    el("p", { class: "muted" }, message),
    retry ? el("button", { class: "btn secondary", type: "button", onclick: retry }, "Reintentar") : null,
  );
}

// Grey placeholders while something loads, so the page does not jump when it arrives.
export function skeleton(rows = 4) {
  return el(
    "div",
    { class: "skeleton", "aria-busy": "true", "aria-label": "Cargando" },
    ...Array.from({ length: rows }, () => el("div", { class: "skeleton-row" })),
  );
}

// Buttons are words: `iconName` is accepted and ignored, so the callers keep their signature.
export function button(label, { variant = "secondary", onclick, type = "button", disabled } = {}) {
  return el("button", { class: `btn ${variant}`, type, onclick, disabled }, label);
}

// --- Toasts and dialogs ------------------------------------------------------------------

export function toast(message, tone = "ok") {
  const container = document.getElementById("toasts");
  const node = el(
    "div",
    { class: `toast ${tone}`, role: tone === "error" ? "alert" : "status" },
    icon(tone === "error" ? "alert" : "check", 18),
    el("span", {}, message),
  );
  container.append(node);
  setTimeout(() => node.remove(), tone === "error" ? 8000 : 4500);
}

// Resolves to true if the person confirms. A <dialog> traps the focus and closes with Esc.
export function confirmDialog({ title, message, confirmLabel = "Confirmar", danger = false }) {
  return new Promise((resolve) => {
    const dialog = el(
      "dialog",
      { class: "dialog", "aria-labelledby": "dialog-title" },
      el("h2", { id: "dialog-title" }, title),
      el("p", {}, message),
      el(
        "div",
        { class: "dialog-actions" },
        el("button", { class: "btn ghost", type: "button", onclick: () => dialog.close("no") }, "Cancelar"),
        el(
          "button",
          { class: `btn ${danger ? "danger" : "primary"}`, type: "button", onclick: () => dialog.close("yes") },
          confirmLabel,
        ),
      ),
    );
    dialog.addEventListener("close", () => {
      resolve(dialog.returnValue === "yes");
      dialog.remove();
    });
    document.body.append(dialog);
    dialog.showModal();
  });
}

export async function copyText(text, label = "Copiado") {
  try {
    await navigator.clipboard.writeText(text);
    toast(label);
  } catch {
    toast("No se pudo copiar al portapapeles.", "error");
  }
}

// --- Pagination ----------------------------------------------------------------------------

export function pagination({ page, size, total, onPage }) {
  const last = Math.max(1, Math.ceil(total / size));
  if (last === 1) {
    return el("div", { class: "pager" }, el("span", { class: "muted" }, `${total} resultado(s)`));
  }
  const from = (page - 1) * size + 1;
  const to = Math.min(total, page * size);
  const buttons = [];
  let previous = 0;
  for (const number of pageWindow(page, last)) {
    if (number - previous > 1) buttons.push(el("span", { class: "pager-gap" }, "…"));
    buttons.push(
      el(
        "button",
        {
          class: `pager-btn${number === page ? " current" : ""}`,
          type: "button",
          "aria-current": number === page ? "page" : null,
          onclick: () => onPage(number),
        },
        String(number),
      ),
    );
    previous = number;
  }
  return el(
    "div",
    { class: "pager" },
    el("span", { class: "muted" }, `${from}–${to} de ${total}`),
    el(
      "div",
      { class: "pager-buttons" },
      el("button", { class: "pager-btn", type: "button", disabled: page <= 1, onclick: () => onPage(page - 1) }, "‹"),
      ...buttons,
      el("button", { class: "pager-btn", type: "button", disabled: page >= last, onclick: () => onPage(page + 1) }, "›"),
    ),
  );
}

// --- Tables on a phone ---------------------------------------------------------------------

// Gives every cell the text of its column head (data-label), so the stylesheet can stack each row
// as a labelled block on a narrow screen instead of cutting the table off. It labels the tables
// that exist and the ones the views draw later.
export function labelTables(root) {
  const label = (table) => {
    const heads = [...table.querySelectorAll("thead th")].map((th) => th.textContent.trim());
    for (const row of table.querySelectorAll("tbody tr")) {
      [...row.children].forEach((cell, index) => {
        if (heads[index] && !cell.hasAttribute("data-label")) cell.setAttribute("data-label", heads[index]);
      });
    }
  };
  const run = () => root.querySelectorAll("table.table").forEach(label);
  new MutationObserver(run).observe(root, { childList: true, subtree: true });
  run();
}
