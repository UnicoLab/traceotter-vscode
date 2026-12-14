import { get, key, endpoint, duration, el, button } from './common';
import { Lab } from './testLab';
import { cases } from './editor';
import { enrich, neighborhood } from './model.cjs';
import { focusProject, viewProject } from './architecture';
import { deployGraph, selectComponent } from './deployment';
import { Canvas } from './canvas';
import { inspect } from './inspector';
import { references, diagnostics, decisions, recordBatch, handoffs, memberCalls } from './analysis.cjs';

const vscode = acquireVsCodeApi();
const send = (type, body = {}) => vscode.postMessage({ type, ...body });
const s = {
    refs: new Map(),
    ks: new Map(),
    openDocs: new Set(),
    resources: [],
    batches: [],
    connections: [],
    samples: [],
    alerts: [],
    routes: [],
    tab: 'node',
    sources: [],
    calls: [],
    graph: null,
    selected: null,
    field: null,
    busy: false,
};
let configured = '',
    pending = false;
const canvas = new Canvas(select);
const tests = cases();
let submitted;
const actions = {
    rescan() {
        s.project = { loading: true };
        send('architecture');
        update();
    },
    deployment(id) {
        const p = s.project;
        if (!p?.files?.[id]) return;
        p.mapFile = id;
        p.mode = 'deployment';
        p.map = null;
        p.inspected = false;
        send('deployment', { id });
        update();
    },
    lane(lane) {
        s.project.inspected = false;
        deployGraph(s.project, lane);
        update();
    },
    component(id) {
        selectComponent(s.project, id);
        update();
        if (canvas.cards.has(id)) {
            canvas.reveal(id);
            canvas.focus(id);
        }
    },
    evidence(index, edge) {
        send('evidence', { index, edge });
    },
    viewProject(mode) {
        if (!s.project?.files) return;
        viewProject(s.project, mode);
        update();
    },
    focusFile(id) {
        if (!s.project?.files?.[id]) return;
        s.project.query = '';
        s.project.mode = 'related';
        focusProject(s.project, id);
        update();
    },
    openFile(id, target, graph) {
        send('openFile', { id, target, graph });
    },
    select,
    follow() {
        s.follow = !s.follow;
        if (s.follow) {
            s.call = null;
            followCall();
        }
        update(true);
    },
    configure,
    retry: (baseline) => configure(s.lastAction || 'run', baseline, s.target),
    tab,
    replay,
    locate(id) {
        if (!canvas.cards.has(id) && s.runtime?.nodes.some((n) => n.id === id)) setDiagram(s.runtime);
        if (canvas.cards.has(id)) select(id, true);
        else if (s.summary?.nodes.some((n) => n.id === id)) {
            setDiagram(s.summary);
            select(id, true);
        }
    },
    rag(batch, rank) {
        s.batch = batch.ordinal;
        s.docQuery = '';
        if (rank) s.openDocs.add(batch.ordinal + '-' + rank);
        if (canvas.cards.has(batch.node)) s.selected = batch.node;
        tab('rag');
        if (rank)
            get('details')
                .querySelector('[data-doc="' + batch.ordinal + '-' + rank + '"]')
                ?.scrollIntoView({ block: 'nearest' });
    },
    limit(query, k) {
        s.ks.set(query, k);
        update(true);
    },
    judge(batch, id) {
        const row = s.refs.get(batch.query) || { query: batch.query, relevant: [] };
        const relevant = new Set(row.relevant);
        if (!relevant.delete(id)) relevant.add(id);
        s.refs.set(batch.query, { ...row, relevant: [...relevant] });
        update(true);
    },
    references(batch) {
        const rows = [...s.refs.values()].map((row) => ({ ...row, k: s.ks.get(row.query) || row.k || 2 }));
        if (!rows.length || (batch && !s.refs.has(batch.query)))
            rows.unshift({ query: batch?.query || '', relevant: [], k: 2 });
        get('rows').value = JSON.stringify(rows, null, 2);
        get('ref-error').textContent = '';
        get('references').showModal();
    },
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
        tests.reset();
        s.lab.reset();
        submitted = null;
        get('payload')
            .querySelectorAll('input,textarea')
            .forEach((input) => (input.value = ''));
        get('config').value = '{}';
        notice();
        update();
    },
};

