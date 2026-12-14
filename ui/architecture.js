import { el, button } from './common';
import { deploymentDetails } from './deployment';

const folder = (file) => file.path.split('/').slice(0, -1).join('/') || '.';
const basename = (file) => file.path.split('/').at(-1);
const name = (file) =>
    file.targets[0]?.[0] ||
    (basename(file) === '__init__.py' ? folder(file).split('/').at(-1) : basename(file));
const role = (file) =>
    file.targets.length
        ? 'Agent / graph'
        : file.path.endsWith('.py')
          ? 'Python module'
          : file.path.endsWith('.toml')
            ? 'Package'
            : file.path.includes('pipelines/')
              ? 'Pipeline'
              : 'Project file';

const groups = [
    ['agents', 'Agent files', 'subgraph', (f) => f.targets.length > 0],
    ['scenarios', 'Entry points', 'branch', (f) => /pipelines\/|langgraph\.json$/.test(f.path)],
    ['prompts', 'Prompts', 'prompt', (f) => /(^|\/)prompts?([./_]|$)/i.test(f.path)],
    ['packages', 'Packages', 'graph', (f) => f.path.endsWith('pyproject.toml')],
    ['modules', 'Python modules', 'function', (f) => !f.targets.length && f.path.endsWith('.py')],
];
export function viewProject(project, mode = 'overview') {
    project.query = '';
    project.mode = mode;
    if (mode === 'related') return focusProject(project, project.focus);
    const nodes = [
        {
            id: 'overview',
            name: project.name.length > 16 ? 'Workspace' : project.name,
            subtitle: project.files.length + ' indexed files',
            kind: 'graph',
        },
    ];
    const edges = [];
    project.sections = groups.map(([id, label, kind, filter]) => {
        const count = project.files.filter(filter).length;
        if (count) {
            nodes.push({ id, kind, name: label, subtitle: count + ' file' + (count === 1 ? '' : 's') });
            edges.push({ from: 'overview', to: id, conditional: true, label: '' });
        }
        return { id, label, count, filter };
    });
    project.graph = { kind: 'Architecture', nodes, edges };
}
export function focusProject(project, index) {
    project.focus = index;
    const file = project.files[index];
    const usedBy = [],
        imports = [],
        nearby = [];
    for (const [from, to, kind] of project.links) {
        if (from === index && to !== index) imports.push({ id: to, kind });
        if (to === index && from !== index) usedBy.push({ id: from, kind });
    }
    const connected = new Set([index, ...imports.map((x) => x.id), ...usedBy.map((x) => x.id)]);
    project.files.forEach((f, i) => {
        if (!connected.has(i) && folder(f) === folder(file)) nearby.push({ id: i, kind: 'nearby' });
    });
    const priority = (a, b) =>
        Number(!!project.files[b.id].targets.length) - Number(!!project.files[a.id].targets.length) ||
        project.files[a.id].path.localeCompare(project.files[b.id].path);
    project.groups = [
        ['Used by', usedBy.sort(priority)],
        ['Imports and entries', imports.sort(priority)],
        ['Same folder', nearby.sort(priority)],
    ];
    const nodes = [],
        edges = [],
        ids = new Set();
    function add(id, relation) {
        if (ids.has(id)) return;
        ids.add(id);
        const item = project.files[id];
        nodes.push({
            id: String(id),
            name: name(item),
            subtitle: relation || role(item),
            path: item.path,
            kind: item.targets.length ? 'subgraph' : item.path.includes('prompt') ? 'prompt' : 'function',
        });
    }
    add(index, role(file));
    for (const [group, items] of project.groups) {
        for (const { id, kind } of items.slice(0, group === 'Same folder' ? 3 : 5)) {
            const inbound = group === 'Used by';
            add(id, kind === 'nearby' ? 'Same folder' : inbound ? 'Used by · ' + kind : 'Uses · ' + kind);
            edges.push({
                from: String(inbound ? id : index),
                to: String(inbound ? index : id),
                conditional: kind === 'nearby',
                label: '',
            });
        }
    }
    project.graph = { kind: 'Architecture', nodes, edges };
}

