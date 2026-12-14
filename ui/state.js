import { el, button, duration } from './common';
import { metrics, band, hint } from './retrieval';
import { data } from './values';
import { changedFields } from './model.cjs';
import { kind, record } from './schema.cjs';

export function stateDetails(out, s, actions) {
    const graph = s.graph;
    const fields = new Map();
    function ensure(name, type = '') {
        if (!fields.has(name)) fields.set(name, { name, type, reads: [], writes: [], changes: [] });
        return fields.get(name);
    }
    for (const f of graph.fields) ensure(f.name, f.type);
    for (const schema of [graph.inputs, graph.outputs]) {
        for (const [name, hint] of Object.entries(record(schema?.properties)))
            ensure(name, hint?.annotation || hint?.type);
    }
    for (const n of graph.nodes) {
        for (const attr of ['reads', 'writes']) for (const name of n[attr] || []) ensure(name)[attr].push(n);
    }
    for (const call of s.calls) {
        for (const change of changedFields(call))
            ensure(change.name, kind(change.value)).changes.push({ ...change, call });
    }
    for (const payload of [s.result?.submitted, s.result?.output]) {
        for (const [name, value] of Object.entries(record(payload))) ensure(name, kind(value));
    }
    const items = [...fields.values()];
    const touched = items.filter((f) => f.changes.length);
    const relevant = (f) =>
        [...f.reads, ...f.writes].some((n) => n.id === s.selected) ||
        f.changes.some((x) => x.call.node === s.selected);
    const node = graph.nodes.find((n) => n.id === s.selected);
    out.append(el('h2', '', graph.schema || 'State explorer'));
    if (!items.length)
        out.append(hint('Load a graph to inspect its schema or run it to capture state changes.'));
    else {
        out.append(
            metrics([
                ['Fields', items.length],
                ['Changed', touched.length],
                ['At this node', items.filter(relevant).length],
            ]),
        );
        const active = fields.get(s.field);
        if (active) {
            const panel = el('section', 'state-detail');
            const { name, reads, writes, changes } = active;
            panel.append(
                band(
                    el('strong', '', name),
                    button('Clear', () => actions.field(null), 'link'),
                ),
            );
            if (active.type) panel.append(el('code', 'signature', active.type));
            if (Object.hasOwn(record(s.result?.submitted), name))
                panel.append(data('Submitted', s.result.submitted[name]));
            for (const [caption, nodes] of [
                ['Written by', writes],
                ['Read by', reads],
            ]) {
                if (!nodes.length) continue;
                panel.append(el('h3', '', caption));
                const links = el('div', 'chips');
                for (const n of nodes) links.append(button(n.name, () => actions.select(n.id, true), 'chip'));
                panel.append(links);
            }
            if (changes.length) {
                panel.append(el('h3', '', 'Recorded changes · ' + changes.length));
                for (const { call, before, value } of changes.slice(-20)) {
                    const card = el('div', 'state-change');
                    card.append(
                        button(
                            call.name + ' · ' + duration(call.duration),
                            () => actions.call(call),
                            'link',
                            'activity',
                        ),
                    );
                    if (before !== undefined) card.append(data('Before', before));
                    card.append(data('After', value, true));
                    panel.append(card);
                }
                if (changes.length > 20)
                    panel.append(hint('Showing the last 20 changes. All visits are in Trace.'));
            }
            if (Object.hasOwn(record(s.result?.output), name))
                panel.append(data('Final value', s.result.output[name], !changes.length));
            if (!reads.length && !writes.length && !changes.length)
                panel.append(hint('No direct reads, writes or changes found for this field.'));
            out.append(panel);
        }
        const filter = el('input', 'repo-filter');
        filter.type = 'search';
        filter.placeholder = 'Find a field or type';
        filter.setAttribute('aria-label', filter.placeholder);
        filter.value = s.fieldQuery || '';
        const modes = el('div', 'repo-switch');
        const results = el('div', 'state-results');
        const note = hint('');
        const options = { all: 'All fields', changed: 'Changed', node: 'This node' };
        if (!s.fieldMode) s.fieldMode = 'all';
        for (const [id, title] of Object.entries(options)) {
            const b = button(
                title,
                () => {
                    s.fieldMode = id;
                    render();
                },
                'repo-mode',
            );
            b.dataset.mode = id;
            modes.append(b);
        }
        function render() {
            for (const b of modes.children)
                b.setAttribute('aria-pressed', String(b.dataset.mode === s.fieldMode));
            const q = filter.value.trim().toLowerCase();
            s.fieldQuery = filter.value;
            const mode = s.fieldMode;
            const filtered = (mode === 'changed' ? touched : mode === 'node' ? items.filter(relevant) : items)
                .filter((f) => (f.name + ' ' + f.type).toLowerCase().includes(q))
                .sort(
                    (a, b) =>
                        b.changes.length - a.changes.length || Number(relevant(b)) - Number(relevant(a)),
                );
            note.textContent =
                mode === 'changed'
                    ? 'Compare values before and after each recorded node.'
                    : mode === 'node'
                      ? 'Reads and writes for ' + (node?.name || 'the selected node') + '.'
                      : 'Choose a field to highlight its readers and writers.';
            results.replaceChildren();
            if (!filtered.length)
                results.append(
                    hint(
                        mode === 'changed' && !touched.length
                            ? 'Run this agent to see changes captured at node boundaries.'
                            : 'No matching fields.',
                    ),
                );
            let index = 0;
            function page() {
                for (const item of filtered.slice(index, index + 18)) {
                    const b = button(
                        '',
                        () => actions.field(s.field === item.name ? null : item.name),
                        'field state-field',
                    );
                    b.setAttribute('aria-pressed', String(s.field === item.name));
                    b.setAttribute('aria-label', item.name + ' ' + (item.type || ''));
                    const text = el('div');
                    text.append(el('strong', '', item.name), el('small', '', item.type || 'untyped'));
                    const counts = el('span', 'state-counts');
                    if (item.changes.length) counts.append(el('b', '', item.changes.length + ' Δ'));
                    counts.append(
                        el('small', '', item.reads.length + ' read · ' + item.writes.length + ' write'),
                    );
                    b.append(text, counts);
                    results.append(b);
                }
                index += 18;
                if (index < filtered.length) {
                    const more = button(
                        'More fields · ' + (filtered.length - index) + ' remaining',
                        () => {
                            more.remove();
                            page();
                        },
                        'link',
                    );
                    results.append(more);
                }
            }
            page();
        }
        filter.oninput = render;
        out.append(filter, modes, note, results);
        render();
    }
    if (graph.inputs) out.append(data('Graph input schema', graph.inputs));
    if (graph.outputs) out.append(data('Graph output schema', graph.outputs));
}