s.lab = new Lab(
    s,
    actions,
    (c) => {
        // Never send assertions, names, prior results or baselines to the worker.
        submitted = {
            target: c.target,
            input: c.input,
            config: c.config,
            schema: c.schema,
            expectation: c.expectation,
        };
        send('execute', {
            action: 'run',
            target: c.target,
            input: c.input,
            config: c.config,
            interactive: false,
            profile: false,
        });
    },
    (c) => {
        tests.restore(c);
        configure('run', undefined, c.target);
    },
    (body) => send('dataset', body),
);

function notice(text = '', error = false) {
    get('notice').hidden = !text;
    get('notice').classList.toggle('error', error);
    get('message').textContent = text;
}
function title() {
    const graph = s.graph;
    const label = graph
        ? [
              key(graph),
              s.summary?.kind || graph.kind,
              graph.sourceFallback
                  ? 'Source topology'
                  : graph.runtime
                    ? 'Runtime'
                    : graph.inferred
                      ? 'Inferred'
                      : 'Source',
          ].join('  ·  ')
        : 'Source preview';
    get('subtitle').textContent = s.busy
        ? { load: 'Loading', run: 'Running', debug: 'Debugging' }[s.busy] + ' ' + s.target + '…'
        : label;
    if (s.paused)
        get('subtitle').textContent =
            'Paused · ' + s.paused.file.split(/[\\/]/).at(-1) + ' · L' + (s.paused.line + 1);
    get('subtitle').title = label;
}
function clear() {
    stopReplay();
    s.test = null;
    s.lab.current = s.lab.diff = null;
    s.paused = null;
    s.follow = true;
    s.fieldQuery = '';
    s.fieldMode = 'all';
    s.templateQuery = '';
    s.batches = [];
    s.batch = null;
    s.docQuery = '';
    s.openDocs.clear();
    s.connections = [];
    s.present = null;
    s.fault = null;
    s.profile = null;
    s.samples = [];
    s.alerts = [];
    s.routes = [];
    s.calls = [];
    s.filter = 'all';
    s.result = s.error = s.call = null;
    s.byId = new Map();
}
function update(preserve = false) {
    title();
    if (s.tab === 'architecture') {
        get('team').hidden = true;
        get('playback').hidden = get('visits').hidden = true;
        if (s.project?.mode === 'deployment') {
            const p = s.project;
            if (p.map?.items?.length) {
                if (canvas.graph !== p.graph) canvas.draw(p.graph);
                canvas.highlight(p.component, null, []);
                get('subtitle').textContent =
                    'Deployment · ' + p.lane + ' · ' + (p.map.package === '.' ? p.name : p.map.package);
                get('counts').textContent =
                    p.graph.nodes.length + ' components · ' + p.graph.edges.length + ' links';
            } else {
                if (canvas.graph) canvas.draw(null);
                get('counts').textContent = p.map ? 'No deployment map' : 'Reading saved files…';
            }
            get('legend').hidden = true;
        } else if (s.project?.graph) {
            if (canvas.graph !== s.project.graph) canvas.draw(s.project.graph);
            const fileMap = s.project.mode === 'related';
            canvas.highlight(fileMap ? String(s.project.focus) : s.project.mode, null, []);
            get('subtitle').textContent =
                'Architecture · ' + (fileMap ? s.project.files[s.project.focus].path : s.project.name);
            get('legend').hidden = true;
            get('counts').textContent = fileMap
                ? s.project.graph.nodes.length + ' files in view'
                : s.project.files.length + ' files · ' + s.project.links.length + ' links';
        }
        if (!(preserve && get('details').contains(document.activeElement))) inspect(s, actions, preserve);
        return;
    }
    if (s.diagram?.callGraph) {
        if (canvas.graph?.focus !== s.selected || canvas.graph?.allNodes !== s.diagram.nodes)
            canvas.draw(neighborhood(s.diagram, s.selected));
        get('counts').textContent = canvas.cards.size + ' of ' + s.diagram.nodes.length + ' functions';
    } else if (canvas.graph !== s.diagram) canvas.draw(s.diagram);
    const onTeam = !!s.summary && s.diagram === s.summary;
    const visible = s.replaying && s.call ? s.calls.slice(0, s.calls.indexOf(s.call) + 1) : s.calls;
    s.routes = decisions(s.graph, visible);
    s.alerts = diagnostics(s);
    s.projected = onTeam ? memberCalls(visible, s.summary.team) : visible;
    const seen = new Set(s.routes.filter((r) => r.edge).map((r) => r.edge));
    if (onTeam) {
        for (const h of handoffs(visible)) {
            const edge = s.summary.edges.find((e) => e.from === h.from && e.to === h.to);
            if (edge) seen.add(edge);
        }
    }
    get('team').hidden = !s.summary || !s.runtime;
    get('team').textContent = onTeam ? 'Nodes' : 'Agents';
    get('alerts').hidden = !s.alerts.length;
    get('alerts').textContent = '⚠ ' + s.alerts.length;
    get('alerts').title = s.alerts.map((x) => x.text).join('\n');
    get('rag-count').hidden = !s.batches.length;
    get('rag-count').textContent = s.batches.length;
    get('replay').disabled = !!s.busy || !s.calls.length;
    canvas.highlight(s.selected, s.field, s.projected, seen, s.replaying ? s.selected : null, !!s.paused);
    const changes = s.tab === 'tests' ? s.lab.changes : null;
    for (const [id, { card }] of canvas.cards) card.classList.toggle('lab-changed', !!changes?.has(id));
    drawVisits(onTeam);
    get('badge').textContent = s.calls.length;
    get('badge').hidden = !s.calls.length;
    get('playback').hidden = !s.calls.length;
    get('scrub').max = Math.max(0, s.calls.length - 1);
    const i = s.call ? s.calls.indexOf(s.call) : -1;
    get('scrub').value = i < 0 ? s.calls.length - 1 : i;
    get('back').disabled = i === 0;
    get('next').disabled = i === s.calls.length - 1;
    get('result').textContent = s.result ? 'Result · ' + duration(s.result.duration) : 'All calls';
    const editingField =
        get('details').contains(document.activeElement) &&
        ['SELECT', 'INPUT', 'TEXTAREA'].includes(document.activeElement?.tagName);
    if (!(preserve && editingField && s.busy)) inspect(s, actions, preserve);
}
function schedule() {
    if (pending) return;
    pending = true;
    requestAnimationFrame(() => {
        pending = false;
        update(true);
    });
}
let playback;
function stopReplay() {
    clearTimeout(playback);
    s.replaying = false;
    get('replay').querySelector('use').setAttribute('href', '#i-run');
    get('replay').setAttribute('aria-label', 'Replay recorded visits');
}
function replay() {
    if (s.replaying) {
        stopReplay();
        update(true);
        return;
    }
    if (s.busy || !s.calls.length) return;
    const team = s.summary && s.diagram === s.summary;
    let visits = s.calls.filter((c) =>
        team ? ['model', 'tool'].includes(c.kind) : c.kind === 'node' && canvas.cards.has(c.node),
    );
    if (!visits.length) visits = s.calls.filter((c) => c.kind !== 'root');
    let index = 0;
    s.replaying = true;
    get('replay').querySelector('use').setAttribute('href', '#i-pause');
    get('replay').setAttribute('aria-label', 'Stop replay');
    function next() {
        if (index >= visits.length) {
            stopReplay();
            update(true);
            return;
        }
        chooseCall(visits[index++], true);
        playback = setTimeout(next, 1100);
    }
    next();
}
function tab(name) {
    if (name === 'architecture' && !s.project) {
        s.project = { loading: true };
        send('architecture');
    }
    if (name !== 'trace') stopReplay();
    if (name === 'rag') {
        const b = s.batches[s.batch] || s.batches.at(-1);
        if (b?.node && canvas.cards.has(b.node)) s.selected = b.node;
    }
    document.body.classList.remove('folded');
    s.tab = name;
    document.body.dataset.tab = name;
    if (name !== 'state') s.field = null;
    update();
}
function chooseCall(call, replaying = false) {
    if (!replaying) stopReplay();
    s.call = call;
    if (s.busy && call) s.follow = false;
    const id = s.summary && s.diagram === s.summary && call?.agent ? call.agent : call?.node;
    if (id && canvas.cards.has(id)) {
        s.selected = id;
        canvas.reveal(s.selected);
    }
    tab('trace');
    if (replaying) canvas.focus(id);
}
function select(id, reveal = false) {
    if (s.busy) s.follow = false;
    if (s.tab === 'architecture' && s.project?.mode === 'deployment') return actions.component(id);
    if (s.tab === 'architecture' && s.project?.graph)
        return s.project.mode === 'related' ? actions.focusFile(Number(id)) : actions.viewProject(id);
    s.selected = id;
    s.call = null;
    if (reveal) canvas.reveal(id);
    tab('node');
    canvas.focus(id);
}
function setDiagram(graph) {
    s.diagram = graph;
    if (!graph?.nodes.some((n) => n.id === s.selected))
        s.selected =
            graph?.team?.home ||
            graph?.nodes.find((n) => n.prompts?.length)?.id ||
            graph?.nodes.find((n) => !endpoint(n))?.id ||
            graph?.nodes[0]?.id;
    canvas.draw(neighborhood(graph, s.selected));
    document.body.dataset.tab = s.tab;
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
    s.runtime = graph?.runtime ? graph : null;
    const source = s.sources.find((g) => key(g) === key(graph));
    s.summary = source?.team ? source : null;
    setDiagram(s.summary?.nodes.length ? s.summary : graph);
    if (graph?.issues?.length)
        notice(graph.issues.map((i) => 'L' + (i.line + 1) + ' · ' + i.message).join('\n'));
    update(same);
}
function sourceFor(target) {
    return key(s.graph) === target ? s.graph : s.sources.find((g) => key(g) === target);
}
get('target').onchange = () => {
    const target = get('target').value.trim();
    if (!tests.has(target)) tests.open(target, sourceFor(target));
};
function configure(action, baseline, previous) {
    if (action === 'architecture') return tab('architecture');
    if (s.tab === 'architecture') tab('node');
    if (s.busy || s.lab.batch || get('configure').open || get('lab-dialog').open) return;
    configured = action;
    const label = { load: 'Load runtime graph', run: 'Run agent', debug: 'Debug agent' }[action];
    get('action-title').textContent = label;
    get('confirm').textContent = label;
    const target = previous || (s.graph?.sourceOnly ? '' : key(s.graph) || s.preferred || '');
    get('target').value = target;
    tests.open(target, sourceFor(target), baseline);
    get('payload').hidden = action === 'load';
    get('interactive-group').hidden = action !== 'run';
    get('profiling').hidden = get('overhead').hidden = action !== 'run';
    get('invalid').hidden = true;
    get('caution').textContent =
        (s.graph?.sourceOnly
            ? 'The host supplies the execution context. Choose a separate runnable or a zero-argument test factory here. '
            : '') +
        (s.graph?.provider ? 'Uses the package SDK’s local model and service bindings. ' : '') +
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
    get('configure').scrollTop = 0;
    if (action === 'load' || !target) get('target').focus();
    else tests.focus();
}
function followCall() {
    if (!s.follow || !s.busy || s.tab === 'architecture') return;
    const node = s.graph?.nodes.find(
        (n) =>
            s.paused &&
            n.file === s.paused.file &&
            n.line <= s.paused.line &&
            (n.end ?? n.line) >= s.paused.line,
    );
    const visit = s.calls.findLast((c) => c.duration == null && c.node && canvas.cards.has(c.node));
    const id = node?.id || visit?.node;
    if (id && canvas.cards.has(id) && id !== s.selected) {
        s.selected = id;
        canvas.reveal(id);
    }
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
            // Keep the cases and pin across edits. Old verdicts no longer describe the saved sources.
            for (const c of s.lab.library) c.result = null;
            for (const set of s.lab.sets.values()) set.latest = null;
            if (s.tab !== 'architecture') s.project = null;
            notice();
            s.sources = m.graphs;
            s.resources = m.resources || [];
            s.templates = m.templates || [];
            s.limits = m.limits || {};
            get('file').textContent = m.file;
            get('file').title = m.relative || m.file;
            get('interpreter').textContent = m.python
                ? 'Python · ' + m.python
                : 'Check agentGraph.pythonPath';
            get('empty-title').textContent = m.failed
                ? 'Preview unavailable'
                : m.error
                  ? 'Check Python syntax'
                  : m.framework
                    ? m.framework + ' detected'
                    : 'No graph found in source';
            get('empty-hint').textContent = m.failed
                ? 'Check the interpreter path, then retry.'
                : m.error
                  ? 'The graph will refresh when you fix the highlighted line.'
                  : 'Open the file that builds the agent, or load a runnable by name for a dynamic graph.';
            get('neighbor').hidden = !m.neighbor;
            get('neighbor').textContent = m.neighbor ? 'Open ' + m.neighbor : '';
            get('retry-preview').hidden = !m.failed;
            get('load-target').hidden = !!m.failed;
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
        case 'dataset':
            s.lab.fileResponse(m);
            break;
        case 'deployment':
            if (s.project?.mode !== 'deployment' || s.project.mapFile !== m.id) break;
            s.project.map = m.map;
            if (m.map?.items?.length) deployGraph(s.project);
            if (s.tab === 'architecture') update();
            break;
        case 'architecture':
            s.project = m.project;
            if (s.project.files) {
                focusProject(s.project, s.project.current);
                viewProject(s.project);
            }
            if (s.tab === 'architecture') update();
            break;
        case 'focusTarget': {
            const index = s.sources.findIndex((g) => g.symbol === m.symbol);
            if (index >= 0 && key(s.sources[index]) !== key(s.graph) && !s.busy) {
                get('scope').value = key(s.sources[index]);
                show(s.sources[index], true);
            }
            tab('node');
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
            clear();
            if (m.action !== 'load') {
                s.test = {
                    request: submitted,
                    expectation: submitted?.expectation,
                    schema: submitted?.schema,
                };
                s.lastAction = m.action;
                tab(s.lab.batch ? 'tests' : 'trace');
            }
            submitted = null;
            update();
            break;
        case 'graph': {
            const source = s.sources.find((g) => key(g) === key(m.graph));
            const graph = enrich(m.graph, source);
            get('scope').value = key(graph);
            show(graph, false);
            if (s.busy === 'run' || s.busy === 'debug') tab(s.lab.batch ? 'tests' : 'trace');
            break;
        }
        case 'interrupt':
            get('pending').textContent = JSON.stringify(m.pending, null, 2);
            get('resume-value').value = '';
            get('resume-error').textContent = '';
            if (!get('resume').open) get('resume').showModal();
            break;
        case 'sample':
            s.samples.push(m);
            if (s.tab === 'performance' || s.limits?.heapMiB) schedule();
            break;
        case 'profile':
            s.profile = m;
            schedule();
            break;
        case 'documents':
            recordBatch(s, m);
            schedule();
            break;
        case 'environment':
            s.present = m.present;
            schedule();
            break;
        case 'connection':
            s.connections.push(m);
            schedule();
            break;
        case 'references':
            if (m.error) get('ref-error').textContent = m.error;
            else {
                get('rows').value = m.text;
                get('ref-error').textContent = '';
            }
            break;
        case 'paused':
            s.paused = m;
            followCall();
            update(true);
            break;
        case 'continued':
            s.paused = null;
            schedule();
            break;
        case 'start':
            s.calls.push(m);
            s.byId.set(m.id, m);
            followCall();
            schedule();
            break;
        case 'finish':
            if (s.byId.has(m.id)) Object.assign(s.byId.get(m.id), m);
            if (m.documents) recordBatch(s, m);
            followCall();
            schedule();
            break;
        case 'result':
            s.result = m;
            if (s.test) s.test.input = m.submitted;
            schedule();
            break;
        case 'warning':
            notice(m.message);
            break;
        case 'error':
            s.fault = m.fault;
            if (s.busy) {
                s.error = m.message;
                for (const c of s.calls)
                    if (c.duration == null) {
                        c.error = 'Interrupted';
                        c.duration = 0;
                    }
                tab(s.lab.batch ? 'tests' : 'trace');
            } else {
                submitted = null;
                s.lab.rejected();
            }
            notice(m.message.split('\n')[0], true);
            break;
        case 'done':
            get('resume').close();
            s.paused = null;
            busy(false);
            s.lab.finish();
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
get('alerts').onclick = () => tab('resources');
get('team').onclick = () => {
    stopReplay();
    setDiagram(s.diagram === s.summary ? s.runtime : s.summary);
    tab('node');
};
get('replay').onclick = replay;
get('refs-close').onclick = () => get('references').close();
get('refs-open').onclick = () => send('references');
get('judgments').onsubmit = (e) => {
    e.preventDefault();
    try {
        s.refs = references(get('rows').value);
        s.ks.clear();
        get('references').close();
        update(true);
    } catch (error) {
        get('ref-error').textContent = error.message;
    }
};
get('stop').onclick = () => {
    if (s.lab.batch) s.lab.batch.stopped = true;
    send('stop');
};
get('refresh').onclick = get('retry-preview').onclick = () => send('refresh');
get('pick-agent').onclick = () => send('pickAgent');
get('neighbor').onclick = () => send('neighbor');
get('load-target').onclick = () => configure('load');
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
        if (
            !s.sources.some((g) => !g.sourceOnly && g.target === target) &&
            !/^[_\p{ID_Start}][_\p{ID_Continue}]*(\(\))?$/u.test(target)
        )
            throw Error('Use a variable name or a factory such as build().');
        const config = JSON.parse(get('config').value);
        if (!config || Array.isArray(config) || typeof config !== 'object' || 'callbacks' in config)
            throw Error('Use a JSON object for config, without callbacks.');
        submitted = configured === 'load' ? null : { ...tests.collect(target), target, config };
        send('execute', {
            action: configured,
            target,
            input: submitted?.input ?? null,
            config,
            profile: get('profile').checked,
            interactive: get('interactive').checked,
        });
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

const divider = get('resize');
const vertical = matchMedia('(max-width:780px)');
function resize(size) {
    const limit = vertical.matches ? document.querySelector('main').clientHeight : innerWidth;
    const px = Math.max(Math.min(vertical.matches ? 165 : 305, limit * 0.6), Math.min(size, limit * 0.75));
    document.body.style.setProperty(vertical.matches ? '--inspector-height' : '--inspector-width', px + 'px');
    divider.setAttribute('aria-valuenow', String(Math.round((px / limit) * 100)));
}
divider.onpointerdown = (e) => {
    divider.setPointerCapture(e.pointerId);
    divider.onpointermove = (p) =>
        resize(vertical.matches ? innerHeight - p.clientY : innerWidth - p.clientX);
};
divider.onlostpointercapture = () => (divider.onpointermove = null);
divider.ondblclick = () => {
    document.body.style.removeProperty('--inspector-width');
    document.body.style.removeProperty('--inspector-height');
};
divider.onkeydown = (e) => {
    if (!['ArrowLeft', 'ArrowUp', 'ArrowDown', 'ArrowRight'].includes(e.key)) return;
    e.preventDefault();
    const r = divider.parentElement.getBoundingClientRect();
    resize((vertical.matches ? r.height : r.width) + (['ArrowLeft', 'ArrowUp'].includes(e.key) ? 24 : -24));
};

function drawVisits(team) {
    const strip = get('visits');
    const visits = s.calls.filter((c) =>
        team ? ['model', 'tool'].includes(c.kind) : c.kind === 'node' && canvas.cards.has(c.node),
    );
    strip.hidden = !visits.length;
    const previous = strip.scrollLeft;
    const controls = visits.map((c, i) => {
        const title = team ? (c.kind === 'tool' ? c.name : c.agent || c.name) : c.name;
        const b = button('', () => chooseCall(c), 'visit');
        b.append(el('span', 'step-count', i + 1), el('span', '', title));
        b.classList.toggle('current', s.call === c || c.duration == null);
        b.classList.toggle('failed', !!c.error);
        b.title = title + ' · ' + duration(c.duration);
        return b;
    });
    strip.replaceChildren(...controls);
    strip.scrollLeft = previous;
    const live = strip.querySelector('.current');
    if (live && (s.replaying || s.busy || s.call)) {
        strip.scrollLeft = live.offsetLeft - strip.clientWidth / 2 + live.offsetWidth / 2;
    }
}
get('resume-form').onsubmit = (e) => {
    e.preventDefault();
    try {
        const value = JSON.parse(get('resume-value').value);
        if (value === null) throw Error('Enter a non-null resume value.');
        if (new TextEncoder().encode(JSON.stringify({ resume: value })).length > 2 * 1024 * 1024)
            throw Error('Resume input exceeds 2 MB.');
        send('resume', { value });
        get('resume').close();
    } catch (error) {
        get('resume-error').textContent = error.message;
    }
};
get('resume').oncancel = (e) => {
    e.preventDefault();
};
get('cancel-resume').onclick = () => {
    send('stop');
    get('resume').close();
};
