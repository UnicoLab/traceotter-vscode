import { get, key, endpoint, duration } from './common';
import { enrich, sample } from './model.cjs';
import { Canvas } from './canvas';
import { inspect } from './inspector';

const vscode = acquireVsCodeApi();
const send = (type, body = {}) => vscode.postMessage({ type, ...body });
const s = { tab: 'node', sources: [], calls: [], graph: null, selected: null, field: null, busy: false };
let configured = '',
    editing = '',
    pending = false;
const canvas = new Canvas(select);
const actions = {
    select,
    configure,
    field(name) {
        s.field = name;
        tab('state');
    },
    source(item) {
        send('source', { target: key(s.graph), ...item });
    },
    call: chooseCall,
    filter(name) {
        s.filter = name;
        update(true);
    },
    clear() {
        clear();
        notice();
        update();
    },
};

function notice(text = '', error = false) {
    get('notice').hidden = !text;
    get('notice').classList.toggle('error', error);
    get('message').textContent = text;
}
function title() {
    const graph = s.graph;
    const label = graph
        ? [key(graph), graph.kind, graph.runtime ? 'Runtime' : graph.inferred ? 'Inferred' : 'Source'].join(
              '  ·  ',
          )
        : 'Source preview';
    get('subtitle').textContent = s.busy
        ? { load: 'Loading', run: 'Running', debug: 'Starting debugger' }[s.busy] + ' ' + s.target + '…'
        : label;
    get('subtitle').title = label;
}
function clear() {
    s.calls = [];
    s.filter = 'all';
    s.result = s.error = s.call = null;
    s.byId = new Map();
}
function update(preserve = false) {
    title();
    canvas.highlight(s.selected, s.field, s.calls);
    get('badge').textContent = s.calls.length;
    get('badge').hidden = !s.calls.length;
    get('playback').hidden = !s.calls.length;
    get('scrub').max = Math.max(0, s.calls.length - 1);
    const i = s.call ? s.calls.indexOf(s.call) : -1;
    get('scrub').value = i < 0 ? s.calls.length - 1 : i;
    get('back').disabled = i === 0;
    get('next').disabled = i === s.calls.length - 1;
    get('result').textContent = s.result ? 'Result · ' + duration(s.result.duration) : 'All calls';
    inspect(s, actions, preserve);
}
function schedule() {
    if (pending) return;
    pending = true;
    requestAnimationFrame(() => {
        pending = false;
        update(true);
    });
}
function tab(name) {
    document.body.classList.remove('folded');
    s.tab = name;
    if (name !== 'state') s.field = null;
    update();
}
function chooseCall(call) {
    s.call = call;
    if (call?.node && canvas.cards.has(call.node)) {
        s.selected = call.node;
        canvas.reveal(s.selected);
    }
    tab('trace');
}
function select(id, reveal = false) {
    s.selected = id;
    s.call = null;
    if (reveal) canvas.reveal(id);
    tab('node');
}
function show(graph, reset) {
    const same = graph && key(graph) === key(s.graph);
    if (reset) clear();
    if (!same) canvas.manual = null;
    s.graph = graph;
    s.field = null;
    if (!same || !graph.nodes.some((n) => n.id === s.selected)) {
        s.selected =
            graph?.nodes.find((n) => n.prompts?.length)?.id ||
            graph?.nodes.find((n) => !endpoint(n))?.id ||
            graph?.nodes[0]?.id;
        s.tab = 'node';
    }
    if (!same) get('find').value = '';
    canvas.draw(graph);
    if (graph?.issues?.length)
        notice(graph.issues.map((i) => 'L' + (i.line + 1) + ' · ' + i.message).join('\n'));
    update(same);
}
function configure(action) {
    if (s.busy || get('configure').open) return;
    configured = action;
    const label = { load: 'Load runtime graph', run: 'Run agent', debug: 'Debug agent' }[action];
    get('action-title').textContent = label;
    get('confirm').textContent = label;
    const target = key(s.graph) || s.preferred || '';
    get('target').value = target;
    if (editing !== target || !editing) {
        get('input').value = sample(s.graph);
        get('config').value = '{}';
        editing = target;
    }
    get('payload').hidden = action === 'load';
    get('invalid').hidden = true;
    get('caution').textContent =
        (s.graph?.requiresArgs
            ? 'This factory takes arguments. Choose a runnable or a zero-argument wrapper. '
            : '') +
        (action === 'load'
            ? 'Imports the saved module and calls the selected factory. '
            : 'Imports and invokes saved Python code. Models and tools can make external calls or incur charges. ') +
        (action === 'debug'
            ? 'Use the VS Code debugger to inspect breakpoints.'
            : 'Only continue with code you trust.');
    get('configure').showModal();
    get(action === 'load' || !target ? 'target' : 'input').focus();
}
function busy(action) {
    s.busy = action;
    for (const id of ['refresh', 'load', 'debug', 'scope']) get(id).disabled = !!action;
    get('run').hidden = !!action;
    get('stop').hidden = !action || action === 'debug';
    title();
}
function handle(m) {
    switch (m.type) {
        case 'preview': {
            notice();
            s.sources = m.graphs;
            get('file').textContent = m.file;
            get('interpreter').textContent = 'Python · ' + m.python;
            const scope = get('scope');
            scope.replaceChildren(...s.sources.map((g) => new Option(key(g), key(g))));
            scope.hidden = s.sources.length < 2;
            if (m.preferred) s.preferred = m.preferred;
            let current = m.preferred
                ? s.sources.find((g) => g.symbol === m.preferred)
                : s.sources.find((g) => key(g) === key(s.graph)) ||
                  s.sources.find((g) => g.symbol === s.preferred) ||
                  s.sources[0];
            if (s.preferred && !current) {
                current = {
                    name: s.preferred,
                    symbol: s.preferred,
                    kind: 'Configured target',
                    nodes: [],
                    edges: [],
                    fields: [],
                    issues: [],
                };
                s.sources.unshift(current);
                scope.prepend(new Option(key(current), key(current)));
                scope.hidden = s.sources.length < 2;
            }
            scope.value = key(current);
            show(current, true);
            if (m.error) notice(m.error, true);
            if (m.action) configure(m.action);
            break;
        }
        case 'configure':
            configure(m.action);
            break;
        case 'cursor': {
            if (s.busy || s.tab !== 'node' || !s.graph || document.body.classList.contains('folded')) return;
            const n = s.graph.nodes.find((n) => n.file === m.file && n.line <= m.line && n.end >= m.line);
            if (n && s.selected !== n.id) select(n.id, true);
            break;
        }
        case 'busy':
            s.target = m.target;
            busy(m.action);
            notice();
            if (m.action !== 'debug') clear();
            if (m.action === 'run') tab('trace');
            update();
            break;
        case 'graph': {
            const source = s.sources.find((g) => key(g) === key(m.graph));
            const graph = enrich(m.graph, source);
            if (s.busy === 'load' && get('input').value === '{}') get('input').value = sample(graph);
            get('scope').value = key(graph);
            show(graph, false);
            if (s.busy === 'run') tab('trace');
            break;
        }
        case 'start':
            s.calls.push(m);
            s.byId.set(m.id, m);
            schedule();
            break;
        case 'finish':
            if (s.byId.has(m.id)) Object.assign(s.byId.get(m.id), m);
            schedule();
            break;
        case 'result':
            s.result = m;
            schedule();
            break;
        case 'warning':
            notice(m.message);
            break;
        case 'error':
            if (s.busy === 'run') {
                s.error = m.message;
                for (const c of s.calls)
                    if (c.duration == null) {
                        c.error = 'Interrupted';
                        c.duration = 0;
                    }
                tab('trace');
            }
            notice(m.message.split('\n')[0], true);
            break;
        case 'done':
            busy(false);
            update(true);
            break;
    }
}

