const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

function fixture() {
  const state = new Map();
  const nodes = {sidebar: {hidden: false}, board: {hidden: false, size: {px: 410}}, panel: {hidden: true}};
  const commands = [];
  const code = fs.readFileSync("mods/agent-strip/main.js", "utf8")
    .replace(/^import .*;$/gm, "").replace("export default class", "class");
  const Strip = vm.runInNewContext(code + "\nAgentStrip", {
    View: class {}, closeOverlay: id => commands.push("close:" + id), shared: key => state.get(key), setShared: (key, value) => state.set(key, value),
    layout: () => ({children: Object.entries(nodes).map(([id, data]) => ({id, ...data}))}),
    run(cmd, args) {
      commands.push(cmd);
      if (cmd === "layout.hide" || cmd === "layout.show") nodes[args.id].hidden = cmd === "layout.hide";
      if (cmd === "layout.resize") nodes[args.id].size.px = args.px;
    }
  });
  return {strip: new Strip(), nodes, state, commands};
}

test("Focus toggles back to the prior view and preserves Files visibility and width", () => {
  const {strip, nodes} = fixture();
  nodes.panel.hidden = false;
  strip.toggleFocus();
  assert.ok(nodes.sidebar.hidden && nodes.board.hidden && nodes.panel.hidden);
  strip.toggleFocus();
  assert.ok(!nodes.sidebar.hidden && !nodes.board.hidden && !nodes.panel.hidden);
  assert.equal(nodes.board.size.px, 410);
});

test("Inbox expands the rail, Focus returns to Inbox, Spaces restores the rail", () => {
  const {strip, nodes, state} = fixture();
  nodes.board.size.px = 52;
  state.set("agent-board.collapsed", true);
  state.set("agent-board.expandedWidth", 385);
  strip.mode("inbox");
  assert.ok(nodes.sidebar.hidden && !nodes.board.hidden && nodes.panel.hidden);
  assert.equal(nodes.board.size.px, 385);
  assert.equal(state.get("agent-board.collapsed"), false);
  strip.toggleFocus();
  strip.toggleFocus();
  assert.equal(state.get("agent-board.mode"), "inbox");
  strip.mode("spaces");
  assert.ok(!nodes.sidebar.hidden && !nodes.board.hidden && nodes.panel.hidden);
  assert.equal(nodes.board.size.px, 52);
  assert.equal(state.get("agent-board.collapsed"), true);
});

test("Spaces restores navigation without closing panes or altering the active session", () => {
  const {strip, nodes, commands} = fixture();
  nodes.sidebar.hidden = true;
  strip.mode("spaces");
  assert.equal(nodes.sidebar.hidden, false);
  assert.ok(commands.every(cmd => cmd.startsWith("layout.")));
});

test("Inbox dismisses an existing Spaces preview", () => {
  const {strip, commands, state} = fixture();
  state.set("board-spaces.peek", "preview");
  strip.mode("inbox");
  assert.ok(commands.includes("close:preview"));
  assert.equal(state.get("board-spaces.peek"), null);
});
