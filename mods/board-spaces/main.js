import { View, div } from "gpui-kit";
import { h_flex, v_flex, Input, InputState } from "gpui-base";
import { checking, closeOverlay, exec, layout, machines, openOverlay, panes, props, run, setShared, shared, spaces, theme, window } from "herdr";

const PREFS = "board-spaces.preferences";
const DENSITY = "agent-board.density";
const WIDE = 180;
const DEFAULT_WIDTH = 260;
const sizes = {
  compact: { row: 27, group: 24, text: 11, indent: 10 },
  normal: { row: 34, group: 28, text: 12, indent: 12 },
  expanded: { row: 46, group: 33, text: 13, indent: 14 },
};
const states = { blocked: "Blocked", done: "Done · unreviewed", working: "Working", idle: "Idle" };
const attention = s => s.status === "blocked" || s.status === "done";
const machineOf = s => s.machine ?? null;
const machineName = m => m ?? "This computer";
const groupKey = (...parts) => JSON.stringify(parts);
const normalizePath = path => path.replace(/\\/g, "/").replace(/\/+$/, "") || "/";
const tail = path => normalizePath(path).split("/").filter(Boolean).at(-1) ?? "/";
const own = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
const dictionary = value => value && typeof value === "object" && !Array.isArray(value) ? value : {};
const density = () => {
  const value = shared(DENSITY);
  return own(sizes, value) ? value : "normal";
};

function preferences() {
  const saved = dictionary(shared(PREFS));
  return {
    favorites: Array.isArray(saved.favorites) ? saved.favorites : [],
    folders: dictionary(saved.folders),
    groups: dictionary(saved.groups),
    folded: saved.folded === true,
    width: Number.isFinite(saved.width) && saved.width >= WIDE ? saved.width : DEFAULT_WIDTH,
  };
}
const patch = change => setShared(PREFS, { ...preferences(), ...change });
const folderOf = (p, id) => own(p.folders, id) && typeof p.folders[id] === "string" ? p.folders[id] : "";
const isFolded = (p, key) => own(p.groups, key) ? p.groups[key] === true : p.folded;

function sidebar(node) {
  if (node?.id === "sidebar") return node;
  for (const child of node?.children ?? []) {
    const found = sidebar(child);
    if (found) return found;
  }
  return null;
}

function bucket(items, keyFor) {
  const groups = new Map();
  for (const item of items) {
    const key = keyFor(item);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }
  return groups;
}

function locations(ss) {
  const cwdByTab = new Map();
  for (const pane of panes()) {
    if (pane.cwd && !cwdByTab.has(pane.tab)) cwdByTab.set(pane.tab, pane.cwd);
  }
  return ss.map(space => {
    const cwd = space.tabs?.map(tab => cwdByTab.get(tab.id)).find(Boolean) || space.folder || "";
    return { space, cwd, key: groupKey(machineOf(space), cwd) };
  });
}

// Git's common directory independently identifies the same repo in linked worktrees.
// The probe is read-only; no shell interpolation, and never a local fallback for remote paths.
async function discover({ cwd, space }) {
  const result = await exec("git", ["rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir"],
    { cwd, on: machineOf(space), timeout: 4000 });
  if (result.code !== 0) return null;
  const [root, rawCommon] = result.stdout.trimEnd().split(/\r?\n/);
  if (!root || !rawCommon) return null;
  const top = normalizePath(root), common = normalizePath(rawCommon);
  const repo = common.endsWith("/.git") ? tail(common.slice(0, -5)) : tail(common).replace(/\.git$/, "");
  return { common, repo, linked: common !== `${top}/.git` };
}

function button(id, label, title, t, onClick, width = 25) {
  return h_flex().id(id).w(width).h(25).flex_none().items_center().justify_center().rounded(5)
    .text_size(12).text_color(t.muted).cursor_pointer().accessibility_label(title).tooltip(title)
    .hover(el => el.bg(t.hover)).on_click(onClick).child(label);
}

function statusMark(space, t) {
  const color = t[space.status] ?? t.dim;
  return div().size(7).flex_none().rounded(7)
    .when(space.status === "idle", el => el.border(1).border_color(color))
    .when(space.status !== "idle", el => el.bg(color));
}

