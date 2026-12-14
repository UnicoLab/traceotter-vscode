import { el, button, key, duration } from './common';
import { data } from './values';
import { dialog, row, hint, field, selection, fold, metrics } from './labControls';
import { parseDataset, encodeDataset, summarize, compareSuite, MAX_CASES } from './dataset.cjs';
import sample from '../examples/support.traceotter.yaml';

export function datasetEditor(lab, source, format = 'yaml') {
    const set = lab.dataset;
    const target = lab.target;
    const current = lab.cases;
    const editor = el('textarea', 'dataset-editor');
    editor.rows = 16;
    editor.spellcheck = false;
    const style = selection(
        [
            ['yaml', 'YAML'],
            ['json', 'JSON'],
        ],
        format,
    );
    style.setAttribute('aria-label', 'Dataset format');
    const info = hint('');
    info.classList.add('dataset-feedback');
    info.setAttribute('role', 'status');
    const include = el('input');
    include.type = 'checkbox';
    const keep = el('input');
    keep.type = 'checkbox';
    keep.checked = true;
    const render = () => encodeDataset(set.name, current, include.checked ? set.pin : null, style.value);
    editor.value = source ?? render();
    const update = () => {
        try {
            const value = parseDataset(editor.value, target);
            const checks = value.cases.filter((c) => c.expectation || c.contains).length;
            info.textContent =
                value.cases.length +
                ' cases · ' +
                checks +
                ' answer checks' +
                (value.baseline ? ' · Includes baseline results' : '');
            info.classList.remove('error');
            return value;
        } catch (e) {
            info.textContent = e.message;
            info.classList.add('error');
            return null;
        }
    };
    const modal = dialog('Review dataset', 'Apply to panel', () => {
        const doc = update();
        if (!doc) return false;
        if (lab.s.busy || lab.batch || lab.target !== target)
            throw Error('Target changed. Reopen this form.');
        const others = lab.library.filter((c) => c.target !== target);
        if (others.length + doc.cases.length > MAX_CASES)
            throw Error('Clear other cases before loading this many rows.');
        // Replace atomically only after the whole document has passed validation.
        lab.library = [...others, ...doc.cases];
        set.pin = doc.baseline || (keep.checked ? set.pin : null);
        if (!keep.checked) {
            set.history = [];
            set.counter = 0;
        }
        set.name = doc.name;
        set.latest = null;
        set.filter = 'all';
        set.message = '';
        lab.show('suite');
    });
    const save = button('Save file…', () => {
        const parsed = update();
        if (!parsed) return;
        if (lab.target !== target) return;
        // The entire payload to be saved is visible here. No hidden runtime config.
        const text =
            style.value === 'json'
                ? encodeDataset(parsed.name, parsed.cases, parsed.baseline, 'json')
                : editor.value;
        if (text !== editor.value) {
            editor.value = text;
            update();
        }
        lab.file({ action: 'save', target, text, format: style.value });
    });
    save.type = 'button';
    const tools = row(style, save);
    if (set.pin && source === undefined) {
        include.onchange = () => {
            const doc = update();
            if (!doc) {
                include.checked = !include.checked;
                return;
            }
            editor.value = encodeDataset(doc.name, doc.cases, include.checked ? set.pin : null, style.value);
            update();
        };
        tools.append(field('Include pinned results and answers', include));
    }
    const edited = () => {
        update();
    };
    editor.oninput = edited;
    style.onchange = () => {
        const doc = update();
        if (!doc) {
            style.value = format;
            return;
        }
        format = style.value;
        editor.value = encodeDataset(doc.name, doc.cases, doc.baseline, format);
        update();
    };
    modal.body.append(
        hint(
            'Review inputs, expected answers and notes before saving. Save file writes a local copy. Apply replaces this target’s cases without running them and resets their config.',
        ),
        tools,
        field('Dataset contents', editor),
        info,
    );
    if (set.pin || set.history.length)
        modal.body.append(field('Keep current history and pin unless the file provides a baseline', keep));
    modal.open();
    update();
}

