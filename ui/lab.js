import { el, button, icon, duration, pretty } from './common';
import { usage, handoffs } from './analysis.cjs';
import { hint, band, metrics, phase } from './retrieval';

export function bytes(n) {
    if (!Number.isFinite(n)) return '—';
    const a = Math.abs(n);
    const unit = a >= 1048576 ? 'MiB' : a >= 1024 ? 'KiB' : 'B';
    return (unit === 'B' ? n : (n / (unit === 'MiB' ? 1048576 : 1024)).toFixed(1)) + ' ' + unit;
}
const signed = (n) => (Number.isFinite(n) ? (n > 0 ? '+' : '') + bytes(n) : '—');
function heading(text, n) {
    return el('h3', '', text + (n == null ? '' : ' · ' + n));
}
function linkCall(c, actions, text) {
    const b = button('', () => actions.call(c), 'call-link');
    b.append(el('span', '', text || c.name), el('small', '', duration(c.duration)));
    return b;
}

export function concerns(out, s, actions) {
    if (!s.alerts.length) return;
    out.append(heading('Diagnostics', s.alerts.length));
    for (const a of s.alerts) {
        out.append(
            button(
                a.text,
                () => {
                    if (a.action.call) actions.call(a.action.call);
                    else if (a.action.batch) actions.rag(a.action.batch);
                    else if (a.action.resource != null) actions.source(a.action);
                    else actions.tab(a.action.tab);
                },
                'advice ' + a.level,
                'activity',
            ),
        );
    }
}

export function resources(out, s, actions) {
    concerns(out, s, actions);
    const resources = s.graph?.resources || s.resources || [];
    const engine = s.runtime;
    out.append(heading('Observed connections', s.connections.length));
    if (!s.connections.length)
        out.append(hint('No connection events observed. Drivers can connect lazily or outside callbacks.'));
    const counts = new Map();
    for (const c of s.connections) {
        const id = [c.driver, c.node, c.status].filter(Boolean).join(' · ');
        counts.set(id, (counts.get(id) || 0) + 1);
    }
    for (const [text, n] of counts) out.append(el('div', 'observation', text + (n > 1 ? ' × ' + n : '')));
    out.append(heading('Source integrations', resources.length));
    for (const [i, r] of resources.entries()) {
        const card = el('section', 'integration');
        const b = button('L' + (r.line + 1), () => actions.source({ resource: i }), 'link', 'code');
        b.title = r.file;
        card.append(el('div', 'role', r.kind), band(el('strong', '', r.driver), b));
        if (r.binding) card.append(el('code', 'binding', r.binding));
        for (const [name, value] of Object.entries(r.options)) {
            card.append(band(el('small', '', name.replaceAll('_', ' ')), el('code', '', value)));
        }
        if (r.auth.length) card.append(hint('Authentication fields · ' + r.auth.join(', ')));
        if (r.literal) card.append(el('p', 'error', 'Possible inline credential. Value withheld.'));
        for (const key of r.env) {
            const status = s.present?.[key];
            card.append(
                band(
                    el('code', '', key),
                    el(
                        'small',
                        status == null ? '' : status ? 'up' : 'down',
                        status == null ? 'Unchecked' : status ? 'Set' : 'Unset',
                    ),
                ),
            );
        }
        if (r.nodes.length) {
            const chips = el('div', 'chips');
            for (const id of r.nodes) chips.append(button(id, () => actions.locate(id), 'chip'));
            card.append(chips);
        }
        out.append(card);
    }
    if (!resources.length)
        out.append(hint('No supported constructor found in the agent file or its direct imports.'));
    out.append(
        hint(
            'Declarations do not establish connectivity. Environment checks report presence only. TraceOtter never tests credentials or opens a database itself.',
        ),
    );
    if (engine?.versions) {
        out.append(heading('Runtime'));
        for (const [pkg, v] of Object.entries(engine.versions))
            out.append(band(el('span', '', pkg), el('code', '', v)));
        const caps = engine.capabilities;
        if (caps)
            out.append(
                hint(
                    [
                        caps.graph ? 'Graph API' : 'Single runnable',
                        caps.asyncInvoke ? 'Async invocation' : 'Sync invocation',
                        caps.config ? 'Runnable config' : 'Output only',
                    ].join(' · '),
                ),
            );
    } else if (!s.busy)
        out.append(button('Load runtime details', () => actions.configure('load'), 'link', 'load'));
}