function badge(items, t) {
  const urgent = items.filter(item => attention(item.space));
  const working = items.filter(({ space }) => space.status === "working").length;
  return h_flex().gap(5).items_center().flex_none().text_size(10)
    .child(div().text_color(t.dim).child(String(items.length)))
    .when(urgent.length > 0, el => el.child(div().px(4).rounded(4).bg(t.raised)
      .text_color(urgent.some(({ space }) => space.status === "blocked") ? t.blocked : t.done)
      .tooltip(`${urgent.length} need you`).child(`!${urgent.length}`)))
    .when(working > 0, el => el.child(div().text_color(t.working).tooltip(`${working} working`).child(`● ${working}`)));
}

export default class BoardSpaces extends View {
  init(_initial, cx) {
    const initial = props() ?? {};
    this.metadata = new Map();
    this.refreshing = false;
    this.measured = null;
    this.drag = null;
    this.clickGuard = null;
    this.hoverVersion = 0;
    this.hoverOpen = false;
    this.hovered = false;
    if (initial.mode === "folder") {
      this.field = InputState.new({ placeholder: "Folder name", value: folderOf(preferences(), initial.space) });
      this.field.on("submit", () => this.assignFolder(this.field.value()));
      return;
    }
    this.field = InputState.new({ placeholder: "Search spaces" });
    this.field.on("change", (_event, cx) => cx.notify());
    if (!checking()) {
      if (initial.mode === "peek") {
        // Also dismiss if the pointer left during mount and never entered this window.
        cx.timer.after(1800, () => { if (!this.hoverOpen && initial.overlay) closeOverlay(initial.overlay); });
      }
      this.refresh(cx);
      if (initial.mode !== "peek") cx.timer.every(6000, cx => this.refresh(cx));
    }
  }

  refresh(cx) {
    if (this.refreshing || window()?.visible === false) return;
    const list = locations(spaces());
    const live = new Set(list.map(item => item.key));
    for (const key of this.metadata.keys()) if (!live.has(key)) this.metadata.delete(key);
    const ready = new Map(machines().map(m => [m.name, m.layout === "ready"]));
    const now = Date.now();
    const todo = [...new Map(list.map(item => [item.key, item])).values()]
      .filter(({ space, cwd, key }) => cwd && (ready.get(machineOf(space)) ?? true) &&
        (this.metadata.get(key)?.until ?? 0) <= now);
    if (!todo.length) return;
    this.refreshing = true;
    cx.spawn(async cx => {
      let next = 0;
      const worker = async () => {
        while (next < todo.length) {
          const item = todo[next++];
          try {
            const data = await discover(item);
            this.metadata.set(item.key, { data, until: Date.now() + (data ? 90000 : 30000) });
          } catch {
            const cached = this.metadata.get(item.key)?.data ?? null;
            this.metadata.set(item.key, { data: cached, until: Date.now() + 30000 });
          }
          cx.notify();
        }
      };
      try { await Promise.all(Array.from({ length: Math.min(3, todo.length) }, worker)); }
      finally { this.refreshing = false; }
    });
  }

  assignFolder(value) {
    const { space, overlay } = props();
    if (spaces().some(s => s.id === space)) {
      const folders = { ...preferences().folders, [space]: value.trim().slice(0, 64) };
      if (!folders[space]) delete folders[space];
      patch({ folders });
    }
    closeOverlay(overlay);
  }

  folderDialog(t) {
    const { space, overlay } = props();
    const list = spaces();
    const target = list.find(s => s.id === space);
    const pref = preferences();
    const labels = target ? [...new Set(list.filter(s => machineOf(s) === machineOf(target))
      .map(s => folderOf(pref, s.id)).filter(Boolean))].sort() : [];
    return v_flex().size_full().p(12).gap(8).text_color(t.foreground)
      .child(div().font_semibold().truncate().child(target ? `Folder for ${target.name}` : "Space unavailable"))
      .when(!!target, el => el.child(Input.new(this.field).id("folder-name").w_full())
        .child(v_flex().id("folder-choices").flex_1().min_h(0).overflow_y_scrollbar().gap(2)
          .children(labels.map(label => div().id(`folder-choice-${label}`).flex_none().px(6).py(3).rounded(4)
            .cursor_pointer().hover(el => el.bg(t.hover)).on_click(() => this.assignFolder(label)).child(label))))
        .child(h_flex().flex_none().gap(5)
          .child(button("folder-save", "Save", "Save folder", t, () => this.assignFolder(this.field.value()), 45))
          .child(button("folder-remove", "Ungroup", "Remove from folder", t, () => this.assignFolder(""), 60))))
      .child(button("folder-cancel", "Cancel", "Close folder editor", t, () => closeOverlay(overlay), 52));
  }