for (const b of document.querySelectorAll('nav button')) b.onclick = () => tab(b.dataset.tab);
for (const id of ['load', 'run', 'debug']) get(id).onclick = () => configure(id);
get('scope').onchange = (e) => {
    notice();
    show(s.sources[e.target.selectedIndex], true);
};
get('fold').onclick = () => document.body.classList.toggle('folded');
get('stop').onclick = () => send('stop');
get('refresh').onclick = () => send('refresh');
get('dismiss').onclick = () => notice();
get('back').onclick = () => chooseCall(s.calls[s.call ? s.calls.indexOf(s.call) - 1 : s.calls.length - 1]);
get('next').onclick = () => chooseCall(s.calls[s.call ? s.calls.indexOf(s.call) + 1 : 0]);
get('scrub').oninput = (e) => chooseCall(s.calls[Number(e.target.value)]);
get('result').onclick = () => chooseCall(null);
get('cancel').onclick = get('close').onclick = () => get('configure').close();
get('request').onsubmit = (e) => {
    e.preventDefault();
    try {
        const target = get('target').value.trim();
        if (!/^[_\p{ID_Start}][_\p{ID_Continue}]*(\(\))?$/u.test(target))
            throw Error('Use a variable name or a factory such as build().');
        const input = configured === 'load' ? null : JSON.parse(get('input').value);
        const config = JSON.parse(get('config').value);
        if (!config || Array.isArray(config) || typeof config !== 'object' || 'callbacks' in config)
            throw Error('Use a JSON object for config, without callbacks.');
        editing = target;
        send('execute', { action: configured, target, input, config });
        get('configure').close();
    } catch (err) {
        get('invalid').hidden = false;
        get('invalid').textContent = err.message;
    }
};
window.addEventListener('message', (e) => {
    try {
        handle(e.data);
    } catch (err) {
        notice('Could not render graph. ' + err.message, true);
        console.error(err);
    }
});
send('ready');