export function projectDetails(out, project, actions) {
    if (project?.mode === 'deployment') return deploymentDetails(out, project, actions);
    const header = el('div', 'row');
    header.append(
        el('h2', '', project?.name || 'Architecture'),
        button('Rescan', actions.rescan, 'link', 'refresh'),
    );
    out.append(header);
    if (!project?.files) {
        out.append(
            el('p', 'hint', project?.error || 'Finding Python packages, entry points and local imports…'),
        );
        return;
    }
    const { files, focus, groups } = project;
    const active = files[focus];
    const targets = files.reduce((total, row) => total + row.targets.length, 0);
    out.append(
        el(
            'p',
            'hint',
            targets + ' targets · ' + files.length + ' files · ' + project.links.length + ' links',
        ),
    );
    if (project.limited || project.skipped)
        out.append(
            el(
                'p',
                'hint',
                (project.limited ? '5,000-file limit reached. ' : '') +
                    (project.skipped
                        ? project.skipped + ' files skipped due to size, syntax or read limits.'
                        : ''),
            ),
        );
    const filter = el('input', 'repo-filter');
    filter.type = 'search';
    filter.placeholder = 'Find an agent, file or package';
    filter.setAttribute('aria-label', 'Find an agent, file or package');
    filter.value = project.query || '';
    const results = el('div', 'repo-list');
    const tabs = el('div', 'repo-switch');
    for (const [label, mode] of [
        ['Overview', 'overview'],
        ['File map', 'related'],
        ['Agents', 'agents'],
        ['All files', 'all'],
    ]) {
        const option = button(
            label,
            () => {
                actions.viewProject(mode);
            },
            'repo-mode',
        );
        option.dataset.mode = mode;
        tabs.append(option);
    }
    const renderList = (items, container, limit = 20) => {
        let offset = 0;
        function more() {
            const batch = items.slice(offset, offset + limit);
            for (const { id, kind } of batch) {
                const f = files[id];
                const item = button(
                    '',
                    () => actions.focusFile(id),
                    'repo-item',
                    f.targets.length ? 'graph' : 'code',
                );
                const text = el('span');
                text.append(el('strong', '', name(f)), el('small', '', f.path));
                item.title = (kind ? kind + ' · ' : '') + f.path;
                item.append(text);
                container.append(item);
            }
            offset += batch.length;
            if (offset < items.length) {
                const next = button(
                    'Show more · ' + (items.length - offset) + ' remaining',
                    () => {
                        next.remove();
                        more();
                    },
                    'link',
                );
                container.append(next);
            }
        }
        more();
    };
    const details = el('div', 'repo-context');
    const selected = el('div', 'repo-current');
    selected.append(
        el('small', '', role(active)),
        el('strong', '', name(active)),
        el('code', '', active.path),
    );
    const links = el('div', 'chips');
    links.append(
        button('Open source', () => actions.openFile(focus, active.targets[0]?.[0], false), 'link', 'code'),
    );
    links.append(button('Deployment', () => actions.deployment(focus), 'link', 'graph'));
    if (focus !== project.current)
        links.append(button('Back to agent', () => actions.focusFile(project.current), 'link'));
    selected.append(links);
    for (const [target, line] of active.targets) {
        selected.append(
            button(
                target + ' · L' + (line + 1),
                () => actions.openFile(focus, target, true),
                'neighbor',
                'graph',
            ),
        );
    }
    details.append(
        selected,
        el('p', 'hint', 'Select a card to follow its imports. Dashed links show files in the same folder.'),
    );
    for (const [caption, rows] of groups) {
        if (!rows.length) continue;
        const section = el('div', 'repo-list');
        details.append(el('h3', '', caption + ' · ' + rows.length), section);
        renderList(rows, section, 6);
    }
    if (active.packages.length) {
        details.append(el('h3', '', 'Other imports'), el('code', 'signature', active.packages.join(' · ')));
    }
    const overview = el('div', 'repo-overview');
    if (project.sections) {
        const current = files[project.current];
        const card = el('div', 'repo-current');
        card.append(
            el('small', '', 'Start here'),
            el('strong', '', name(current)),
            el('code', '', current.path),
            button('Explore this file', () => actions.focusFile(project.current), 'primary', 'graph'),
        );
        const open = button('Deployment', () => actions.deployment(project.current), 'deploy-entry', 'graph');
        open.append(el('small', '', 'Build · Auth · Services'));
        overview.append(card, open, el('h3', '', 'Browse the repository'));
        for (const section of project.sections) {
            if (!section.count) continue;
            const item = button(section.label, () => actions.viewProject(section.id), 'field');
            item.append(el('span', '', section.count));
            overview.append(item);
        }
        overview.append(
            el(
                'p',
                'hint',
                'Select a group to browse its files. Open a file map to trace imports, entry points and callers.',
            ),
        );
        const inbound = project.links.filter(([, to]) => to === project.current);
        if (inbound.length) {
            overview.append(el('h3', '', 'Uses this agent'));
            const incoming = el('div', 'repo-list');
            renderList(
                inbound.map(([id, , kind]) => ({ id, kind })),
                incoming,
                4,
            );
            overview.append(incoming);
        }
    }
    function search() {
        const q = filter.value.trim().toLowerCase();
        project.query = filter.value;
        results.replaceChildren();
        const mode = project.mode || 'overview';
        const section = project.sections?.find((g) => g.id === mode);
        for (const toggle of tabs.children)
            toggle.setAttribute('aria-pressed', String(!q && toggle.dataset.mode === mode));
        details.hidden = !!q || mode !== 'related';
        overview.hidden = !!q || mode !== 'overview';
        if (!q && (mode === 'related' || mode === 'overview')) return;
        const rows = [];
        files.forEach((file, id) => {
            if (
                q
                    ? [file.path, ...file.targets.map((t) => t[0]), ...file.packages]
                          .join(' ')
                          .toLowerCase()
                          .includes(q)
                    : mode === 'all' || section?.filter(file)
            )
                rows.push({ id });
        });
        rows.sort((a, b) => files[a.id].path.localeCompare(files[b.id].path));
        results.append(
            el('h3', '', (q ? 'Results' : section?.label || 'Project files') + ' · ' + rows.length),
        );
        renderList(rows, results);
    }
    filter.oninput = search;
    filter.onkeydown = (e) => {
        if (e.key === 'Enter') results.querySelector('.repo-item')?.click();
    };
    out.append(filter, tabs, overview, details, results);
    search();
}