  favorite(id) {
    const ids = new Set(preferences().favorites);
    if (ids.has(id)) ids.delete(id); else ids.add(id);
    patch({ favorites: [...ids] });
  }

  toggleRail(rail) {
    ++this.hoverVersion;
    const node = sidebar(layout());
    if (!node) return;
    if (!rail) {
      const width = this.measured?.width ?? node.size?.px;
      if (Number.isFinite(width) && width >= WIDE) patch({ width });
    }
    const min = Number.isFinite(node.min) ? node.min : 0;
    const max = Number.isFinite(node.max) ? node.max : Infinity;
    const width = rail ? this.lastWide ?? preferences().width : window()?.platform === "macos" ? 76 : 52;
    run("layout.resize", { id: "sidebar", px: Math.max(min, Math.min(max, width)) });
  }

  enterRail(hovered, cx) {
    this.hovered = hovered;
    const version = ++this.hoverVersion;
    if (!hovered) return;
    cx.timer.after(280, () => {
      const b = this.railBounds;
      if (!this.hovered || version !== this.hoverVersion || !b || b.height <= 0 || b.width >= WIDE) return;
      if (["focus", "inbox"].includes(shared("agent-board.mode"))) return;
      const id = openOverlay({ mod: "board-spaces", kind: "window", frame: "none", key: "board-spaces-peek",
        at: { x: b.x, y: b.y }, width: Math.max(238, Math.min(390, preferences().width)), height: Math.max(180, b.height),
        props: { mode: "peek" } });
      setShared("board-spaces.peek", id);
    });
  }

  enterPeek(hovered, cx) {
    if (hovered) this.hoverOpen = true;
    this.hovered = hovered;
    const version = ++this.hoverVersion;
    if (!hovered) cx.timer.after(200, () => {
      if (version === this.hoverVersion && !this.hovered) closeOverlay(props().overlay);
    });
  }

  picker() {
    ++this.hoverVersion;
    openOverlay({ mod: "picker", kind: "popup", width: 640, height: 0.8 });
  }

  menu(id) {
    ++this.hoverVersion;
    this.drag = null;
    openOverlay({ mod: "menu", kind: "popup", width: 200, height: 260, props: { tab: "space", target: { id } } });
  }

  select(id) {
    ++this.hoverVersion;
    if (!spaces().some(space => space.id === id)) return;
    run("space.select", { id });
    const context = props();
    if (context?.mode === "peek") closeOverlay(context.overlay);
  }

  trackDrop(space, copy, event, cx) {
    const drag = this.drag;
    if (!drag || event.pressed_button && event.pressed_button !== "left") return;
    const { x, y } = event.position;
    if (!drag.moved && Math.hypot(x - drag.x, y - drag.y) < 5) return;
    drag.moved = true;
    const edge = event.bounds && drag.id !== space.id && drag.machine === machineOf(space)
      ? (y < event.bounds.y + event.bounds.height / 2 ? "before" : "after") : null;
    if (drag.target !== copy || drag.edge !== edge) {
      drag.target = copy;
      drag.edge = edge;
      cx.notify();
    }
  }

  release(space, event, cx) {
    const drag = this.drag;
    this.drag = null;
    if (!drag?.moved) return;
    const guard = {};
    this.clickGuard = guard;
    cx.timer.after(90, () => { if (this.clickGuard === guard) this.clickGuard = null; });
    cx.notify();
    if (!event.bounds || drag.id === space.id) return;
    const all = spaces();
    const source = all.find(s => s.id === drag.id), target = all.find(s => s.id === space.id);
    if (!source || !target || machineOf(source) !== machineOf(target)) return;
    const old = all.indexOf(source);
    const newOrder = all.filter(s => s !== source);
    const index = newOrder.indexOf(target) + Number(event.position.y >= event.bounds.y + event.bounds.height / 2);
    if (old !== index) run("space.move", { id: source.id, index: index + 1 });
  }