export function reviewAnswer(lab, c) {
    const value = c.result.actual;
    const note = el('textarea');
    note.rows = 2;
    note.maxLength = 2000;
    note.value = c.notes || '';
    const accept = el('input');
    accept.type = 'checkbox';
    const modal = dialog('Review answer · ' + c.name, 'Apply review', () => {
        if (!lab.cases.includes(c) || lab.batch || lab.s.busy) throw Error('The active cases changed.');
        c.notes = note.value.trim();
        if (accept.checked) {
            c.expectation = { value, subset: false };
            c.result = null;
            lab.dataset.latest = null;
        }
        lab.show('suite');
    });
    modal.body.append(
        data('Input', c.input),
        ...(c.expectation ? [data('Expected', c.expectation.value)] : []),
        data('Received', value, true),
        field('Reviewer notes', note),
        field('Replace the expected output with this exact answer', accept),
        hint(
            'Approving a new answer resets its verdict. Run the case again and save the reviewed dataset to keep your changes.',
        ),
    );
    modal.open();
}
function historyChart(set) {
    const section = el('section', 'dataset-history');
    section.append(el('strong', '', 'Recent full suites'));
    for (const entry of set.history) {
        const line = el('div', 'dataset-history-row');
        const meter = el('progress');
        meter.max = entry.total;
        meter.value = entry.passed;
        meter.setAttribute('aria-label', entry.name + ' pass rate');
        line.append(
            el('span', '', entry.name),
            meter,
            el('small', '', entry.rate + '% · ' + (entry.ms == null ? '—' : duration(entry.ms))),
        );
        section.append(line);
    }
    return section;
}
function comparison(out, pin, current) {
    const delta = compareSuite(pin, current);
    const a = summarize(pin),
        b = summarize(current);
    const summary = el('section', 'lab-welcome');
    summary.append(
        el('small', '', a.name + ' → ' + b.name),
        el('strong', '', a.rate + '% → ' + b.rate + '% passed'),
        hint(
            a.passed +
                '/' +
                a.total +
                ' → ' +
                b.passed +
                '/' +
                b.total +
                ' cases · mean ' +
                (a.ms == null ? '—' : duration(a.ms)) +
                ' → ' +
                (b.ms == null ? '—' : duration(b.ms)),
        ),
    );
    out.append(
        summary,
        metrics([
            ['Regressed', delta.regressions, 'pass → fail'],
            ['Fixed', delta.fixes, 'fail → pass'],
            ['Changed', delta.changed, 'outputs'],
        ]),
    );
    for (const item of delta.rows) {
        if (item.status === 'Stable' && !item.diff?.total) continue;
        const box = el('div', 'dataset-change');
        box.append(
            el('strong', '', item.id),
            el(
                'small',
                'lab-status ' +
                    (item.status === 'Regressed' ? 'Fail' : item.status === 'Fixed' ? 'Pass' : ''),
                item.status === 'Stable' ? 'Output changed' : item.status,
            ),
        );
        if (item.previous)
            box.append(
                hint(
                    item.previous.status +
                        ' → ' +
                        item.current.status +
                        ' · ' +
                        duration(item.previous.ms) +
                        ' → ' +
                        duration(item.current.ms),
                ),
            );
        if (item.diff?.total) box.append(fold('Answer changes', item.diff, false, a.name, b.name));
        out.append(box);
    }
    if (delta.removed.length) out.append(hint('Only in baseline · ' + delta.removed.join(', ')));
}
export function datasetView(lab, out) {
    const set = lab.dataset;
    const target = lab.target;
    if (!target || !key(lab.s.graph)) {
        out.append(hint('Select a runnable target before loading cases.'));
        return;
    }
    const heading = el('div', 'lab-welcome');
    heading.append(
        el('strong', '', lab.cases.length ? set.name : 'Start with real questions'),
        hint(
            lab.cases.length
                ? lab.cases.length + ' cases · ' + target
                : 'Open a YAML or JSON file, paste a dataset or try the offline Support workflow example.',
        ),
    );
    if (set.message) heading.append(hint(set.message));
    out.append(heading);
    const files = row(
        button('Open file…', () => lab.file({ action: 'open', target })),
        button(lab.cases.length ? 'Edit / export' : 'Paste data', () =>
            datasetEditor(lab, lab.cases.length ? undefined : ''),
        ),
    );
    out.append(files);
    if (!lab.cases.length) {
        out.append(
            button('Try support dataset', () => datasetEditor(lab, sample), 'primary'),
            hint(
                'Files contain data only. Review cases here, then explicitly start a run. Project code and tools may have side effects.',
            ),
        );
        return;
    }
    const controls = row(button('Run suite', () => lab.confirm(lab.cases), 'primary', 'run'));
    if (set.latest && set.latest !== set.pin)
        controls.append(
            button(
                set.pin ? 'Replace suite baseline' : 'Pin suite baseline',
                () => {
                    if (set.pin) {
                        const modal = dialog('Replace suite baseline?', 'Replace', () => {
                            set.pin = set.latest;
                            lab.show('dataset');
                        });
                        modal.body.append(
                            hint(
                                'Use ' +
                                    set.latest.name +
                                    ' as the new reference for this panel. Saved files will stay unchanged.',
                            ),
                        );
                        modal.open();
                    } else {
                        set.pin = set.latest;
                        lab.show('dataset');
                    }
                },
                'link',
            ),
        );
    out.append(controls);
    if (set.pin && set.latest && set.pin !== set.latest) comparison(out, set.pin, set.latest);
    else if (set.pin)
        out.append(
            hint(
                'Pinned · ' +
                    set.pin.name +
                    ' · ' +
                    summarize(set.pin).rate +
                    '% passed. Run the full suite after a change to compare by case ID.',
            ),
        );
    else out.append(hint('Finish a full suite, pin its results and try a new prompt or config.'));
    if (set.history.length) out.append(historyChart(set));
    out.append(
        hint(
            'YAML and JSON exports omit runnable config. Include pinned answers only when appropriate for the destination.',
        ),
    );
}
