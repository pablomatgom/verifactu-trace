import { el, emptyState, icon, labelTables, toast } from "./dom.js";
import { parseRoute } from "./lib.js";
import { create } from "./views/create.js";
import { dashboard } from "./views/dashboard.js";
import { detail } from "./views/detail.js";
import { documents } from "./views/documents.js";
import { findDocumentId } from "./views/common.js";
import { submissions } from "./views/submissions.js";

// The first segment of the address picks the view: #/documentos/<id> is the detail of a document.
const SECTIONS = [
  { key: "", label: "Panel", icon: "dashboard", title: "Panel", view: dashboard },
  { key: "documentos", label: "Documentos", icon: "list", title: "Documentos", view: (root, route) => (route.path[1] ? detail(root, route) : documents(root, route)) },
  { key: "nuevo", label: "Nuevo", icon: "plus", title: "Nuevo documento", view: create },
  { key: "envios", label: "Envíos AEAT", icon: "send", title: "Envíos a la AEAT", view: submissions },
];

const view = document.getElementById("view");
const sidebar = document.getElementById("sidebar");
let cleanup = null;

// --- Theme ---------------------------------------------------------------------------------

const THEME_KEY = "verifactu-theme";
const themeButton = document.getElementById("theme");

function storedTheme() {
  try {
    return localStorage.getItem(THEME_KEY);
  } catch {
    return null;
  }
}

function currentTheme() {
  return document.documentElement.dataset.theme || (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
}

function paintThemeButton() {
  const dark = currentTheme() === "dark";
  themeButton.replaceChildren(icon(dark ? "sun" : "moon", 18));
  themeButton.setAttribute("aria-label", dark ? "Cambiar a tema claro" : "Cambiar a tema oscuro");
}

const saved = storedTheme();
if (saved === "light" || saved === "dark") document.documentElement.dataset.theme = saved;
paintThemeButton();
themeButton.addEventListener("click", () => {
  const next = currentTheme() === "dark" ? "light" : "dark";
  document.documentElement.dataset.theme = next;
  try {
    localStorage.setItem(THEME_KEY, next);
  } catch {
    // The theme just does not survive a reload.
  }
  paintThemeButton();
});

// --- Navigation ----------------------------------------------------------------------------

const nav = document.getElementById("nav");
for (const section of SECTIONS) {
  nav.append(
    el("li", {}, el("a", { class: "nav-link", href: `#/${section.key}`, "data-section": section.key }, section.label)),
  );
}

const menuButton = document.getElementById("menu");
menuButton.addEventListener("click", () => {
  const open = sidebar.classList.toggle("open");
  menuButton.setAttribute("aria-expanded", String(open));
});

function render() {
  if (cleanup) cleanup();
  cleanup = null;
  const route = parseRoute(location.hash);
  const key = route.path[0] ?? "";
  const section = SECTIONS.find((item) => item.key === key);

  for (const link of nav.querySelectorAll(".nav-link")) {
    const active = link.dataset.section === key;
    link.classList.toggle("active", active);
    if (active) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
  sidebar.classList.remove("open");
  menuButton.setAttribute("aria-expanded", "false");

  if (!section) {
    document.title = "No encontrado · verifactu-trace";
    view.replaceChildren(emptyState("search", "Página no encontrada", "Esa dirección no existe.", el("a", { class: "btn secondary", href: "#/" }, "Ir al panel")));
    return;
  }
  document.title = `${section.title} · verifactu-trace`;
  const result = section.view(view, route);
  // A view may return what stops its timers when the person leaves.
  if (typeof result === "function") cleanup = result;
  window.scrollTo(0, 0);
  view.focus({ preventScroll: true });
}

// --- Search by number or identifier --------------------------------------------------------

const searchForm = document.getElementById("search");
const searchInput = document.getElementById("query");
searchForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const text = searchInput.value.trim();
  if (!text) return;
  searchForm.classList.add("loading");
  try {
    const id = await findDocumentId(text);
    if (id === null) {
      toast(`No hay ningún documento con el número ${text}.`, "error");
      return;
    }
    searchInput.value = "";
    location.hash = `#/documentos/${id}`;
  } catch (error) {
    toast(error.message, "error");
  } finally {
    searchForm.classList.remove("loading");
  }
});

labelTables(view);
window.addEventListener("hashchange", render);
render();