  row(item, kind, level, t, scale, pref, rail = false) {
    const { space, cwd, git } = item;
    const id = `space-${kind}-${space.id}`;
    const marked = pref.favorites.includes(space.id);
    const checkout = kind === "main" && git;
    const label = checkout ? (space.branch || space.name) : space.name;
    const detail = [git?.repo, space.branch].filter(Boolean).join(" · ");
    const title = [space.name, machineName(machineOf(space)), detail, cwd, states[space.status]].filter(Boolean).join(" · ");
    const dragEdge = this.drag?.target === id && this.drag.edge;
    const core = h_flex().id(id).h(rail ? 34 : scale.row).flex_1().min_w(0).items_center()
      .gap(6).rounded(5).cursor_pointer().accessibility_label(title).tooltip(title)
      .when(space.active, el => el.bg(t.selected)).hover(el => el.bg(t.hover))
      .on_mouse_down("right", () => this.menu(space.id))
      .on_click(() => {
        if (this.clickGuard) { this.clickGuard = null; return; }
        this.select(space.id);
      });
    if (rail) return core.flex_none().justify_center().child(h_flex().gap(3).items_center()
      .child(div().text_size(13).font_semibold().text_color(space.active ? t.accent : t.foreground)
        .child(Array.from(space.name.trim())[0]?.toUpperCase() ?? "·"))
      .child(statusMark(space, t)));
    return h_flex().id(`row-${kind}-${space.id}`).flex_none().items_center().gap(1).pl(5 + level * scale.indent).pr(5)
      .child(core.px(5).text_size(scale.text)
        .when(dragEdge === "before", el => el.border_t(2).border_color(t.accent))
        .when(dragEdge === "after", el => el.border_b(2).border_color(t.accent))
        .on_mouse_down("left", (event, cx) => {
          this.clickGuard = null;
          this.drag = { id: space.id, machine: machineOf(space), ...event.position, moved: false, target: null, edge: null };
          cx.notify();
        })
        .on_mouse_move((event, cx) => this.trackDrop(space, id, event, cx))
        .on_mouse_up("left", (event, cx) => this.release(space, event, cx))
        .when(!checkout, el => el.child(statusMark(space, t)))
        .when(!!checkout, el => el.child(div().flex_none().text_color(t[space.status] ?? t.dim)
          .tooltip(git.linked ? "Linked worktree" : "Primary checkout").child(git.linked ? "⎇" : "●")))
        .child(v_flex().flex_1().min_w(0).justify_center()
          .child(div().min_w(0).truncate().text_color(space.active ? t.accent : t.foreground).child(label))
          .when(!checkout && scale === sizes.expanded && !!(detail || cwd), el => el.child(div().min_w(0).truncate().text_size(10)
            .text_color(t.dim).child(detail || cwd))))
        .when(!checkout && scale === sizes.normal && !!space.branch && (this.measured?.width ?? DEFAULT_WIDTH) >= 230,
          el => el.child(div().max_w(76).truncate().text_size(10)
          .text_color(t.dim).child(space.branch))))
      .when(kind === "main", el => el
        .child(button(`favorite-${space.id}`, marked ? "★" : "☆", marked ? "Remove from Favorites" : "Add to Favorites", t,
          () => this.favorite(space.id), 21))
        .child(button(`folder-${space.id}`, "▤", "Move to folder", t,
          () => openOverlay({ mod: "board-spaces", kind: "dialog", width: 286, height: 250,
            props: { mode: "folder", space: space.id } }), 21)))
      .when(kind === "favorite", el => el.child(button(`unfavorite-${space.id}`, "★", "Remove from Favorites", t,
        () => this.favorite(space.id), 21)));
  }

  section({ key, label, level, items, show, pref, searching, t, scale, extra }) {
    const folded = !searching && isFolded(pref, key);
    const header = h_flex().id(`group-${key}`).flex_1().min_w(0).h(scale.group).gap(5).items_center().px(4)
      .rounded(5).text_size(11).text_color(t.muted).cursor_pointer().hover(el => el.bg(t.hover))
      .accessibility_label(`${label}, ${items.length} spaces${folded ? ", collapsed" : ""}`)
      .on_click(() => { if (!searching) patch({ groups: { ...preferences().groups, [key]: !folded } }); })
      .child(div().w(10).flex_none().child(folded ? "▸" : "▾"))
      .child(div().flex_1().min_w(0).truncate().font_semibold()
        .when(items.some(({ space }) => space.active), el => el.text_color(t.accent)).child(label))
      .child(badge(items, t));
    return v_flex().flex_none()
      .child(h_flex().gap(2).items_center().pl(5 + level * scale.indent).pr(6).child(header).children(extra ?? []))
      .when(!folded, el => el.children(show()));
  }

