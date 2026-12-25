const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = readFileSync(path.join(__dirname, '../mods/agent-board/main.js'), 'utf8')
  .replace(/^import\s+[^;]+;\s*/gm, '')
  .replace('export default class AgentBoard', 'globalThis.AgentBoard = class AgentBoard');
const now = 2_000_000_000_000;
const agent = (address, status, space = 'here') => ({
  address, status, space, space_name: space, pane: `pane-${address}`, title: address,
});

function element() {
  const node = { entries: [], calls: {} };
  const proxy = new Proxy(node, {
    get(target, key) {
      if (key in target) return target[key];
      if (key === 'child') return child => { node.entries.push(child); return proxy; };
      if (key === 'children') return children => { node.entries.push(...children); return proxy; };
      if (key === 'when') return (condition, fn) => { if (condition) fn(proxy); return proxy; };
      return (...args) => { node.calls[key] = args; return proxy; };
    },
  });
  return proxy;
}

function nodes(root) {
  return root?.entries ? [root, ...root.entries.flatMap(nodes)] : [];
}
function find(root, id) { return nodes(root).find(node => node.calls.id?.[0] === id); }
function labels(root) { return nodes(root).flatMap(node => node.entries.filter(child => typeof child === 'string')); }

function harness({ list = [], kids = [], paneList = [], storage = new Map(), settings = {}, width = 360 } = {}) {
  const shared = new Map(Object.entries(settings));
  const runs = [], closed = [], opened = [], orders = [], timers = [], tasks = [];
  const board = { id: 'board', size: { px: width }, type: 'block' };
  let focus = { space: 'here' };
  let props = {};
  const cx = { timer: { every() {}, after(_ms, fn) { timers.push(fn); } }, spawn(fn) { tasks.push(fn); }, notify() {}, stop_propagation() {} };
  let deliver;
  const sandbox = {
    View: class {}, div: element, image: element, svg: element, h_flex: element, v_flex: element,
    agents: () => list, terminals: () => kids, panes: () => paneList, spaces: () => [], focused: () => focus,
    theme: () => ({}), run: (name, args) => runs.push([name, { ...args }]),
    setAgentOrder: addresses => orders.push(Array.from(addresses)), layout: () => board,
    props: () => props, shared: key => shared.get(key), setShared: (key, value) => shared.set(key, value),
    openOverlay: spec => { opened.push(spec); return 'peek-id'; }, closeOverlay: id => closed.push(id),
    nextCommand: () => new Promise(resolve => { deliver = resolve; }),
    localStorage: { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) },
    Date: { now: () => now }, window: { viewport_size: () => ({ width, height: 500 }) },
  };
  vm.runInNewContext(source, sandbox, { filename: 'mods/agent-board/main.js' });
  const create = () => { const view = new sandbox.AgentBoard(); view.init(props, cx); return view; };
  const view = create();
  const render = () => view.render();
  const click = (root, id) => {
    const node = find(root, id);
    assert.ok(node, `missing control: ${id}`);
    node.calls.on_click[0]({}, cx);
  };
  return { create, view, render, click, shared, board, runs, closed, opened, orders, timers, storage, cx,
    startCommands: () => { void tasks[0](cx); },
    command: async command => { deliver(command); await new Promise(resolve => setImmediate(resolve)); },
    focus: value => { focus = value; }, props: value => { props = value; } };
}

const key = name => `agent-board.${name}`;

test('section folds are independent, persisted, and collapse-all has an inverse', () => {
  const h = harness({ list: [agent('blocked', 'blocked'), agent('worker', 'working'), agent('idle', 'idle')] });
  h.click(h.render(), 'section-working');
  assert.equal(find(h.render(), 'card-worker'), undefined);
  assert.ok(find(h.render(), 'card-blocked'));
  assert.ok(find(h.render(), 'idle-idle'));
  assert.equal(find(h.create().render(), 'card-worker'), undefined);
  h.click(h.render(), 'board-collapse-all');
  let root = h.render();
  assert.equal(find(root, 'card-blocked'), undefined);
  assert.equal(find(root, 'idle-idle'), undefined);
  assert.ok(find(root, 'section-needs-you'));
  h.click(root, 'board-collapse-all');
  root = h.render();
  assert.ok(find(root, 'card-blocked'));
  assert.ok(find(root, 'card-worker'));
  assert.ok(find(root, 'idle-idle'));
});