function spark(out, points, key, title) {
    const samples = points.filter((p) => Number.isFinite(p[key])).sort((a, b) => a.at - b.at);
    if (samples.length < 2) return;
    const min = Math.min(...samples.map((x) => x[key])),
        max = Math.max(...samples.map((x) => x[key]));
    const total = Math.max(1, samples.at(-1).at);
    const coords = samples.map((p) => [
        4 + (292 * p.at) / total,
        max === min ? 42 : 77 - (68 * (p[key] - min)) / (max - min),
    ]);
    const chart = el('figure', 'chart');
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 300 88');
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', title + ' from ' + bytes(min) + ' to ' + bytes(max));
    for (const filled of [true, false]) {
        const path = document.createElementNS(ns, 'path');
        path.setAttribute(
            'd',
            'M' + coords.map((p) => p.join(' ')).join(' L') + (filled ? ' L296 88 L4 88Z' : ''),
        );
        path.setAttribute('class', filled ? 'area' : 'trend');
        svg.append(path);
    }
    const tooltip = el('strong', '', bytes(samples.at(-1)[key]));
    const marker = document.createElementNS(ns, 'circle');
    marker.setAttribute('r', '3.5');
    svg.append(marker);
    function show(i) {
        tooltip.textContent = bytes(samples[i][key]) + ' · ' + duration(samples[i].at);
        marker.setAttribute('cx', coords[i][0]);
        marker.setAttribute('cy', coords[i][1]);
    }
    show(coords.length - 1);
    svg.onpointermove = (e) => {
        const r = svg.getBoundingClientRect();
        const px = ((e.clientX - r.left) * 300) / r.width;
        let best = 0;
        coords.forEach(([x], i) => {
            if (Math.abs(px - x) < Math.abs(px - coords[best][0])) best = i;
        });
        show(best);
    };
    svg.onpointerleave = () => show(coords.length - 1);
    chart.append(
        band(el('small', '', title), tooltip),
        svg,
        band(el('small', '', 'Low · ' + bytes(min)), el('small', '', 'High · ' + bytes(max))),
    );
    out.append(chart);
}

function sourceControls(node, actions) {
    const links = el('div', 'perf-links');
    links.append(button('Node', () => actions.locate(node.id), 'link', 'graph'));
    if (Number.isInteger(node.line))
        links.append(
            button(
                'L' + (node.line + 1),
                () => actions.source({ id: node.sourceId || node.id }),
                'link',
                'code',
            ),
        );
    return links;
}

function timingChart(out, rows, s, actions) {
    if (!rows.length) return;
    const total = Math.max(s.result?.duration || 1, ...rows.map((c) => c.at + c.duration));
    const chart = el('div', 'visit-chart');
    chart.append(band(el('strong', '', 'Visit timeline'), el('small', '', '0 – ' + duration(total))));
    for (const c of rows.slice(0, 20)) {
        const line = button('', () => actions.call(c), 'visit-line');
        const track = el('span', 'visit-track');
        const bar = el('span', 'visit-bar');
        bar.style.left = (100 * c.at) / total + '%';
        bar.style.width = (100 * c.duration) / total + '%';
        track.append(bar);
        line.append(el('span', '', c.name), track, el('small', '', duration(c.duration)));
        line.title = c.name + ' · start ' + duration(c.at) + ' · inspect visit';
        chart.append(line);
    }
    out.append(chart);
    if (rows.length > 20) out.append(hint('Showing the first 20 visits. Open Trace for the full recording.'));
}

function methods(out, rows, s, actions) {
    if (!rows?.length) return;
    out.append(
        heading('Project methods', rows.length),
        hint(
            'Open a method to inspect its implementation. Time includes nested calls and blocking work. Suspended awaits are excluded.',
        ),
    );
    for (const [i, row] of rows.entries()) {
        const card = el('div', 'method-card');
        const b = button('', () => actions.source({ method: i }), 'call-link timing method');
        b.style.setProperty('--weight', (100 * row.duration) / Math.max(0.001, rows[0].duration) + '%');
        b.append(el('span', '', row.name), el('strong', '', duration(row.duration)));
        const file = row.file.replaceAll('\\', '/');
        const node = s.graph?.nodes.find(
            (n) =>
                n.file?.replaceAll('\\', '/').endsWith('/' + file) &&
                (n.line === row.line || (n.line <= row.line && n.end >= row.line)),
        );
        const label = el(
            'small',
            '',
            file.split('/').at(-1) +
                ' · L' +
                (row.line + 1) +
                ' · ' +
                row.intervals +
                ' interval' +
                (row.intervals === 1 ? '' : 's'),
        );
        label.title = file + ' · Longest interval ' + duration(row.maximum);
        card.append(b, band(label, ...(node ? [sourceControls(node, actions)] : [])));
        out.append(card);
    }
}

