import { listSubmissions, retrySubmission } from "../api.js";
import { button, el, emptyState, errorState, pagination, skeleton, toast } from "../dom.js";
import { SUBMISSION_STATES, buildHash, canRetry, formatDateTime } from "../lib.js";
import { busy, card, documentHref, pageHeader, submissionBadge } from "./common.js";

const PAGE_SIZE = 20;
const REFRESH_MS = 5000;

// The list of submissions to the AEAT. Returns the function that stops its auto-refresh.
export function submissions(root, route) {
  const query = route.query;
  const page = Math.max(1, Number(query.page) || 1);
  const results = el("div", {}, skeleton(6));

  const statusSelect = el(
    "select",
    { name: "status", "aria-label": "Estado del envío" },
    el("option", { value: "" }, "Todos los estados"),
    ...Object.entries(SUBMISSION_STATES).map(([key, { label }]) => el("option", { value: key, selected: key === query.status }, label)),
  );
  statusSelect.addEventListener("change", () => (location.hash = buildHash(["envios"], { status: statusSelect.value })));

  const auto = el("input", { type: "checkbox", id: "auto-refresh" });
  let timer = null;
  const stop = () => {
    clearInterval(timer);
    timer = null;
  };
  auto.addEventListener("change", () => {
    stop();
    if (auto.checked) {
      timer = setInterval(() => {
        if (root.isConnected) void load(false);
      }, REFRESH_MS);
    }
  });

  root.replaceChildren(
    pageHeader(
      "Envíos a la AEAT",
      "Estado de cada factura enviada, con sus intentos y el último error",
      button("Actualizar", { iconName: "refresh", onclick: () => load(true) }),
    ),
    card(
      null,
      el("div", { class: "toolbar" }, el("label", { class: "field inline" }, el("span", {}, "Estado"), statusSelect), el("label", { class: "check" }, auto, "Actualizar solo cada 5 s")),
    ),
    card(null, results),
  );

  async function load(showSkeleton) {
    if (showSkeleton) results.replaceChildren(skeleton(6));
    try {
      const result = await listSubmissions({ status: query.status, page, size: PAGE_SIZE });
      if (result.items.length === 0) {
        results.replaceChildren(emptyState("send", "No hay envíos", query.status ? "Ningún envío está en ese estado." : "Los envíos se crean al emitir una factura."));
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
              el("tr", {}, el("th", {}, "Factura"), el("th", {}, "Estado"), el("th", { class: "num" }, "Intentos"), el("th", {}, "Último error"), el("th", {}, "Próximo intento"), el("th", {}, "Referencia AEAT"), el("th", {})),
            ),
            el(
              "tbody",
              {},
              ...result.items.map((item) => {
                const retry = canRetry(item.status)
                  ? button("Reintentar", {
                      iconName: "refresh",
                      onclick: (event) =>
                        busy(event.currentTarget, async () => {
                          try {
                            await retrySubmission(item.id);
                            toast("Envío en cola de nuevo.");
                            void load(false);
                          } catch (error) {
                            toast(error.message, "error");
                          }
                        }),
                    })
                  : null;
                return el(
                  "tr",
                  {},
                  el("td", {}, el("a", { class: "doc-link", href: documentHref(item.invoice_id) }, item.invoice_number ?? item.invoice_id.slice(0, 8))),
                  el("td", {}, submissionBadge(item)),
                  el("td", { class: "num" }, String(item.attempts)),
                  el("td", { class: "muted" }, item.last_error ?? ""),
                  el("td", {}, item.next_attempt_at ? formatDateTime(item.next_attempt_at) : ""),
                  el("td", { class: "muted" }, item.aeat_reference ?? ""),
                  el("td", { class: "num" }, retry),
                );
              }),
            ),
          ),
        ),
        pagination({ page: result.page, size: result.size, total: result.total, onPage: (number) => (location.hash = buildHash(["envios"], { ...query, page: number })) }),
      );
    } catch (error) {
      results.replaceChildren(errorState(error.message, () => load(true)));
    }
  }

  void load(true);
  return stop;
}
