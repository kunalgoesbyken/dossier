import { h, copyText, announce } from "./dom.js";

const TOOLS = [
  ["case_timeline(case_id, as_of)", "A customer file: the dated timeline, where documents disagree, and what they held on a date."],
  ["screen_person(name, date)", "The roles a public figure held on a date, with quotes and sources."],
  ["check_role(name, date)", "The role held on a date, with its sources."],
  ["ask_media(question, as_of)", "A news question that needs several articles."],
  ["entity_timeline(name, as_of)", "Every dated record for one name."],
  ["changes(name, since)", "What the graph learned about a name since a date."],
];

const COPIED_MS = 1800;

const configFor = (origin) => JSON.stringify({ mcpServers: { dossier: { type: "http", url: `${origin}/mcp` } } }, null, 2);

function copyButton(getText) {
  const button = h("button", { class: "btn btn--sm", type: "button", text: "Copy" });
  button.addEventListener("click", async () => {
    const done = await copyText(getText());
    button.textContent = done ? "Copied" : "Select and copy it";
    announce(done ? "Copied the MCP config" : "Copy failed. Select the text and copy it.");
    setTimeout(() => {
      button.textContent = "Copy";
    }, COPIED_MS);
  });
  return button;
}

const toolRow = ([signature, summary]) => h("li", null, h("code", { text: signature }), h("span", { class: "muted", text: summary }));

export function mountAgents(container) {
  const host = container.querySelector(".container") || container;
  const config = configFor(location.origin);
  host.append(
    h("p", { class: "band-intro", text: "Dossier is also an MCP server. Add this to any MCP client." }),
    h(
      "div",
      { class: "agents-grid" },
      h(
        "div",
        { class: "config" },
        h("div", { class: "config-head" }, h("h3", { id: "config-title", text: "MCP config" }), copyButton(() => config)),
        h("pre", { class: "config-code", tabindex: "0", "aria-labelledby": "config-title" }, h("code", { text: config }))
      ),
      h("div", { class: "tools" }, h("h3", { text: "Tools" }), h("ul", { class: "rule-list tool-list" }, TOOLS.map(toolRow)))
    )
  );
}