test('current space follows focus, persists, and inbox temporarily forces all across rail and dock', () => {
  const h = harness({ list: [agent('one', 'working'), agent('two', 'working', 'away')] });
  h.click(h.render(), 'board-filter');
  assert.ok(find(h.render(), 'card-one'));
  assert.equal(find(h.create().render(), 'card-two'), undefined);
  assert.deepEqual(h.orders.at(-1), ['one']);
  h.focus({ space: 'away' });
  assert.ok(find(h.render(), 'card-two'));
  assert.equal(find(h.render(), 'card-one'), undefined);
  h.shared.set(key('collapsed'), true);
  assert.equal(find(h.render(), 'rail-one'), undefined);
  assert.ok(find(h.render(), 'rail-two'));
  h.shared.set(key('mode'), 'inbox');
  h.shared.set(key('collapsed'), false); // parent switches layout presentation
  const root = h.render();
  assert.ok(find(root, 'card-one'));
  assert.ok(find(root, 'card-two'));
  assert.equal(find(root, 'board-filter'), undefined);
  h.shared.delete(key('mode'));
  assert.equal(find(h.render(), 'card-one'), undefined);
});

test('inbox Next focuses only blocked/done agents and wraps in board order', async () => {
  const h = harness({ settings: { [key('mode')]: 'inbox' }, list: [agent('a', 'blocked'), agent('b', 'done', 'away'), agent('w', 'working')] });
  h.startCommands();
  h.click(h.render(), 'board-next-needs-you');
  h.focus({ terminal: 'a' });
  h.click(h.render(), 'section-needs-you');
  assert.equal(find(h.render(), 'card-b'), undefined);
  h.click(h.render(), 'board-next-needs-you');
  h.focus({ terminal: 'b' });
  await h.command('next-needs-you');
  assert.deepEqual(h.runs, ['a', 'b', 'a'].map(a => ['pane.focus', { pane: `pane-${a}` }]));
  assert.equal(find(harness({ settings: { [key('mode')]: 'inbox' }, list: [agent('w', 'working')] }).render(), 'board-next-needs-you'), undefined);
});

test('helper folds persist per agent, keep attention visible, and keep preview/focus behavior', () => {
  const h = harness({ list: [agent('parent', 'working'), agent('other', 'idle')],
    kids: [
      { address: 'ordinary', parent: 'parent', state: 'live', status: 'working' },
      { address: 'urgent', parent: 'parent', state: 'live', status: 'blocked' },
      { address: 'attached', parent: 'other', state: 'live', status: 'idle' },
    ], paneList: [{ terminal: 'attached', pane: 'helper-pane' }] });
  h.click(h.render(), 'helpers-parent');
  let root = h.create().render();
  assert.equal(find(root, 'sub-ordinary'), undefined);
  assert.ok(find(root, 'sub-urgent'));
  assert.ok(find(root, 'sub-attached'));
  h.click(root, 'sub-urgent');
  h.click(root, 'sub-attached');
  assert.deepEqual(h.runs, [['terminal.peek', { terminal: 'urgent' }], ['pane.focus', { pane: 'helper-pane' }]]);
});

