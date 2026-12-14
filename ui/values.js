import { el, button, pretty, duration } from './common';
import { kind, compareValues } from './schema.cjs';

function scalar(v) {
    const type = kind(v);
    const text = typeof v === 'string' && v.length ? v : v === undefined ? 'missing' : JSON.stringify(v);
    const leaf = el('span', 'scalar v-' + type, text);
    if (text.length < 420) return leaf;
    const fold = el('details', 'long-text');
    fold.append(
        el('summary', '', text.slice(0, 100) + '… · ' + text.length.toLocaleString() + ' chars'),
        leaf,
    );
    return fold;
}
function size(value) {
    const count = Object.keys(value).length;
    return Array.isArray(value) ? '[' + count + ']' : '{' + count + '}';
}

function children(root, value, depth) {
    const entries = Object.entries(value);
    let offset = 0;
    function page() {
        for (const [key, item] of entries.slice(offset, offset + 30)) {
            const label = el('span', 'value-key', Array.isArray(value) ? '[' + key + ']' : key || '""');
            if (item && typeof item === 'object') {
                const group = el('details', 'value-group');
                const head = el('summary');
                head.append(label, el('small', 'value-count', size(item)));
                group.append(head);
                let ready = false;
                const populate = () => {
                    if (!ready && group.open) {
                        ready = true;
                        children(group, item, depth + 1);
                    }
                };
                group.ontoggle = populate;
                group.open = depth < 2 && entries.length <= 8 && Object.keys(item).length <= 8;
                populate();
                root.append(group);
            } else {
                const row = el('div', 'value-row');
                row.append(label, scalar(item));
                root.append(row);
            }
        }
        offset += 30;
        if (offset < entries.length) {
            const more = button(
                'Show more · ' + (entries.length - offset) + ' left',
                () => {
                    more.remove();
                    page();
                },
                'link',
            );
            root.append(more);
        }
    }
    page();
}

export function data(name, value, open = false) {
    const d = el('details', 'json inspector-value');
    const head = el('summary');
    head.append(
        el('span', '', name),
        el('small', 'value-count', value && typeof value === 'object' ? size(value) : kind(value)),
    );
    d.append(head);
    let ready = false;
    const render = () => {
        if (ready || !d.open) return;
        ready = true;
        const tools = el('div', 'value-tools');
        const tree = el('div', 'value-tree');
        const raw = el('pre', 'raw-json');
        raw.hidden = true;
        const toggle = button(
            'JSON',
            () => {
                raw.hidden = !raw.hidden;
                tree.hidden = !raw.hidden;
                toggle.textContent = raw.hidden ? 'JSON' : 'Tree';
                if (!raw.hidden && !raw.hasChildNodes()) {
                    const text = pretty(value) ?? '';
                    // Tokenize serialized JSON only. No untrusted HTML or Markdown is rendered.
                    const tokens =
                        /"(?:\\.|[^"\\])*"(?=\s*:)|"(?:\\.|[^"\\])*"|true|false|null|-?\d+(?:\.\d+)?(?:e[+-]?\d+)?/gi;
                    let start = 0;
                    for (const match of text.matchAll(tokens)) {
                        const v = match[0];
                        const end = match.index + v.length;
                        const cls =
                            text[end] === ':'
                                ? 'value-key'
                                : v[0] === '"'
                                  ? 'v-string'
                                  : v === 'null'
                                    ? 'v-null'
                                    : v === 'true' || v === 'false'
                                      ? 'v-boolean'
                                      : 'v-number';
                        raw.append(text.slice(start, match.index), el('span', cls, v));
                        start = end;
                    }
                    raw.append(text.slice(start));
                }
            },
            'link',
        );
        if (value && typeof value === 'object') {
            children(tree, value, 0);
            const collapse = button(
                'Collapse',
                () => {
                    const groups = tree.querySelectorAll('details');
                    const expand = ![...groups].some((g) => g.open);
                    for (const group of groups) group.open = expand;
                    collapse.textContent = expand ? 'Collapse' : 'Expand';
                },
                'link',
            );
            if (tree.querySelector('details')) {
                if (!tree.querySelector('details[open]')) collapse.textContent = 'Expand';
                tools.append(collapse);
            }
        } else tree.append(scalar(value));
        tools.append(toggle);
        const copy = button(
            'Copy',
            async () => {
                try {
                    await navigator.clipboard.writeText(pretty(value));
                    copy.textContent = 'Copied';
                } catch {
                    if (raw.hidden) toggle.click();
                    const range = document.createRange();
                    range.selectNodeContents(raw);
                    const sel = window.getSelection();
                    sel.removeAllRanges();
                    sel.addRange(range);
                    copy.textContent = 'Selected';
                }
                setTimeout(() => {
                    copy.textContent = 'Copy';
                }, 1600);
            },
            'link',
        );
        tools.append(copy);
        d.append(tools, tree, raw);
    };
    d.ontoggle = render;
    d.open = open;
    render();
    return d;
}

export function difference(value) {
    if (!value || typeof value !== 'object') return scalar(value);
    return data('Value', value);
}
export function outcome(out, s, actions) {
    const value = s.result?.output;
    const expected = s.test?.expectation;
    if (s.result && !s.result.paused && expected) {
        const { changes, total } = compareValues(value, expected.value, expected.subset);
        const verdict = el('section', 'verdict ' + (total ? 'mismatch' : 'match'));
        verdict.setAttribute('role', 'status');
        verdict.append(
            el('strong', '', total ? total + ' difference' + (total === 1 ? '' : 's') : '✓ Output matches'),
            el('small', '', expected.subset ? 'Selected fields' : 'Exact match'),
        );
        for (const item of changes.slice(0, 8)) {
            const diff = el('div', 'case-diff');
            diff.append(
                el('code', '', item.path),
                el('small', '', 'Expected'),
                difference(item.expected),
                el('small', '', 'Received'),
                difference(item.actual),
            );
            verdict.append(diff);
        }
        if (total > 8) verdict.append(el('small', '', 'Showing the first 8 differences.'));
        out.append(verdict);
    }
    const buttons = el('div', 'case-actions');
    buttons.append(button('Edit & rerun', () => actions.retry(), 'primary', 'run'));
    if (s.result && !s.result.paused)
        buttons.append(button('Use as expected', () => actions.retry(value), 'link'));
    out.append(buttons);
    s.lab.traceActions(out);
    if (s.test)
        out.append(data('Submitted input' + (s.test.schema ? ' · ' + s.test.schema : ''), s.test.input));
    if (expected) out.append(data('Expected output', expected.value));
    if (s.result)
        out.append(
            data('Final output · ' + duration(s.result.duration), value, (pretty(value)?.length || 0) < 3500),
        );
}
