const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function harness({ width = 260, prefs = {}, viewProps = {}, remount, metadata } = {}) {
  const model = [
    { id: 'a', name: 'API', machine: null, folder: '/src/api', branch: 'main', status: 'done', active: true },
    { id: 'b', name: 'Fix', machine: null, folder: '/trees/fix', branch: 'topic', status: 'blocked' },
    { id: 'c', name: 'Docs', machine: null, folder: '/src/docs', status: 'working' },
    { id: 'lab/d', name: 'API on lab', machine: 'lab', folder: '/src/api', status: 'idle' },
  ];
  const git = metadata ?? { '/src/api': ['/src/api', '/src/api/.git'], '/trees/fix': ['/trees/fix', '/src/api/.git'] };
  const state = remount ?? new Map(Object.entries(prefs));
  const commands = [], overlays = [], dismissed = [], timers = [], pending = [], probes = [];
  const cx = { notify() {}, stop_propagation() {}, spawn(fn) { pending.push(fn(cx)); },
    timer: { after(ms, fn) { timers.push([ms, fn]); }, every() {} } };
  function element() {
    const node = { nodes: [], events: {}, labels: {} };
    let proxy;
    proxy = new Proxy(node, { get(target, key) {
      if (key in target) return target[key];
      return (...args) => {
        if (key === 'child') target.nodes.push(args[0]);
        else if (key === 'children') target.nodes.push(...args[0]);
        else if (key === 'when' && args[0]) args[1](proxy);
        else if (key.startsWith('on_')) target.events[key + (typeof args[0] === 'string' ? `:${args[0]}` : '')] = args.at(-1);
        else if (key === 'id') target.key = args[0];
        else if (['tooltip', 'h', 'text_color', 'pl'].includes(key)) target.labels[key] = args[0];
        return proxy;
      };
    } });
    return proxy;
  }
  const inputs = new Map();
  const input = ({ placeholder, value = '' }) => {
    const handlers = {};
    const field = { value: () => value, on: (event, fn) => { handlers[event] = fn; }, focus() {},
      set_value: next => { value = next; handlers.change?.({}, cx); },
      submit: () => handlers.submit?.({}, cx) };
    inputs.set(placeholder, field);
    return field;
  };
  const ui = { View: class {}, div: element, h_flex: element, v_flex: element,
    InputState: { new: input }, Input: { new: element } };
  const api = {
    spaces: () => model, panes: () => [], machines: () => [
      { name: null, layout: 'ready' }, { name: 'lab', layout: 'ready' }, { name: 'offline', layout: 'unavailable' },
    ],
    theme: () => new Proxy({}, { get: (_, key) => key }),
    props: () => viewProps, layout: () => ({ id: 'root', children: [{ id: 'sidebar', size: { px: width } }] }),
    window: () => ({ platform: 'linux', visible: true }), checking: () => false,
    shared: key => state.get(key), setShared: (key, value) => state.set(key, value),
    run: (name, args) => commands.push([name, args]),
    openOverlay: spec => (overlays.push(spec), `overlay-${overlays.length}`),
    closeOverlay: id => dismissed.push(id),
    async exec(_name, _args, opts) {
      probes.push(opts);
      const result = git[opts.cwd];
      return result ? { code: 0, stdout: `${result.join('\n')}\n` } : { code: 128, stdout: '' };
    },
  };
  const file = path.join(__dirname, '../mods/board-spaces/main.js');
  const source = fs.readFileSync(file, 'utf8')
    .replace(/import\s*\{([^}]+)\}\s*from\s*"([^"]+)";/g, 'const {$1} = modules["$2"];')
    .replace('export default class', 'globalThis.Mod = class');
  const sandbox = { modules: { 'gpui-kit': ui, 'gpui-base': ui, herdr: api } };
  vm.runInNewContext(source, sandbox, { filename: file });
  const view = new sandbox.Mod();
  view.init(undefined, cx);
  const tree = () => view.render(cx);
  function visit(node, result = []) {
    result.push(node);
    if (node?.nodes) node.nodes.forEach(child => visit(child, result));
    return result;
  }
  const find = (id, root = tree()) => visit(root).find(node => node?.key === id);
  const shown = (root = tree()) => visit(root).filter(node => typeof node === 'string').join(' ');
  const json = value => JSON.parse(JSON.stringify(value));
  const click = id => find(id).events.on_click({}, cx);
  const event = (id, key, data) => find(id).events[key](data, cx);
  const ready = () => Promise.all(pending);
  return { model, state, commands, overlays, dismissed, probes, tree, find, shown, json, click, event, ready, inputs,
    flushTimers: () => timers.splice(0).forEach(([, fn]) => fn(cx)) };
}

