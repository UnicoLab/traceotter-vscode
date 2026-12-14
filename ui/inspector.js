import { el, button, icon, glyph, duration, get, pretty, endpoint } from './common';
import { changedFields, traceFor } from './model.cjs';
import { data, outcome } from './values';
import { projectDetails } from './architecture';
import { retrieval } from './retrieval';
import { field, record } from './schema.cjs';
import { stateDetails } from './state';
import { related, resources, routes, performancePanel, bytes } from './lab';

function row(...children) {
    const r = el('div', 'row');
    r.append(...children);
    return r;
}
function heading(title, count) {
    const label = el('h3', '', title);
    if (count !== undefined) label.append(el('span', 'count', count));
    return label;
}
function message(role, text) {
    const block = el('article', 'message');
    block.append(el('b', 'role', role), el('p', '', text));
    return block;
}
function note(text) {
    return el('p', 'hint', text);
}
function title(n) {
    const mark = el('div', 'symbol ' + (n.kind === 'node' ? 'step' : n.kind));
    mark.append(icon(glyph(n.kind)));
    const copy = el('div', 'title');
    copy.append(el('small', '', n.kind), el('h2', '', n.name));
    return row(mark, copy);
}
function prompts(out, items) {
    for (const p of items) out.append(message(p.role, p.text));
}
function modelMessages(out, call) {
    const input = Array.isArray(call.input) ? call.input.flat() : [call.input];
    for (const msg of input) {
        if (typeof msg === 'string') out.append(message('prompt', msg));
        else if (msg && 'content' in Object(msg))
            out.append(
                message(
                    msg.type || msg.role || 'message',
                    typeof msg.content === 'string' ? msg.content : pretty(msg.content),
                ),
            );
    }
    const generation = call.output?.generations?.[0]?.[0];
    const usage = call.tokens || generation?.message?.usage_metadata || call.output?.llm_output?.token_usage;
    if (generation?.text) out.append(message('response', generation.text));
    if (generation?.message?.tool_calls?.length)
        out.append(data('Tool calls', generation.message.tool_calls, true));
    if (usage) out.append(data('Token usage', usage, true));
}
function contract(out, label, schema, actions) {
    if (!schema) return;
    const props = Object.entries(record(schema.properties));
    out.append(heading(label + ' · ' + (schema.title || schema.type || 'Schema'), props.length || undefined));
    if (schema.inferred)
        out.append(note('Suggested keys from dictionary access in Python. Use JSON for other shapes.'));
    for (const [name, prop] of props.slice(0, 20)) {
        const hint = field(prop);
        const item = button('', () => actions.field(name), 'field schema-field');
        const left = el('div');
        left.append(el('strong', '', name));
        const text = hint.options ? hint.options.join(' | ') : hint.annotation || hint.type;
        left.append(el('small', '', text + (hint.nullable ? ' · nullable' : '')));
        const required = Array.isArray(schema.required) && schema.required.includes(name);
        item.append(
            left,
            el(
                'span',
                required ? 'required' : '',
                required ? 'required' : schema.inferred ? 'hint' : schema.required ? 'optional' : '',
            ),
        );
        item.title = hint.description || 'Inspect field';
        out.append(item);
    }
    out.append(data(label + ' schema', schema, !props.length));
}
function nodeDetails(out, s, n, actions) {
    if (!n) {
        out.append(note('Choose a node to inspect its implementation and connections.'));
        return;
    }
    const head = title(n);
    if (Number.isInteger(n.line)) {
        const link = button(
            'L' + (n.line + 1),
            () => actions.source({ id: n.sourceId || n.id }),
            'link',
            'code',
        );
        link.title = 'Go to source · ' + n.file;
        head.append(link);
    }
    out.append(head);
    if (!s.graph.callGraph && Number.isInteger(n.breakLine)) {
        out.append(
            button(
                'Add breakpoint',
                () => actions.source({ id: n.sourceId || n.id, breakpoint: true }),
                'link breakpoint',
                'debug',
            ),
        );
    }
    if (s.graph.callGraph) {
        const tools = el('div', 'chips');
        tools.append(
            button('Add breakpoint', () => actions.source({ id: n.id, breakpoint: true }), 'link', 'debug'),
        );
        if (n.id !== s.graph.entry)
            tools.append(button('Back to entry', () => actions.select(s.graph.entry), 'link', 'left'));
        out.append(tools);
        if (n.id === s.graph.entry) {
            out.append(
                note(
                    'Arrows show possible Python calls. Select a function to explore its callers and callees, or search across all functions with Enter.',
                ),
            );
            if (s.graph.partial)
                out.append(note('This is a partial map. Deeper calls and dynamic dispatch may be missing.'));
            if (typeof s.graph.constructor === 'string')
                out.append(el('code', 'signature', s.graph.constructor));
            out.append(note('Start your host in the Python debugger to supply its execution context.'));
        }
    }
    if (n.id.includes(':')) out.append(note('Graph path · ' + n.id.split(':').join(' › ')));
    if (n.description) out.append(el('p', 'description', n.description));
    if (n.signature) out.append(el('code', 'signature', n.signature));
    if (n.implementation && !n.signature && !endpoint(n))
        out.append(el('code', 'signature', n.implementation));
    const visits = traceFor(s.projected, n.id).map((v) => s.byId.get(v.id) || v);
    const latest = visits.at(-1);
    if (latest || (endpoint(n) && s.result)) {
        const input = endpoint(n) ? s.result?.submitted : latest?.input;
        const output = endpoint(n) ? s.result?.output : latest?.output;
        out.append(heading(latest ? 'Latest visit · ' + duration(latest.duration) : 'Captured value'));
        if (input !== undefined && n.kind !== 'output')
            out.append(data('Input', input, n.kind === 'input' || latest?.duration == null));
        if (output !== undefined && n.kind !== 'input') out.append(data('Output', output, true));
        const updates = changedFields(latest);
        if (updates.length) {
            const chips = el('div', 'chips');
            for (const u of updates) chips.append(button(u.name, () => actions.field(u.name), 'chip'));
            out.append(heading('Changed fields', updates.length), chips);
        }
    }
    if (n.templates?.length) {
        out.append(heading('Prompt sources', n.templates.length));
        for (const i of n.templates) if (s.templates[i]) out.append(templateCard(s.templates[i], i, actions));
    }
    if (n.calls?.length) {
        out.append(heading('Calls in source', n.calls.length));
        const calls = el('div', 'chips');
        for (const name of n.calls) calls.append(el('code', 'chip', name));
        out.append(calls);
    }
    if (n.model) out.append(note('Model · ' + n.model));
    if (n.tools?.length) out.append(heading('Tools'), el('code', 'signature', n.tools.join(', ')));
    related(out, s, n, actions);
    if (visits.length) {
        out.append(heading('Recorded visits', visits.length));
        const items = el('div', 'chips');
        visits.forEach((v, i) =>
            items.append(button('#' + (i + 1) + ' · ' + duration(v.duration), () => actions.call(v), 'chip')),
        );
        out.append(items);
    }
    for (const [name, fields] of [
        ['Reads', n.reads],
        ['Writes', n.writes],
    ]) {
        if (!fields?.length) continue;
        out.append(heading(name));
        const items = el('div', 'chips');
        for (const field of fields) items.append(button(field, () => actions.field(field), 'chip'));
        out.append(items);
    }
    if (n.prompts?.length) {
        out.append(heading('Prompt templates', n.prompts.length));
        prompts(out, n.prompts);
    }
    for (const [label, own, other] of [
        [s.graph.callGraph ? 'Called by' : 'Incoming', 'to', 'from'],
        [s.graph.callGraph ? 'Calls' : 'Outgoing', 'from', 'to'],
    ]) {
        const edges = s.diagram.edges.filter((e) => e[own] === n.id);
        if (!edges.length) continue;
        out.append(heading(label, edges.length));
        for (const edge of edges) {
            const name = s.diagram.nodes.find((x) => x.id === edge[other])?.name || edge[other];
            const line = button(
                name,
                () => actions.select(edge[other], true),
                'neighbor',
                edge.conditional ? 'branch' : 'input',
            );
            if (edge.label) line.append(el('small', 'route-label', edge.label));
            out.append(line);
            const adjacent = s.diagram.nodes.find((x) => x.id === edge[other]);
            const from = own === 'to' ? adjacent : n;
            const to = own === 'to' ? n : adjacent;
            const shared = (from?.writes || []).filter((f) => to?.reads?.includes(f));
            if (shared.length) out.append(note('Shared fields · ' + shared.join(', ')));
            const recent = traceFor(s.projected, edge[other]).at(-1);
            if (recent)
                out.append(
                    button(
                        'Last visit · ' + duration(recent.duration),
                        () => actions.call(recent),
                        'route-source',
                    ),
                );
            if (edge.via || Number.isInteger(edge.line)) {
                const link = button(
                    edge.via || 'Line ' + (edge.line + 1),
                    () => actions.source({ edge: edge.sourceIndex ?? s.diagram.edges.indexOf(edge) }),
                    'route-source',
                );
                link.title = 'Go to route in Python source';
                if (Number.isInteger(edge.line) || edge.sourceIndex != null) out.append(link);
            }
        }
    }
    if (endpoint(n)) {
        if (n.kind === 'input' && !s.graph.sourceOnly && !s.busy)
            out.append(button('Edit test input', () => actions.configure('run'), 'primary', 'run'));
        contract(
            out,
            n.kind === 'input' ? 'Input' : 'Output',
            s.graph[n.kind + 's'] || n[n.kind + 's'],
            actions,
        );
    } else {
        if (n.inputs) out.append(data('Input schema', n.inputs));
        if (n.outputs) out.append(data('Output schema', n.outputs));
    }
    if (
        !s.graph.sourceOnly &&
        !n.reads?.length &&
        !n.writes?.length &&
        !n.inputs &&
        !endpoint(n) &&
        !visits.length
    )
        out.append(note('Run this target to inspect actual inputs and outputs.'));
}
function templateCard(t, i, actions, open = false) {
    const d = el('details', 'template-card');
    const summary = el('summary', '', t.name);
    summary.append(el('small', '', t.path.split('/').at(-1) + ' · L' + (t.line + 1)));
    const copy = el('p');
    const variables = new Set();
    for (const part of t.text.split(/(\{\{?\s*[\w.]+\s*\}?\}|\$\{[\w.]+\})/g)) {
        if (/^\$?\{/.test(part) && part.endsWith('}')) {
            variables.add(part);
            copy.append(el('mark', '', part));
        } else copy.append(part);
    }
    d.append(summary, copy);
    if (variables.size) d.append(note('Variables · ' + [...variables].slice(0, 16).join(', ')));
    const buttonSource = button(
        'Open source',
        () => actions.source({ template: i }),
        'link template-link',
        'code',
    );
    buttonSource.title = t.path;
    d.append(buttonSource);
    d.open = open;
    return d;
}
function promptDetails(out, s, actions) {
    const nodes = s.graph.nodes.filter((n) => n.prompts?.length);
    const calls = s.calls.filter((c) => c.kind === 'model');
    const templates = s.templates || [];
    if (!nodes.length && !calls.length && !templates.length) {
        out.append(
            note(
                'No prompt text found in this module, local imports or adjacent prompt files. Run an agent with model callbacks to inspect its messages.',
            ),
        );
        return;
    }
    if (calls.length) out.append(heading('Model calls', calls.length));
    calls.forEach((c, i) => {
        out.append(
            button('#' + (i + 1) + ' · ' + (c.model || c.name), () => actions.call(c), 'neighbor', 'model'),
        );
        modelMessages(out, c);
    });
    if (nodes.length) out.append(heading('Node templates', nodes.length));
    for (const n of nodes) {
        out.append(button(n.name, () => actions.select(n.id, true), 'neighbor', 'prompt'));
        prompts(out, n.prompts);
    }
    if (templates.length) {
        const search = el('input', 'repo-filter');
        search.type = 'search';
        search.placeholder = 'Find a version, variable or phrase';
        search.setAttribute('aria-label', search.placeholder);
        search.value = s.templateQuery || '';
        const list = el('div', 'template-list');
        function render() {
            s.templateQuery = search.value;
            const q = search.value.trim().toLowerCase();
            list.replaceChildren();
            templates.forEach((t, i) => {
                if (![t.path, t.name, t.text].join(' ').toLowerCase().includes(q)) return;
                const container = el('div');
                container.append(templateCard(t, i, actions, !list.children.length));
                for (const n of s.graph.nodes.filter((n) => n.templates?.includes(i)))
                    container.append(button(n.name, () => actions.select(n.id, true), 'link', 'graph'));
                list.append(container);
            });
            if (!list.children.length) list.append(note('No matching templates.'));
        }
        search.oninput = render;
        out.append(
            heading('Source library', templates.length),
            note('Templates in local files. Active versions and rendered messages can differ at runtime.'),
            search,
            list,
        );
        render();
    }
}
function callDetails(out, s, c, actions) {
    const back = button('All calls', () => actions.call(null), 'link', 'left');
    out.append(row(back, el('small', '', duration(c.duration))), title(c));
    if (c.node && s.graph?.nodes.some((n) => n.id === c.node))
        out.append(
            button(
                c.node + (c.step != null ? ' · step ' + c.step : ''),
                () => actions.select(c.node, true),
                'neighbor',
                'graph',
            ),
        );
    if (c.agent) out.append(note('Agent · ' + c.agent));
    if (c.context)
        out.append(
            note(
                c.context.messages +
                    ' messages · ' +
                    c.context.chars.toLocaleString() +
                    ' text characters' +
                    (c.context.partial ? ' · partial' : ''),
            ),
        );
    if (c.kind === 'model') out.append(note([c.provider, c.model || c.name].filter(Boolean).join(' · ')));
    for (const batch of s.batches.filter((b) => b.callId === c.id))
        out.append(
            button('Inspect ' + batch.total + ' documents', () => actions.rag(batch), 'jump', 'search'),
        );
    if (c.endMemory?.heap != null && c.memory?.heap != null)
        out.append(
            button(
                'Heap · ' + bytes(c.memory.heap) + ' → ' + bytes(c.endMemory.heap),
                () => actions.tab('performance'),
                'jump',
                'activity',
            ),
        );
    if (c.control)
        out.append(
            note(
                c.control === 'ParentCommand'
                    ? 'Control returned to the parent graph.'
                    : 'Execution paused for an interrupt.',
            ),
        );
    if (c.error) out.append(el('pre', 'error', c.error));
    if (c.kind === 'model') modelMessages(out, c);
    const updates = changedFields(c);
    if (updates.length) {
        out.append(heading('State updates', updates.length));
        for (const u of updates) {
            const diff = el('div', 'diff');
            diff.append(el('strong', '', u.name));
            if (u.before !== undefined) diff.append(el('pre', 'old', '− ' + pretty(u.before)));
            diff.append(el('pre', 'new', '+ ' + pretty(u.value)));
            out.append(diff);
        }
    }
    out.append(data('Input', c.input, c.kind !== 'model'));
    if (c.output !== undefined) out.append(data('Output', c.output, true));
    const artifacts = ['artifact', 'artifacts', 'files', 'documents', 'attachments'].filter(
        (k) => c.output && typeof c.output === 'object' && Object.hasOwn(c.output, k),
    );
    if (artifacts.length) {
        out.append(heading('Captured artifacts', artifacts.length));
        for (const k of artifacts) out.append(data(k, c.output[k]));
    }
    const nested = s.calls.filter((child) => child.parent === c.id);
    if (nested.length) {
        out.append(heading('Nested calls', nested.length));
        for (const child of nested)
            out.append(button(child.name, () => actions.call(child), 'neighbor', glyph(child.kind)));
    }
}
function traceDetails(out, s, actions) {
    if (s.busy && s.busy !== 'load') {
        const card = el('section', 'live-card');
        const live =
            s.calls.findLast((c) => c.duration == null && c.kind === 'node') ||
            s.calls.findLast((c) => c.duration == null);
        const done = s.calls.findLast((c) => c.duration != null && c.kind === 'node');
        const summary = s.paused
            ? 'Paused · ' + s.paused.file.split(/[\\/]/).at(-1) + ' · L' + (s.paused.line + 1)
            : live
              ? 'Live · ' + live.name
              : 'Waiting for Python…';
        card.append(
            row(
                el('strong', '', summary),
                button(s.follow ? 'Following' : 'Follow live', actions.follow, 'link follow'),
            ),
        );
        if (live) card.append(data('Now · ' + live.name, live.input, !!s.paused));
        if (done) card.append(data('Last output · ' + done.name, done.output));
        if (s.paused)
            card.append(note('Step or continue in the VS Code debugger. Values update at call boundaries.'));
        out.append(card);
    }
    if (s.call) {
        callDetails(out, s, s.call, actions);
        return;
    }
    if (!s.calls.length && !s.result && !s.error) {
        out.append(
            el('h2', '', s.paused ? 'Paused' : s.busy ? 'Running…' : 'No calls yet'),
            note('Run a Python agent to inspect each call, including repeated visits and errors.'),
        );
        if (!s.busy) out.append(button('Run agent', () => actions.configure('run'), 'primary', 'run'));
        return;
    }
    const head = row(
        el(
            'h2',
            '',
            s.result && !s.busy
                ? s.result.paused
                    ? 'Interrupted · worker ended'
                    : 'Run complete'
                : s.error
                  ? 'Run stopped'
                  : s.paused
                    ? 'Paused at breakpoint'
                    : s.busy
                      ? 'Running…'
                      : 'Recorded calls',
        ),
    );
    if (!s.busy) head.append(button('Clear', actions.clear, 'link'));
    out.append(head);
    if (s.error) {
        const [summary, ...stack] = s.error.split('\n');
        out.append(el('pre', 'error', summary));
        if (stack.length) {
            const d = el('details', 'json');
            d.append(el('summary', '', 'Python traceback'), el('pre', '', stack.join('\n')));
            out.append(d);
        }
    }
    if (s.result?.paused)
        out.append(
            note(
                'Enable Pause for LangGraph interrupts and run with a checkpointer to resume in this panel.',
            ),
        );
    if (s.result) {
        const value = s.result.output;
        const bulky = pretty(value)?.length > 1400;
        if (bulky && typeof value?.answer === 'string') out.append(message('Answer', value.answer));
        if (bulky && s.batches.length)
            out.append(
                button(
                    'Inspect ' + s.batches.length + ' document stages',
                    () => actions.tab('rag'),
                    'jump',
                    'search',
                ),
            );
    }
    if ((s.result || s.error) && !s.busy) outcome(out, s, actions);
    const filter = el('select');
    filter.setAttribute('aria-label', 'Filter recorded calls');
    for (const [id, name] of [
        ['all', 'All calls'],
        ['node', 'Nodes'],
        ['model', 'Models'],
        ['retriever', 'Retrievers'],
        ['tool', 'Tools'],
        ['error', 'Errors'],
    ]) {
        filter.append(new Option(name, id));
    }
    filter.value = s.filter;
    filter.onchange = () => actions.filter(filter.value);
    const matches = s.calls.filter(
        (c) => s.filter === 'all' || (s.filter === 'error' ? c.error : c.kind === s.filter),
    );
    out.append(row(heading('Calls', matches.length), filter));
    if (!matches.length) out.append(note('No matching calls in this trace.'));
    const max = Math.max(1, ...s.calls.map((c) => c.at + (c.duration || 0)));
    const depth = new Map();
    for (const c of matches) {
        depth.set(c.id, Math.min(3, (depth.get(c.parent) ?? -1) + 1));
        const b = button('', () => actions.call(c), 'call ' + (c.error ? 'failed' : ''));
        b.style.paddingLeft = 6 + depth.get(c.id) * 10 + 'px';
        b.title = 'Started at ' + duration(c.at);
        const info = el('span', 'call-name');
        info.append(
            el('strong', '', c.name === 'chain' && c.node ? 'Inside ' + c.node : c.name),
            el('small', '', c.kind + (c.step != null ? ' · step ' + c.step : '')),
        );
        const bar = el('span', 'bar');
        bar.style.left = (c.at / max) * 100 + '%';
        bar.style.width = Math.max(1, ((c.duration || 0) / max) * 100) + '%';
        b.append(icon(glyph(c.kind)), info, el('span', 'time', duration(c.duration)), bar);
        out.append(b);
    }
}
export function inspect(s, actions, preserve = false) {
    const out = get('details');
    const y = out.scrollTop;
    for (const b of document.querySelectorAll('nav button'))
        b.setAttribute('aria-pressed', String(b.dataset.tab === s.tab));
    out.replaceChildren();
    if (s.tab === 'architecture') projectDetails(out, s.project, actions);
    else if (s.tab === 'trace') traceDetails(out, s, actions);
    else if (s.tab === 'tests') s.lab.render(out);
    else if (s.tab === 'rag') retrieval(out, s, actions);
    else if (s.tab === 'routes') routes(out, s, actions);
    else if (s.tab === 'resources') resources(out, s, actions);
    else if (s.tab === 'performance') performancePanel(out, s, actions);
    else if (!s.graph) out.append(note('Load an agent or open a Python file with a graph definition.'));
    else if (s.tab === 'state') stateDetails(out, s, actions);
    else if (s.tab === 'prompts') promptDetails(out, s, actions);
    else
        nodeDetails(
            out,
            s,
            s.diagram.nodes.find((n) => n.id === s.selected),
            actions,
        );
    out.scrollTop = preserve ? y : 0;
}