  repos(items, level, section, renderRow, prefix) {
    return [...bucket(items, item => item.git?.common ?? null)].flatMap(([common, group]) => {
      if (common === null) return group.map(item => renderRow(item, level));
      const ordered = [...group.filter(item => !item.git.linked), ...group.filter(item => item.git.linked)];
      return [section(groupKey(...prefix, "repo", common), `◇ ${group[0].git.repo}`, level, group,
        () => ordered.map(item => renderRow(item, level + 1)))];
    });
  }

  hierarchy(visible, all, pref, searching, t, scale, machineStates) {
    const section = (key, label, level, items, show, extra) => this.section({ key, label, level, items, show, extra, pref, searching, t, scale });
    const renderRow = (item, depth) => this.row(item, "main", depth, t, scale, pref);
    const favorite = visible.filter(({ space }) => pref.favorites.includes(space.id));
    const byMachine = bucket(visible, ({ space }) => machineOf(space));
    const keys = searching ? [...byMachine.keys()] : [...new Set([...machineStates.keys(), ...all.map(({ space }) => machineOf(space))])];
    return [
      ...(favorite.length ? [section(groupKey("favorites"), "Favorites", 0, favorite,
        () => favorite.map(item => this.row(item, "favorite", 1, t, scale, pref)))] : []),
      ...keys.map(machine => {
        const items = byMachine.get(machine) ?? [];
        const state = machineStates.get(machine);
        const extra = state === "loading" || state === "unavailable"
          ? [div().text_size(10).text_color(t.dim).child(state === "loading" ? "Loading…" : "Unavailable")]
          : [button(machine === null ? "spaces-new-local" : `machine-new-${machine}`, "+", `New space on ${machineName(machine)}`, t,
            () => run("space.new", { machine: machine ?? "" }), 20)];
        return section(groupKey("machine", machine), machineName(machine), 0, items, () =>
          [...bucket(items, ({ folder }) => folder)].flatMap(([folder, group]) => folder
            ? [section(groupKey("machine", machine, "folder", folder), `▤ ${folder}`, 1, group,
              () => this.repos(group, 2, section, renderRow, ["machine", machine, "folder", folder]))]
            : this.repos(group, 1, section, renderRow, ["machine", machine, "ungrouped"])), extra);
      }),
    ];
  }

