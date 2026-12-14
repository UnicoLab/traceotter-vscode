import { el, button } from './common';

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
        ['Related', 'related'],
        ['Agents', 'agents'],
        ['All files', 'all'],
    ]) {
        const option = button(
            label,
            () => {
                project.mode = mode;
                filter.value = '';
                search();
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
    function search() {
        const q = filter.value.trim().toLowerCase();
        project.query = filter.value;
        results.replaceChildren();
        const mode = project.mode || 'related';
        for (const toggle of tabs.children)
            toggle.setAttribute('aria-pressed', String(!q && toggle.dataset.mode === mode));
        details.hidden = !!q || mode !== 'related';
        const rows = [];
        files.forEach((file, id) => {
            if (
                q
                    ? [file.path, ...file.targets.map((t) => t[0]), ...file.packages]
                          .join(' ')
                          .toLowerCase()
                          .includes(q)
                    : mode === 'all' || file.targets.length
            )
                rows.push({ id });
        });
        rows.sort((a, b) => files[a.id].path.localeCompare(files[b.id].path));
        results.append(
            el(
                'h3',
                '',
                (q ? 'Results' : mode === 'all' ? 'Project files' : 'Agent files') + ' · ' + rows.length,
            ),
        );
        renderList(rows, results);
    }
    filter.oninput = search;
    filter.onkeydown = (e) => {
        if (e.key === 'Enter') results.querySelector('.repo-item')?.click();
    };
    out.append(filter, tabs, details, results);
    search();
}