test('density follows Spaces with a normal fallback without changing status or age', () => {
  const a = agent('a', 'done');
  const h = harness({ list: [a], storage: new Map([['changed', JSON.stringify({ a: { s: 'idle', at: now - 420000 } })]]) });
  const padding = () => find(h.render(), 'card-a').calls.py[0];
  const normal = padding();
  h.shared.set(key('density'), 'compact');
  assert.ok(padding() < normal);
  h.shared.set(key('density'), 'expanded');
  assert.ok(padding() > normal);
  h.shared.set(key('density'), 'unknown');
  assert.equal(padding(), normal);
  assert.ok(labels(h.render()).some(label => label.includes('Done · unreviewed · 7m')));
  a.status = 'idle';
  assert.ok(labels(find(h.render(), 'idle-a')).includes('7m'));
});

test('focus dismisses an existing hover overlay and never shows or resizes a hidden dock', () => {
  const h = harness({ settings: { [key('collapsed')]: true }, width: 52 });
  h.view.railHeight = 500;
  h.view.peek();
  assert.equal(h.opened.length, 1);
  h.board.hidden = true;
  h.shared.set(key('mode'), 'focus');
  h.props({ peekBoard: true, overlay: 'peek-id' });
  h.create().render(); // the dock can already be hidden; the overlay must dismiss itself
  assert.deepEqual(h.closed, ['peek-id']);
  h.props({});
  h.view.syncDock(false);
  h.view.peek();
  h.view.setCollapsed(false);
  assert.deepEqual(h.runs, []);
  assert.equal(h.opened.length, 1);
  assert.equal(h.shared.get(key('peek')), null);
  assert.equal(h.shared.get(key('collapsed')), true);
});

test('rail click still focuses panes; hover re-arms after exit, peeks, and dismisses on leave', () => {
  const h = harness({ list: [agent('worker', 'working')], width: 412 });
  h.click(h.render(), 'board-toggle');
  assert.deepEqual(h.runs, [['layout.resize', { id: 'board', px: 52 }]]);
  h.board.size.px = 52;
  const rail = find(h.render(), 'board-rail');
  rail.calls.on_size_change[0]({ height: 500 });
  rail.calls.on_mouse_move[0]({ bounds: { x: 360, y: 0, width: 52, height: 500 } });
  rail.calls.on_hover[0](true, h.cx);
  assert.equal(h.opened.length, 0);
  rail.calls.on_hover[0](false, h.cx);
  h.timers.shift()();
  rail.calls.on_hover[0](true, h.cx);
  assert.equal(h.opened.length, 1);
  assert.equal(h.opened[0].at.x, 52);
  assert.equal(h.opened[0].height, 500);
  const orderCount = h.orders.length;
  h.props({ peekBoard: true, overlay: 'peek-id' });
  const overlay = find(h.create().render(), 'board-overlay');
  assert.equal(h.orders.length, orderCount);
  assert.ok(find(overlay, 'card-worker'));
  overlay.calls.on_hover[0](true, h.cx);
  overlay.calls.on_hover[0](false, h.cx);
  h.timers.shift()();
  assert.deepEqual(h.closed, ['peek-id']);
  h.props({});
  h.click(rail, 'rail-worker');
  h.click(rail, 'rail-pin');
  assert.deepEqual(h.runs.slice(1), [['pane.focus', { pane: 'pane-worker' }], ['layout.resize', { id: 'board', px: 412 }]]);
});

test('a sleeping-focused agent stays distinct and closing its bucket does not hide the rail', () => {
  const day = now - 2 * 86400000;
  const changed = { old: { s: 'idle', at: day }, active: { s: 'idle', at: day } };
  const h = harness({ list: [agent('old', 'idle'), agent('active', 'idle')],
    storage: new Map([['changed', JSON.stringify(changed)]]) });
  h.focus({ space: 'here', terminal: 'active' });
  assert.ok(labels(find(h.render(), 'idle-active')).includes('2d'));
  assert.ok(labels(find(h.render(), 'sleep-old')).includes('old · 2d'));
  h.click(h.render(), 'sleeping-toggle');
  assert.ok(find(h.render(), 'idle-active'));
  assert.equal(find(h.render(), 'sleep-old'), undefined);
  h.shared.set(key('collapsed'), true);
  assert.ok(find(h.render(), 'rail-old'));
});