export function performancePanel(out, s, actions) {
    const calls = s.calls,
        profile = s.profile || s.samples.at(-1);
    if (!profile && !calls.length) {
        out.append(
            el('h2', '', 'Run performance'),
            hint(
                'Run to inspect timing, token counts and process memory. Enable method and allocation profiling for heap changes and retained allocations by source line.',
            ),
        );
        if (!s.busy) out.append(button('Run agent', () => actions.configure('run'), 'primary', 'run'));
        return;
    }
    const tokens = calls
        .filter((x) => x.kind === 'model')
        .map(usage)
        .filter(Boolean);
    out.append(
        heading('Process measurements'),
        metrics([
            ['Elapsed', duration(s.result?.duration ?? profile?.at)],
            ['CPU time', duration(profile?.cpu)],
            [
                'Peak RSS',
                bytes(profile?.peakRss),
                'Highest resident set size in this worker, including imports',
            ],
            [
                'Tokens',
                tokens.length ? tokens.reduce((sum, t) => sum + t.total, 0).toLocaleString() : '—',
                'Sum for model calls with reported usage',
            ],
        ]),
    );
    const points = [
        ...s.samples,
        ...calls
            .flatMap((c) => [
                { at: c.at, ...c.memory },
                { at: c.at + c.duration, ...c.endMemory },
            ])
            .filter((p) => Number.isFinite(p.at)),
    ];
    if (s.profile) points.push(s.profile);
    const visits = calls.filter((c) => c.kind === 'node' && c.duration != null);
    const rows = visits.length ? visits : calls.filter((c) => c.kind !== 'root' && c.duration != null);
    timingChart(out, rows, s, actions);
    if (profile?.heap != null) {
        spark(out, points, 'heap', 'Traced Python heap');
        out.append(
            band(
                el('small', '', 'Net heap change'),
                el('strong', '', signed(profile.heap - s.samples[0]?.heap)),
            ),
            band(el('small', '', 'Peak traced heap'), el('strong', '', bytes(profile.peakHeap))),
        );
        if (s.profile) {
            out.append(heading('Retained project allocations'));
            if (!profile.allocations.length) out.append(hint('No positive project-line growth recorded.'));
            for (const [i, a] of profile.allocations.entries()) {
                const b = button('', () => actions.source({ allocation: i }), 'allocation');
                b.append(el('code', '', a.file + ':' + (a.line + 1)), el('strong', '', signed(a.bytes)));
                b.title = a.blocks + ' net blocks. Open source.';
                out.append(b);
            }
        }
    } else {
        spark(out, points, 'peakRss', 'Process high-water mark');
        out.append(hint('For heap changes by line, enable method and allocation profiling in Run.'));
    }
    methods(out, profile?.methods, s, actions);
    const slowest = Math.max(0.01, ...rows.map((c) => c.duration));
    out.append(heading('Slowest visits', rows.length));
    for (const c of rows
        .slice()
        .sort((a, b) => b.duration - a.duration)
        .slice(0, 30)) {
        const b = linkCall(
            c,
            actions,
            [c.agent, c.name, c.step != null ? '#' + c.step : ''].filter(Boolean).join(' · '),
        );
        b.classList.add('timing');
        b.style.setProperty('--weight', (100 * c.duration) / slowest + '%');
        if (c.endMemory?.heap != null) b.append(el('small', '', signed(c.endMemory.heap - c.memory.heap)));
        out.append(b);
        const node = s.graph?.nodes.find((n) => n.id === c.node);
        if (node) out.append(sourceControls(node, actions));
    }
    const models = calls.filter((c) => c.kind === 'model');
    if (models.length) {
        out.append(heading('Model calls', models.length));
        for (const c of models) {
            const u = usage(c);
            const b = linkCall(c, actions, [c.agent, c.model || c.name].filter(Boolean).join(' · '));
            if (u) b.title = [u.input + ' input', u.output + ' output'].join(' · ');
            b.append(el('small', '', u ? u.total + ' tokens' : 'No usage'));
            out.append(b);
        }
    }
    const contexts = models.filter((c) => c.context);
    if (contexts.length) {
        out.append(heading('Context per model call'));
        const max = Math.max(1, ...contexts.map((c) => c.context.chars));
        contexts.forEach((c, i) => {
            const b = linkCall(c, actions, '#' + (i + 1) + ' · ' + c.context.messages + ' messages');
            b.classList.add('timing');
            b.style.setProperty('--weight', (100 * c.context.chars) / max + '%');
            b.append(
                el(
                    'small',
                    '',
                    c.context.chars.toLocaleString() + ' chars' + (c.context.partial ? ' +' : ' '),
                ),
            );
            out.append(b);
        });
        out.append(
            hint('Text characters in the first message batch. A plus sign marks uncounted non-text content.'),
        );
    }
    out.append(
        hint(
            'CPU and heap are process-wide. Concurrent visits overlap. Growth can include caches, callback overhead or returned data. A single run cannot establish a leak.',
        ),
    );
}

