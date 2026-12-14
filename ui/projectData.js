import { el, button } from './common';
import { dialog, field, hint, selection } from './labControls';
import { encodeDataset, parseDataset } from './dataset.cjs';
import { slug, audit } from './points.cjs';

export const formats = [
    ['jsonl', 'JSONL · one case per line'],
    ['yaml', 'YAML · easy to review'],
    ['json', 'JSON · one document'],
];

export function storage(lab, cases, allowMemory) {
    const set = lab.dataset;
    const target = lab.target;
    const box = el('section', 'storage');
    const name = el('input');
    name.maxLength = 128;
    name.value = set.name;
    const stem = el('input');
    stem.maxLength = 64;
    stem.value = set.file?.name.split('.')[0] || slug(set.name);
    let custom = !!set.file;
    const format = selection(
        [...formats, ...(allowMemory ? [['memory', 'This panel only']] : [])],
        set.format || 'jsonl',
    );
    const grid = el('div', 'lab-grid');
    const fileLabel = field('Filename', stem);
    grid.append(field('Dataset name', name), field('Storage format', format), fileLabel);
    const destination = el('div', 'save-destination');
    const pin = el('input');
    pin.type = 'checkbox';
    pin.checked = !!set.includePin;
    const preview = el('details', 'storage-preview');
    const caption = el('summary');
    const text = el('pre', 'raw-json');
    preview.append(caption, text);
    const warning = hint('');
    const path = el('code');
    const mode = el('strong');
    destination.append(mode, path);
    box.append(grid, destination);
    if (set.pin) box.append(field('Include pinned answers and measurements', pin));
    box.append(warning, preview);
    function plan() {
        const inMemory = format.value === 'memory';
        const filename = stem.value.trim() + '.traceotter.' + format.value;
        const replace = !inMemory && set.file?.name === filename;
        const list = cases();
        const withPin = !!(pin.checked && set.pin);
        const content = encodeDataset(
            name.value.trim(),
            list,
            withPin ? set.pin : null,
            inMemory ? 'jsonl' : format.value,
        );
        return { inMemory, filename, replace, list, content, withPin };
    }
    function refresh() {
        const p = plan();
        fileLabel.hidden = p.inMemory;
        mode.textContent = p.inMemory ? 'Panel only' : p.replace ? 'Update dataset' : 'Create dataset';
        path.textContent = p.inMemory ? 'Cleared when this panel closes' : 'datasets/' + p.filename;
        caption.textContent =
            'Review ' +
            p.list.length +
            ' data point' +
            (p.list.length === 1 ? '' : 's') +
            (p.inMemory ? '' : ' · ' + format.value.toUpperCase());
        text.textContent = p.content;
        warning.textContent = p.inMemory
            ? 'Use Save dataset later to keep these examples.'
            : (p.replace
                  ? 'This rewrites the linked file from the cases below. Comments and custom formatting are lost. '
                  : 'The datasets folder is created on save. ') +
              'Review inputs, answers and notes before sharing. Runnable config stays out of the file.';
        if (p.replace && set.includePin && !p.withPin)
            warning.textContent += ' The previously saved baseline will be removed.';
        return p;
    }
    name.oninput = () => {
        if (!custom) stem.value = slug(name.value);
        refresh();
    };
    stem.oninput = () => {
        custom = true;
        refresh();
    };
    format.onchange = pin.onchange = refresh;
    async function save() {
        if (lab.s.busy || lab.batch || lab.target !== target || set !== lab.dataset)
            throw Error('Target changed. Reopen this form.');
        const p = refresh();
        if (!name.value.trim()) throw Error('Give the dataset a name.');
        if (!p.inMemory && !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(stem.value.trim()))
            throw Error(
                'Start the filename with a letter or digit. Use lowercase letters, digits, underscores or hyphens.',
            );
        if (!p.inMemory) {
            parseDataset(p.content, target, format.value);
            const saved = await lab.request({
                action: 'store',
                name: p.filename,
                format: format.value,
                text: p.content,
                revision: p.replace ? set.file.revision : undefined,
            });
            if (saved.action !== 'stored') throw Error('The dataset could not be saved.');
            set.file = { name: saved.name, format: saved.format, revision: saved.revision };
            set.format = saved.format;
            set.includePin = p.withPin;
            set.message = 'Saved datasets/' + saved.name;
            set.dirty = false;
        } else {
            set.message = 'Data point added in this panel.';
            set.dirty = true;
        }
        set.name = name.value.trim();
    }
    return { box, refresh, save, format };
}

export function saveProject(lab) {
    const form = storage(lab, () => lab.cases, false);
    const modal = dialog('Save dataset', 'Save dataset', async () => {
        await form.save();
        lab.show('dataset');
    });
    modal.body.append(form.box);
    form.refresh();
    modal.open();
}

export async function browse(lab) {
    const target = lab.target;
    const set = lab.dataset;
    try {
        const { names } = await lab.request({ action: 'list' });
        if (lab.target !== target || lab.s.busy || lab.batch || document.querySelector('#lab-dialog[open]'))
            return;
        if (!names.length) {
            set.message = 'No project datasets yet. Create a data point or use Open file to import examples.';
            lab.show('dataset');
            return;
        }
        const file = selection(
            names.map((n) => [n, n]),
            set.file?.name,
        );
        if (!file.value) file.selectedIndex = 0;
        const modal = dialog('Project datasets', 'Review file', async () => {
            const opened = await lab.request({ action: 'read', name: file.value });
            modal.form
                .closest('dialog')
                .addEventListener('close', () => lab.fileResponse({ ...opened, target }), { once: true });
        });
        modal.body.append(
            field('File in datasets/', file),
            hint(
                'Review the contents before replacing the current cases. Opening a dataset never starts a run.',
            ),
        );
        modal.open();
    } catch (error) {
        set.message = error.message;
        lab.show('dataset');
    }
}
export function fileStatus(lab) {
    const set = lab.dataset;
    const status = el('div', 'dataset-status');
    if (set.file) {
        const open = button(
            'datasets/' + set.file.name,
            async () => {
                try {
                    await lab.request({ action: 'editFile', name: set.file.name });
                } catch (err) {
                    set.message = err.message;
                    lab.show('dataset');
                }
            },
            'link',
        );
        open.title = 'Open saved file in VS Code';
        status.append(open, el('small', '', set.dirty ? 'Panel has changes' : 'Linked file'));
    } else if (lab.cases.length)
        status.append(el('small', '', 'Panel only · Save dataset to keep your examples'));
    return status;
}
export function health(lab, out, edit) {
    const issues = audit(lab.cases, lab.s.graph?.inputs);
    if (!issues.length) return;
    const details = el('details', 'dataset-audit');
    details.append(
        el('summary', '', 'Dataset checks · ' + issues.length + ' suggestions'),
        hint(
            'Review duplicate inputs, completion-only cases and fields that differ from the current input type.',
        ),
    );
    for (const entry of issues) {
        const c = lab.cases.find((c) => c.id === entry.id);
        details.append(button(c.name + ' · ' + entry.reason, () => edit(c), 'link'));
    }
    out.append(details);
}
