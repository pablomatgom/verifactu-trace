import { listDocuments } from "../api.js";
import { badge, el } from "../dom.js";
import {
  DOCUMENT_LABELS,
  describeDocumentStatus,
  describeSubmission,
  isUuid,
  sameNumber,
} from "../lib.js";

export function pageHeader(title, subtitle, ...actions) {
  return el(
    "header",
    { class: "page-header" },
    el("div", {}, el("h1", {}, title), subtitle ? el("p", { class: "muted" }, subtitle) : null),
    actions.length ? el("div", { class: "page-actions" }, ...actions) : null,
  );
}

export function card(title, content, { actions, id } = {}) {
  let head = null;
  if (title || actions) {
    head = el("div", { class: "card-head" }, title ? el("h2", {}, title) : el("span"), actions ?? null);
  }
  return el("section", { class: "card", id }, head, content);
}

export function documentHref(id) {
  return `#/documentos/${id}`;
}

export function documentLink(document, label) {
  return el("a", { class: "doc-link", href: documentHref(document.id) }, label ?? document.number);
}

export function typeBadge(type) {
  return badge(DOCUMENT_LABELS[type] ?? type, `type-${type.toLowerCase().replaceAll("_", "-")}`);
}

export function statusBadge(status) {
  const { label, tone } = describeDocumentStatus(status);
  return badge(label, tone);
}

export function submissionBadge(submission) {
  const { label, tone } = describeSubmission(submission);
  return badge(label, tone);
}

// A grid of label / value pairs for the header of a document or a submission.
export function facts(pairs) {
  return el(
    "dl",
    { class: "facts" },
    ...pairs
      .filter(([, value]) => value !== null && value !== undefined && value !== "")
      .flatMap(([term, value]) => [el("dt", {}, term), el("dd", {}, value)]),
  );
}

// Disables a button while its action runs, so a double click does not send two requests.
export async function busy(button, action) {
  button.disabled = true;
  button.setAttribute("aria-busy", "true");
  try {
    return await action();
  } finally {
    button.disabled = false;
    button.removeAttribute("aria-busy");
  }
}

const MAX_PAGES = 20;
const PAGE_SIZE = 100;

// The API has no search by number, but the series (the letter before the year) narrows it down.
// The documents are read page by page until the number appears.
export async function findDocumentId(text) {
  const clean = text.trim();
  if (isUuid(clean)) return clean;
  const series = clean.split("-")[0].toUpperCase();
  const params = { size: PAGE_SIZE, series: ["P", "A", "F", "R"].includes(series) ? series : undefined };
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const result = await listDocuments({ ...params, page });
    const found = result.items.find((item) => sameNumber(item.number, clean));
    if (found) return found.id;
    if (page * result.size >= result.total) break;
  }
  return null;
}