test('groups by machine and git common directory; collapsed counts survive and search reveals worktrees', async () => {
  const h = harness();
  await h.ready();
  assert(h.find('space-main-b'));
  assert.doesNotMatch(h.shown(), /Worktrees/);
  const repo = 'group-["machine",null,"ungrouped","repo","/src/api/.git"]';
  assert.equal(h.find('row-main-a').labels.pl, h.find('row-main-b').labels.pl);
  assert.match(h.shown(h.find(repo)), /◇ api 2 !2/);
  h.click(repo);
  assert(!h.find('space-main-b'));
  assert(!h.find('space-main-a'));
  assert.match(h.shown(h.find(repo)), /!2/);
  h.click(repo);
  assert.match(h.shown(), /2 need you/);
  assert(h.probes.some(p => p.on === 'lab' && p.cwd === '/src/api'));
  h.click('fold-all');
  assert(!h.find('space-main-a'));
  assert.match(h.shown(), /2 need you/);
  const remounted = harness({ remount: h.state });
  await remounted.ready();
  assert(!remounted.find('space-main-b'));
  const search = h.inputs.get('Search spaces');
  search.set_value('topic');
  assert(h.find('space-main-b'));
  assert(!h.find('space-main-c'));
  search.set_value('');
  assert(!h.find('space-main-b'));
  h.click('fold-all');
  assert(h.find('space-main-b'));
});

test('native create, picker, context menu and switch target the right space or machine', async () => {
  const h = harness();
  await h.ready();
  h.click('spaces-new');
  h.click('machine-new-lab');
  h.click('spaces-picker');
  h.event('space-main-b', 'on_mouse_down:right', {});
  h.click('space-main-b');
  assert.deepEqual(h.json(h.commands), [['space.new', {}], ['space.new', { machine: 'lab' }], ['space.select', { id: 'b' }]]);
  assert.equal(h.overlays[0].mod, 'picker');
  assert.deepEqual(h.json(h.overlays[1].props), { tab: 'space', target: { id: 'b' } });
});

test('favorites and custom folders persist without inflating attention', async () => {
  const h = harness();
  await h.ready();
  h.click('favorite-b');
  assert(h.find('space-favorite-b'));
  assert.match(h.shown(), /2 need you/);
  h.click('folder-b');
  assert.deepEqual(h.json(h.overlays.at(-1).props), { mode: 'folder', space: 'b' });
  const editor = harness({ remount: h.state, viewProps: { mode: 'folder', space: 'b', overlay: 'editor' } });
  const folder = editor.inputs.get('Folder name');
  folder.set_value('Release');
  folder.submit();
  assert.deepEqual(editor.dismissed, ['editor']);
  assert.match(h.shown(), /Release/);
  assert(h.find('space-main-b'));
  h.click('unfavorite-b');
  assert(!h.find('space-favorite-b'));
  editor.click('folder-remove');
  assert(!h.shown().includes('Release'));
});

test('reorders against current native order and never crosses machines or selects after drag', async () => {
  const h = harness();
  await h.ready();
  const evt = (y, origin = 0) => ({ position: { x: 0, y }, bounds: { x: 0, y: origin, width: 200, height: 20 }, pressed_button: 'left' });
  h.event('space-main-a', 'on_mouse_down:left', evt(0));
  h.event('space-main-c', 'on_mouse_move', evt(62, 50));
  h.event('space-main-c', 'on_mouse_up:left', evt(62, 50));
  h.click('space-main-c');
  h.event('space-main-b', 'on_mouse_down:left', evt(20));
  h.event('space-main-lab/d', 'on_mouse_move', evt(110, 100));
  h.event('space-main-lab/d', 'on_mouse_up:left', evt(110, 100));
  assert.deepEqual(h.json(h.commands), [['space.move', { id: 'a', index: 3 }]]);
});

