import { el, button } from './common';
import { band, hint } from './retrieval';

const labels = {
    package: ['Python package', 'source', 'Inspect the build backend, local dependencies and packaged data.'],
    build: [
        'Build stage',
        'step',
        'Check which inputs are copied and whether the project itself gets installed.',
    ],
    image: [
        'Runtime image',
        'subgraph',
        'Follow the files copied into the runnable image. Build stages can have different contents.',
    ],
    launch: [
        'Launch command',
        'step',
        'Compare the container command with local scripts. A deployment platform can override either.',
    ],
    app: ['Application', 'graph', 'Follow startup, application construction and lifecycle hooks.'],
    settings: [
        'Settings',
        'logs',
        'Review the configuration sources in file order. Values and effective precedence are unavailable.',
    ],
    routes: [
        'Routes',
        'branch',
        'Follow route registrations to the request handler and injected dependencies.',
    ],
    handler: [
        'Request handler',
        'step',
        'Follow the executor, request context and services passed to the handler.',
    ],
    auth: [
        'Request auth',
        'tool',
        'Look for validation and authentication dependencies. Source alone cannot verify enforcement.',
    ],
    identity: [
        'Service identity',
        'tool',
        'Inspect where service clients receive their identity providers. Credential values are excluded.',
    ],
    proxy: [
        'Proxies',
        'branch',
        'A declared proxy or a timeout reference does not establish a network route. Check the effective deployment configuration.',
    ],
    registry: ['Registry', 'graph', 'Inspect how discovery clients and caches are constructed.'],
    policy: ['Policy', 'logs', 'Check where guardrails and allowlists are supplied.'],
    agent: [
        'Agent',
        'subgraph',
        'Follow agent construction and execution methods. Open the Node tab for the agent graph.',
    ],
    modelAuth: [
        'Model identity',
        'tool',
        'Inspect the model credential provider and its lifecycle separately from request authentication.',
    ],
    model: [
        'Model client',
        'model',
        'Find the client and the identity information supplied by the application.',
    ],
    storage: ['Persistence', 'source', 'Look for state stores, checkpoints and database clients.'],
    events: ['Events', 'activity', 'Inspect queue and message client dependencies.'],
    callbacks: ['Callbacks', 'branch', 'Inspect delivery, policy and signing calls.'],
    telemetry: ['Telemetry', 'activity', 'Look for tracing, monitoring and metrics setup.'],
};
const lanes = {
    Build: ['package', 'build', 'image', 'launch', 'app', 'settings'],
    Request: ['app', 'routes', 'handler', 'agent', 'auth', 'registry', 'policy'],
    Access: ['auth', 'handler', 'registry', 'identity', 'modelAuth', 'proxy', 'events', 'settings'],
    Services: ['agent', 'model', 'modelAuth', 'handler', 'storage', 'events', 'callbacks', 'telemetry'],
};

export function deployGraph(project, lane, selected) {
    const map = project.map;
    const groups = new Set(map.items.map((i) => i.group));
    const visible = (id) => groups.has(id);
    const layer = lane || Object.keys(lanes).find((key) => lanes[key].some(visible)) || 'Build';
    const keys = lanes[layer].filter(visible);
    const nodes = keys.map((id) => {
        const items = map.items.filter((i) => i.group === id);
        const checks = items.filter((i) => i.kind === 'check').length;
        const [name, kind] = labels[id];
        const subtitle = checks
            ? checks + ' to check'
            : items.every((i) => i.kind === 'declared')
              ? 'Declared'
              : items.length + (items.length === 1 ? ' source link' : ' source links');
        return { id, name, kind, subtitle };
    });
    const edges = [];
    for (const edge of map.edges) {
        const { source: from, target: to, inferred } = edge;
        if (!keys.includes(from) || !keys.includes(to)) continue;
        const seen = edges.find((e) => e.from === from && e.to === to);
        if (seen) {
            if (!inferred) seen.conditional = false;
            continue;
        }
        edges.push({ from, to, label: '', conditional: inferred });
    }
    project.lane = layer;
    project.component = keys.includes(selected) ? selected : keys[0];
    project.graph = { kind: 'Deployment', nodes, edges };
}

function sourceButton(project, row, index, actions, edge = false) {
    const file = project.files[row.file]?.path || '';
    const b = button(
        file.split('/').at(-1) + ' · L' + (row.line + 1),
        () => actions.evidence(index, edge),
        'link evidence',
        'code',
    );
    b.title = 'Open ' + file + ' at line ' + (row.line + 1);
    return b;
}

