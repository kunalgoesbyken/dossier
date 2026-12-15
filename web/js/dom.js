const SVG_NS = "http://www.w3.org/2000/svg";
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const FORM_CONTROLS = "button, input, select, textarea, fieldset";

function setProp(el, key, value) {
  if (key.startsWith("aria-")) {
    if (value != null) el.setAttribute(key, String(value));
    return;
  }
  if (value == null || value === false) return;
  if (key === "class") el.setAttribute("class", value);
  else if (key === "text") el.textContent = value;
  else if (key === "dataset") Object.assign(el.dataset, value);
  else if (key === "style") Object.entries(value).forEach(([name, item]) => el.style.setProperty(name, item));
  else if (key === "value") el.value = value;
  else if (key.startsWith("on")) el.addEventListener(key.slice(2), value);
  else el.setAttribute(key, value === true ? "" : value);
}

function build(el, props, children) {
  Object.entries(props || {}).forEach(([key, value]) => setProp(el, key, value));
  for (const child of children.flat(Infinity)) if (child != null && child !== false) el.append(child);
  return el;
}

export const h = (tag, props, ...children) => build(document.createElement(tag), props, children);

export const svg = (tag, props, ...children) => build(document.createElementNS(SVG_NS, tag), props, children);

export const clear = (el) => {
  el.replaceChildren();
  return el;
};

export const setBusy = (el, busy) => {
  const controls = el.matches("form") ? [...el.elements] : [el];
  controls.forEach((control) => {
    if (control.matches(FORM_CONTROLS)) control.disabled = busy;
  });
  el.setAttribute("aria-busy", String(busy));
};

export const announce = (text) => {
  const status = document.getElementById("status");
  if (!status) return;
  status.textContent = "";
  setTimeout(() => {
    status.textContent = text;
  }, 60);
};

export const showError = (box, message, retry) => {
  clear(box);
  box.hidden = !message;
  if (!message) return;
  box.append(h("span", { text: message }));
  if (retry) box.append(h("button", { class: "btn btn--sm", type: "button", text: "Try again", onclick: retry }));
  announce(message);
};

export const startClock = (el) => {
  const started = Date.now();
  const tick = () => {
    const seconds = Math.floor((Date.now() - started) / 1000);
    el.textContent = seconds >= 5 ? `${seconds} s` : "";
  };
  const timer = setInterval(tick, 1000);
  return () => {
    clearInterval(timer);
    el.textContent = "";
  };
};

export const prefersReducedMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

export const reveal = (el) => {
  el.scrollIntoView({ behavior: prefersReducedMotion() ? "auto" : "smooth", block: "start" });
  const heading = el.matches("h1, h2, h3, h4, [tabindex]") ? el : el.querySelector("h1, h2, h3, h4");
  if (!heading) return;
  if (!heading.hasAttribute("tabindex")) heading.setAttribute("tabindex", "-1");
  heading.focus({ preventScroll: true });
};

export const todayLocal = () => {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
};

const DATE_PARTS = /^(\d{4})(?:-(\d{2}))?(?:-(\d{2}))?$/;

const formatDate = (iso) => {
  const match = DATE_PARTS.exec(String(iso));
  if (!match) return String(iso);
  const [, year, month, day] = match;
  if (!month) return year;
  const monthName = MONTHS[Number(month) - 1] || month;
  return day ? `${Number(day)} ${monthName} ${year}` : `${monthName} ${year}`;
};

export const fmt = {
  int: (n) => Number(n).toLocaleString("en-US"),
  pct: (x, digits = 1) => `${(x * 100).toFixed(digits)}%`,
  usd: (x) => `$${Number(x).toFixed(x < 0.01 ? 4 : 2)}`,
  ms: (x) => (x < 1000 ? `${Math.round(x)} ms` : `${(x / 1000).toFixed(1)} s`),
  date: formatDate,
};

export const safeHref = (url) => {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" ? parsed.href : null;
  } catch {
    return null;
  }
};

const copyWithSelection = (text) => {
  const box = h("textarea", { class: "sr-only", "aria-hidden": "true", tabindex: "-1", value: text });
  document.body.append(box);
  box.select();
  const done = document.execCommand("copy");
  box.remove();
  return done;
};

export const copyText = async (text) => {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return copyWithSelection(text);
  }
};

const bodyCell = (content, label, index, numeric) => {
  const props = { "data-label": label, class: numeric.includes(index) ? "num" : null };
  return index === 0 ? h("th", { ...props, scope: "row" }, content) : h("td", props, content);
};

export const table = ({ heads, rows, caption, className, numeric = [] }) =>
  h(
    "table",
    { class: ["stack", className].filter(Boolean).join(" ") },
    caption ? h("caption", { text: caption }) : null,
    h("thead", null, h("tr", null, heads.map((head, index) => h("th", { scope: "col", class: numeric.includes(index) ? "num" : null, text: head })))),
    h("tbody", null, rows.map((row) => h("tr", null, row.map((cell, index) => bodyCell(cell, heads[index], index, numeric)))))
  );