test('uses shared density and rail resize; hover opens a temporary expanded view without a layout write', async () => {
  const h = harness({ prefs: { 'agent-board.density': 'compact' } });
  await h.ready();
  const height = h.find('space-main-b').labels.h;
  h.click('spaces-density');
  assert.equal(h.state.get('agent-board.density'), 'normal');
  const normal = h.find('space-main-b').labels.h;
  assert(normal > height);
  h.click('spaces-density');
  assert.equal(h.state.get('agent-board.density'), 'expanded');
  assert(h.find('space-main-b').labels.h > normal);
  h.click('spaces-rail-toggle');
  assert.deepEqual(h.json(h.commands.at(-1)), ['layout.resize', { id: 'sidebar', px: 52 }]);
  const rail = harness({ remount: h.state, width: 52 });
  await rail.ready();
  rail.event('spaces-rail', 'on_mouse_move', { bounds: { x: 0, y: 24, width: 52, height: 350 } });
  rail.event('spaces-rail', 'on_hover', true);
  rail.flushTimers();
  assert.equal(rail.overlays[0].props.mode, 'peek');
  assert.equal(rail.commands.length, 0);
  const peek = harness({ width: 52, viewProps: { mode: 'peek', overlay: 'preview' } });
  await peek.ready();
  peek.event('spaces-panel', 'on_hover', true);
  peek.event('spaces-panel', 'on_hover', false);
  peek.event('spaces-panel', 'on_hover', true);
  peek.flushTimers();
  assert.deepEqual(peek.dismissed, []);
  peek.event('spaces-panel', 'on_hover', false);
  peek.flushTimers();
  assert.deepEqual(peek.dismissed, ['preview']);
  assert.equal(peek.commands.length, 0);
  rail.click('spaces-rail-toggle');
  assert.deepEqual(rail.json(rail.commands.at(-1)), ['layout.resize', { id: 'sidebar', px: 260 }]);
});

test('pending rail hover cannot reopen Spaces in Focus or Inbox', async () => {
  for (const mode of ['focus', 'inbox']) {
    const rail = harness({ width: 52 });
    await rail.ready();
    rail.event('spaces-rail', 'on_mouse_move', { bounds: { x: 0, y: 24, width: 52, height: 350 } });
    rail.event('spaces-rail', 'on_hover', true);
    rail.state.set('agent-board.mode', mode);
    rail.flushTimers();
    assert.equal(rail.overlays.length, 0);
  }
});

test('a single checkout keeps its collapsible repository and falls back to its Space name without a branch', async () => {
  const h = harness();
  await h.ready();
  assert(h.find('space-main-lab/d'));
  const repo = 'group-["machine","lab","ungrouped","repo","/src/api/.git"]';
  assert.match(h.shown(h.find('space-main-lab/d')), /API on lab/);
  h.click(repo);
  assert(!h.find('space-main-lab/d'));
  assert(h.find('space-main-a'));
});

test('only branch labels appear under Git repositories at every density', async () => {
  for (const density of ['compact', 'normal', 'expanded']) {
    const h = harness({ prefs: { 'agent-board.density': density } });
    await h.ready();
    assert.equal(h.shown(h.find('space-main-a')), '● main');
    assert.equal(h.shown(h.find('space-main-b')), '⎇ topic');
    assert.match(h.shown(h.find('space-main-c')), /Docs/);
    h.click('favorite-b');
    assert.match(h.shown(h.find('space-favorite-b')), /Fix/);
  }
});

test('collapsed machine still shows ongoing work alongside attention counts', async () => {
  const h = harness();
  await h.ready();
  h.click('fold-all');
  assert.match(h.shown(h.find('group-["machine",null]')), /!2.*● 1/);
});
