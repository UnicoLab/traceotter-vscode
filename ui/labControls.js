import { get, el, button } from './common';
import { difference } from './values';
const hint = (text) => el('p', 'hint', text);
function row(...children) {
    const box = el('div', 'case-actions');
    box.append(...children);
    return box;
}
function field(name, input) {
    const label = el('label', '', name);
    input.setAttribute('aria-label', name);
    label.append(input);
    return label;
}
function selection(options, value) {
    const node = el('select');
    for (const [id, title] of options) node.append(new Option(title, id));
    if (value != null) node.value = value;
    return node;
}
function budget(value) {
    const node = el('input');
    node.type = 'number';
    node.min = '0';
    node.max = '1000000000';
    node.placeholder = 'No limit';
    node.value = value ?? '';
    return node;
}
function dialog(title, confirm, submit, cancel = 'Cancel') {
    const d = get('lab-dialog');
    const form = el('form');
    const name = el('h2', '', title);
    name.id = 'lab-title';
    const body = el('div', 'lab-body');
    const error = el('p', 'error');
    error.setAttribute('role', 'alert');
    const accept = el('button', 'primary', confirm);
    const close = button(cancel, () => d.close());
    close.type = 'button';
    const actions = el('div', 'actions');
    actions.append(close, accept);
    form.append(name, body, error, actions);
    form.onsubmit = async (e) => {
        e.preventDefault();
        if (accept.disabled) return;
        error.textContent = '';
        try {
            const result = submit();
            if (result?.then) {
                form.inert = true;
                d.oncancel = (e) => e.preventDefault();
                if ((await result) !== false) d.close();
            } else if (result !== false) d.close();
        } catch (err) {
            error.textContent = err.message;
            error.scrollIntoView({ block: 'nearest' });
        } finally {
            form.inert = false;
            d.oncancel = null;
        }
    };
    d.replaceChildren(form);
    d.onclose = () => {
        d.replaceChildren();
        d.onclose = null;
    };
    return { body, accept, actions, close, error, form, open: () => d.showModal() };
}

function diffs(container, comparison, previous = 'Baseline', now = 'Current') {
    for (const item of comparison.changes.slice(0, 8)) {
        const line = el('div', 'case-diff');
        line.append(
            el('code', '', item.path),
            el('small', '', previous),
            difference(item.expected),
            el('small', '', now),
            difference(item.actual),
        );
        container.append(line);
    }
    if (comparison.total > 8) container.append(hint('Showing 8 of ' + comparison.total + ' differences.'));
}
function fold(title, comparison, open = false, previous, now) {
    const block = el('details', 'lab-diff');
    block.open = open;
    block.append(el('summary', '', title + ' · ' + comparison.total));
    diffs(block, comparison, previous, now);
    return block;
}
function metrics(pairs) {
    const stats = el('div', 'lab-stats');
    for (const [title, number, detail] of pairs) {
        const stat = el('div');
        stat.append(el('small', '', title), el('strong', '', number), el('small', '', detail));
        stats.append(stat);
    }
    return stats;
}
export { row, hint, field, selection, budget, dialog, fold, metrics };