  render() {
    const t = theme();
    const { mode, overlay } = props() ?? {};
    if (mode === "folder") return this.folderDialog(t);
    const peek = mode === "peek";
    const pref = preferences();
    const densityName = density(), scale = sizes[densityName];
    const node = sidebar(layout());
    const rail = !peek && (this.measured?.width ?? node?.size?.px ?? DEFAULT_WIDTH) < WIDE;
    const ss = locations(spaces()).map(item => ({ ...item, git: this.metadata.get(item.key)?.data,
      folder: folderOf(pref, item.space.id) }));
    const needs = ss.filter(({ space }) => attention(space));
    const measure = (size, cx) => {
      if (this.measured?.width === size.width) return;
      this.measured = size;
      if (size.width >= WIDE) this.lastWide = size.width;
      cx.notify();
    };
    if (rail) {
      const list = [...ss.filter(({ space }) => pref.favorites.includes(space.id)),
        ...ss.filter(({ space }) => !pref.favorites.includes(space.id))];
      return v_flex().id("spaces-rail").size_full().min_h(0).bg(t.chrome).p(3).items_center().gap(3)
        .on_size_change(measure).on_hover((hovered, cx) => this.enterRail(hovered, cx))
        .on_mouse_move(event => { this.railBounds = event.bounds; })
        .child(button("spaces-rail-toggle", "»", "Expand sidebar", t, () => this.toggleRail(true)))
        .child(button("spaces-picker", "⌕", "Open native picker", t, () => this.picker()))
        .child(button("spaces-new", "+", "New space", t, () => { ++this.hoverVersion; run("space.new", {}); }))
        .when(needs.length > 0, el => el.child(div().text_size(10)
          .text_color(needs.some(({ space }) => space.status === "blocked") ? t.blocked : t.done)
          .tooltip(`${needs.length} need you`).child(`!${needs.length}`)))
        .child(v_flex().id("spaces-rail-scroll").w_full().flex_1().min_h(0).overflow_y_scrollbar().gap(2)
          .children(list.map(item => this.row(item, "rail", 0, t, scale, pref, true))));
    }
    const words = this.field.value().trim().toLowerCase().split(/\s+/).filter(Boolean);
    const visible = ss.filter(({ space, cwd, git, folder }) => {
      const text = [space.name, space.branch, machineName(machineOf(space)), cwd, git?.repo, folder].join(" ").toLowerCase();
      return words.every(word => text.includes(word));
    });
    // When starting from expanded default, the button is Collapse all. One local
    // override after global folding is enough to make it Collapse all again.
    const allFolded = pref.folded && !Object.values(pref.groups).includes(false);
    const machineStates = new Map(machines().map(m => [m.name, m.layout]));
    if (!machineStates.has(null)) machineStates.set(null, "ready");
    return v_flex().id("spaces-panel").size_full().min_h(0).min_w(0).bg(t.chrome).text_size(scale.text)
      .when(!peek, el => el.on_size_change(measure))
      .when(peek, el => el.rounded(8).border(1).border_color(t.border)
        .on_hover((hovered, cx) => this.enterPeek(hovered, cx))
        .on_mouse_move(() => { this.hoverOpen = true; })
        .on_mouse_down("left", (_event, cx) => cx.stop_propagation()))
      .on_mouse_up("left", (_event, cx) => {
        if (this.drag) { this.drag = null; cx.notify(); }
      })
      .on_mouse_down_out((_event, cx) => {
        if (this.drag) { this.drag = null; cx.notify(); }
      })
      .child(h_flex().flex_none().px(7).py(4).gap(2).items_center()
        .child(div().flex_1().min_w(0).truncate().font_semibold().text_color(t.foreground).child("Spaces"))
        .child(button("spaces-picker", "⌕", "Open native picker", t, () => this.picker()))
        .child(button("spaces-new", "+", "New space", t, () => run("space.new", {})))
        .child(button("spaces-rail-toggle", peek ? "×" : "«", peek ? "Close Spaces preview" : "Fold sidebar to icon rail", t,
          () => peek ? closeOverlay(overlay) : this.toggleRail(false))))
      .child(h_flex().flex_none().px(7).gap(4).items_center()
        .child(div().id("spaces-search").flex_1().min_w(0).on_key_down((event, cx) => {
          if (event.key === "escape" && this.field.value()) {
            this.field.set_value("");
            cx.stop_propagation();
            cx.notify();
          }
        }).child(Input.new(this.field).w_full()))
        .child(button("spaces-density", densityName === "compact" ? "≡" : densityName === "normal" ? "☰" : "☷",
          `Density: ${densityName}. Click to change`, t,
          () => setShared(DENSITY, { compact: "normal", normal: "expanded", expanded: "compact" }[densityName]))))
      .child(h_flex().flex_none().h(25).px(8).gap(5).items_center().text_size(10)
        .child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(words.length
          ? `${visible.length} of ${ss.length} spaces` : `${ss.length} ${ss.length === 1 ? "space" : "spaces"}`))
        .when(needs.length > 0, el => el.child(div().text_color(needs.some(({ space }) => space.status === "blocked") ? t.blocked : t.done)
          .child(`${needs.length} need you`)))
        .when(!words.length, el => el.child(button("fold-all", allFolded ? "⌄" : "⌃", allFolded ? "Expand all groups" : "Collapse all groups", t,
          () => patch({ folded: !allFolded, groups: {} }), 22))))
      .child(v_flex().id("space-scroll").flex_1().min_h(0).overflow_y_scrollbar()
        .when(words.length > 0 && !visible.length, el => el.child(div().px(10).py(8).text_color(t.dim).child("No matching spaces")))
        .children(this.hierarchy(visible, ss, pref, words.length > 0, t, scale, machineStates)));
  }
}