export function routes(out, s, actions) {
    const calls = s.calls;
    const transfers = handoffs(calls);
    if (s.summary || transfers.length) {
        out.append(heading('Agent handoffs', transfers.length));
        for (const t of transfers) {
            const b = linkCall(t.call, actions, t.from + ' → ' + t.to);
            b.classList.add('handoff');
            out.append(b);
            if (t.task) out.append(hint(t.task));
        }
        if (s.result?.output?.active_agent)
            out.append(hint('Active agent · ' + s.result.output.active_agent));
        if (s.result?.output?.todos) out.append(el('pre', 'doc-meta', pretty(s.result.output.todos)));
        if (s.result?.output?.files && Object.keys(s.result.output.files).length)
            out.append(hint('Files in state · ' + Object.keys(s.result.output.files).length));
    }
    const branches = s.graph?.edges.filter((e) => e.conditional) || [];
    out.append(heading('Decisions', s.routes.length));
    if (!s.routes.length)
        out.append(
            hint(
                calls.length
                    ? 'No router results mapped to visible edges. Check handoffs and raw calls.'
                    : 'Run this graph to see router outputs and observed visits.',
            ),
        );
    for (const r of s.routes) {
        const card = el('section', 'decision');
        const readable = (name) =>
            name === '__start__'
                ? 'Input'
                : name === '__end__'
                  ? 'Output'
                  : name?.replaceAll(':', ' › ').replace(/^_?(\w+)Middleware\.(\w+)$/, '$1 · $2');
        const where = readable(r.call.node) + ' → ' + readable(r.edge?.to || r.value || '?');
        const b = button(where, () => actions.call(r.router || r.call), 'neighbor', 'branch');
        const badge = el(
            'small',
            r.explicit ? 'up' : '',
            r.explicit ? 'Returned' : r.next ? 'Inferred' : 'Unknown',
        );
        card.append(band(b, badge));
        const subtitle = ['Step ' + r.call.step, r.source, r.value != null ? String(r.value) : null].filter(
            Boolean,
        );
        card.append(el('code', '', subtitle.join(' · ')));
        if (r.next) badge.title = 'Inferred from the next step. The router value was unavailable.';
        out.append(card);
    }
    out.append(heading('Possible branches', branches.length));
    for (const e of branches) {
        const b = button(e.from + ' → ' + e.to, () => actions.locate(e.from), 'neighbor', 'branch');
        if (e.label) b.append(el('small', 'route-label', e.label));
        out.append(b);
    }
    if (calls.length) out.append(button('Replay visits', actions.replay, 'link', 'run'));
}

export function related(out, s, n, actions) {
    const batches = s.batches.filter((b) => b.node === n.id);
    for (const b of batches)
        out.append(button(phase(b) + ' · ' + b.total + ' items', () => actions.rag(b), 'jump', 'search'));
    const team = s.summary === s.diagram;
    const models = s.calls.filter((c) => c.kind === 'model' && (team ? c.agent === n.id : c.node === n.id));
    if (models.length) {
        const names = [...new Set(models.map((c) => c.model || c.name))];
        out.append(
            button(
                names.join(', ') + ' · ' + models.length + ' calls',
                () => actions.call(models.at(-1)),
                'jump',
                'model',
            ),
        );
    }
    const resources = s.graph?.resources?.filter((r) => r.nodes.includes(n.id)) || [];
    if (resources.length)
        out.append(
            button(
                resources.map((r) => r.driver).join(' · '),
                () => actions.tab('resources'),
                'jump',
                'source',
            ),
        );
    const routed = s.routes.filter((r) => r.call.node === n.id);
    if (routed.length)
        out.append(
            button('Inspect ' + routed.length + ' decisions', () => actions.tab('routes'), 'jump', 'branch'),
        );
    if (n.role) out.append(hint(n.role + (n.components?.length ? ' · ' + n.components.join(' · ') : '')));
}