export function deploymentDetails(out, project, actions) {
    const map = project.map;
    out.append(
        band(
            button('Architecture', () => actions.viewProject('overview'), 'link', 'left'),
            button('Refresh', () => actions.deployment(project.mapFile), 'link', 'refresh'),
        ),
    );
    out.append(el('h2', '', 'Deployment'));
    if (!map?.items) {
        out.append(hint(map?.error || 'Reading package files and Python wiring…'));
        return;
    }
    out.append(el('code', 'package-path', map.package === '.' ? project.name : map.package));
    if (map.limited || map.skipped)
        out.append(
            hint(
                'Partial map · ' +
                    map.skipped +
                    ' skipped files' +
                    (map.limited ? ' · scan limit reached' : ''),
            ),
        );
    if (!map.items.length) {
        out.append(
            hint(
                'No recognized packaging or service declarations near this file. Open the folder containing the package manifest and try again.',
            ),
        );
        return;
    }
    const checks = map.items.map((row, index) => ({ row, index })).filter(({ row }) => row.kind === 'check');
    const tabs = el('div', 'repo-switch layers');
    for (const [lane, groups] of Object.entries(lanes)) {
        if (!map.items.some((row) => groups.includes(row.group))) continue;
        const b = button(lane, () => actions.lane(lane), 'repo-mode');
        b.setAttribute('aria-pressed', String(project.lane === lane));
        b.dataset.lane = lane;
        tabs.append(b);
    }
    out.append(
        tabs,
        hint(
            project.lane === 'Build'
                ? 'Solid arrows follow packaging and launch declarations. Check the build context before assuming a missing file will fail in CI.'
                : 'A → B means A uses or receives B. Dashed links are inferred. This map cannot confirm traffic or execution order.',
        ),
    );
    if (checks.length) {
        const list = el('details', 'build-check');
        list.open = project.lane === 'Build' && !project.inspected;
        list.append(
            el(
                'summary',
                '',
                checks.length + (checks.length === 1 ? ' build input to check' : ' build inputs to check'),
            ),
        );
        checks.forEach(({ row, index }) => {
            const item = el('div', 'build-item');
            item.append(
                el('code', '', row.title),
                sourceButton(project, row, index, actions),
                hint(row.detail),
            );
            list.append(item);
        });
        out.append(list);
    }
    const active = project.component;
    if (!active) return;
    const [label, , description] = labels[active];
    const head = el('section', 'component-head');
    const picker = el('select', 'component-select');
    picker.setAttribute('aria-label', 'Deployment component');
    for (const node of project.graph.nodes) picker.append(new Option(node.name, node.id));
    picker.value = active;
    picker.onchange = () => actions.component(picker.value);
    head.append(picker, hint(description));
    out.append(head);
    const related = map.edges
        .map((row, index) => ({ row, index }))
        .filter(({ row }) => row.source === active || row.target === active);
    const entries = map.items
        .map((row, index) => ({ row, index }))
        .filter(({ row }) => row.group === active && row.kind !== 'check');
    out.append(el('h3', '', label + ' · ' + entries.length));
    for (const { row, index } of entries) {
        const card = el('article', 'evidence-card');
        card.append(
            el('strong', '', row.title),
            hint(row.detail),
            band(
                el(
                    'small',
                    '',
                    row.kind === 'inferred' ? 'Name match' : row.kind === 'declared' ? 'Declared' : 'Source',
                ),
                sourceButton(project, row, index, actions),
            ),
        );
        out.append(card);
    }
    if (!related.length) out.append(hint('No link to another component was resolved for this group.'));
    else out.append(el('h3', '', 'Connections · ' + related.length));
    for (const { row, index } of related) {
        const other = row.target === active ? row.source : row.target;
        const card = el('article', 'evidence-card connection');
        const go = button(
            labels[row.source][0] + ' → ' + labels[row.target][0],
            () => actions.component(other),
            'link',
        );
        card.append(
            go,
            hint(row.reason),
            band(
                el('small', '', row.inferred ? 'Inferred' : 'Source'),
                sourceButton(project, row, index, actions, true),
            ),
        );
        out.append(card);
    }
    out.append(
        hint(
            'The analysis uses saved files. External services, secrets, live identity policies and infrastructure overrides are outside the map.',
        ),
    );
}

export function selectComponent(project, id) {
    if (project.graph.nodes.some((n) => n.id === id)) project.component = id;
    else {
        const lane = Object.keys(lanes).find((key) => lanes[key].includes(id));
        if (lane) deployGraph(project, lane, id);
    }
    project.inspected = true;
}
