import { mountCase } from "./case.js";
import { mountLookup } from "./lookup.js";
import { mountAsk } from "./ask.js";
import { mountResults } from "./results.js";
import { mountAgents } from "./agents.js";
import { mountHeadline } from "./headline.js";

const PANELS = [
  ["case", mountCase],
  ["lookup", mountLookup],
  ["ask", mountAsk],
];
const HASH_TO_TAB = { app: "case", case: "case", lookup: "lookup", ask: "ask" };
const tabIds = PANELS.map(([name]) => name);

const tabOf = (name) => document.getElementById(`tab-${name}`);
const panelOf = (name) => document.getElementById(`panel-${name}`);
const scrollToApp = () => document.getElementById("app").scrollIntoView();

function selectTab(name, { focus = false, remember = true } = {}) {
  tabIds.forEach((id) => {
    const on = id === name;
    const tab = tabOf(id);
    tab.setAttribute("aria-selected", String(on));
    tab.tabIndex = on ? 0 : -1;
    panelOf(id).hidden = !on;
  });
  if (focus) tabOf(name).focus();
  if (remember) history.replaceState(null, "", `#${name}`);
}

function moveTab(current, key) {
  const last = tabIds.length - 1;
  const index = tabIds.indexOf(current);
  const target = { ArrowRight: index === last ? 0 : index + 1, ArrowLeft: index === 0 ? last : index - 1, Home: 0, End: last }[key];
  if (target != null) selectTab(tabIds[target], { focus: true });
  return target != null;
}

function wireTabs() {
  tabIds.forEach((name) => {
    tabOf(name).addEventListener("click", () => selectTab(name));
    tabOf(name).addEventListener("keydown", (event) => {
      if (moveTab(name, event.key)) event.preventDefault();
    });
  });
}

function openFromHash() {
  const name = HASH_TO_TAB[location.hash.slice(1)];
  if (!name) return;
  selectTab(name, { remember: false });
  scrollToApp();
}

function openPanel(name, eventName, detail) {
  selectTab(name);
  scrollToApp();
  requestAnimationFrame(() => document.dispatchEvent(new CustomEvent(eventName, { detail })));
}

function wireHero() {
  document.getElementById("hero-sample").addEventListener("click", () => openPanel("case", "dossier:sample"));
  document.getElementById("hero-own").addEventListener("click", () => openPanel("case", "dossier:add"));
  document.addEventListener("dossier:ask", (event) => {
    if (!event.detail.routed) openPanel("ask", "dossier:ask", { ...event.detail, routed: true });
  });
}

function wireMenu() {
  const button = document.getElementById("menu-btn");
  const nav = document.getElementById("site-nav");
  const setOpen = (open) => {
    nav.classList.toggle("is-open", open);
    button.setAttribute("aria-expanded", String(open));
    button.textContent = open ? "Close" : "Menu";
  };
  button.addEventListener("click", () => setOpen(!nav.classList.contains("is-open")));
  nav.addEventListener("click", (event) => {
    if (event.target.closest("a")) setOpen(false);
  });
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || !nav.classList.contains("is-open")) return;
    setOpen(false);
    button.focus();
  });
}

function mountPanels() {
  PANELS.forEach(([name, mount]) => mount(panelOf(name)));
}

document.documentElement.classList.add("js");
wireTabs();
wireMenu();
wireHero();
openFromHash();
addEventListener("hashchange", openFromHash);
mountPanels();
mountResults(document.getElementById("results"));
mountHeadline(document.getElementById("proof"));
mountAgents(document.getElementById("agents"));
