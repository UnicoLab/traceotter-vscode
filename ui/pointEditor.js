import { el, button, pretty } from './common';
import { editor } from './editor';
import { sample } from './model.cjs';
import { field as shape, seed } from './schema.cjs';
import { MAX_CASES, encodeCase, parseDataset } from './dataset.cjs';
import { duplicateInput, nextId, inputIssue } from './points.cjs';
import { finalRanking } from './experiments.cjs';
import { dialog, field, hint, selection, budget } from './labControls';
import { storage } from './projectData';

function input(value = '', placeholder = '', max = 128) {
    const node = el('input');
    node.value = value;
    node.placeholder = placeholder;
    node.maxLength = max;
    return node;
}
function typed(id, name, schema, value, partial, alert) {
    const root = el('section', 'editor');
    const raw = el('textarea');
    raw.rows = 5;
    raw.spellcheck = false;
    raw.setAttribute('aria-label', name + ' JSON');
    const options = {
        raw,
        root,
        name,
        partial,
        error: (e) => {
            alert.textContent = e.message;
        },
    };
    const control = editor(id, schema, pretty(value), null, options);
    return { root, control };
}
function options(lab, source) {
    const nodes = new Set(
        [
            ...(lab.s.graph?.nodes || [])
                .filter((n) => !['input', 'output'].includes(n.kind))
                .map((n) => n.id),
            ...(lab.current?.visits || []).map((v) => v.name),
            source?.must,
            source?.avoid,
        ].filter(Boolean),
    );
    return [...nodes].map((id) => [id, id]);
}

export function pointEditor(lab, { existing, copy, trace = false } = {}) {
    const set = lab.dataset;
    const target = lab.target;
    const graph = lab.s.graph;
    const source = existing || copy;
    const examples = lab.cases;
    const fromTrace = trace ? lab.current : null;
    const traceRequest = trace ? lab.s.test?.request : null;
    let step = 0;
    let record;
    const modal = dialog(
        existing ? 'Edit data point' : copy ? 'Duplicate data point' : 'Create data point',
        'Next · Expected output',
        submit,
    );
    modal.form.noValidate = true;
    const steps = el('ol', 'point-steps');
    const pages = ['Input', 'Expected output', 'Storage'].map((name, i) => {
        const item = el('li');
        item.append(el('span', '', i + 1), name);
        steps.append(item);
        return el('section', 'point-page');
    });
    const [request, output, save] = pages;
    const back = button('Back', () => go(step - 1), 'link');
    modal.actions.prepend(back);
    const more = el('input');
    more.type = 'checkbox';
    const again = field('Add another after saving', more);
    again.className = 'point-again';
    modal.actions.prepend(again);
    modal.body.append(steps, ...pages);

    const name = input(
        existing?.name || (copy ? copy.name.slice(0, 116) + ' variation' : ''),
        'e.g. Explain the return deadline',
    );
    const id = input(existing?.id || '', 'Generated from the name', 80);
    let custom = !!existing;
    id.disabled = !!existing;
    id.oninput = () => {
        custom = !!id.value.trim();
    };
    name.oninput = () => {
        if (!custom) id.value = nextId(name.value, examples);
    };
    if (copy) name.oninput();
    const names = el('div', 'lab-grid');
    names.append(field('Data point name', name), field('Case ID', id));
    const inputSchema = graph?.inputs;
    const initial = source ? source.input : traceRequest ? traceRequest.input : JSON.parse(sample(graph));
    const unknown = shape(inputSchema).type === 'json';
    const kind = selection(
        [
            ['fields', 'Structured input'],
            ['text', 'Plain text'],
        ],
        typeof initial === 'string' ? 'text' : 'fields',
    );
    const requestFields = typed('point-input', 'Input', inputSchema, initial, false, modal.error);
    const plain = el('textarea');
    plain.rows = 3;
    plain.value = typeof initial === 'string' ? initial : '';
    const plainLabel = field('Input text', plain);
    kind.onchange = () => {
        requestFields.root.hidden = unknown && kind.value === 'text';
        plainLabel.hidden = !requestFields.root.hidden;
    };
    kind.onchange();
    request.append(
        hint('What would a user ask? Keep the case ID stable to compare answers across runs.'),
        names,
    );
    if (unknown) request.append(field('Input type', kind));
    request.append(requestFields.root, plainLabel);
    if (traceRequest)
        request.append(
            hint('Started from your last run. Review the original input for private values before saving.'),
        );
    else
        request.append(
            hint(
                'Fields follow the detected input type. Switch to JSON for other shapes. This step does not run Python.',
            ),
        );

    const outputSchema = graph?.outputs;
    const expected = source?.expectation || traceRequest?.expectation;
    const outType = shape(outputSchema).type;
    const result = expected
        ? expected.value
        : fromTrace
          ? fromTrace.output
          : (seed(outputSchema) ?? (['number', 'integer'].includes(outType) ? 0 : {}));
    const match = selection(
        [
            ['subset', 'Match selected fields'],
            ['exact', 'Match the entire response'],
            ['phrase', 'Look for a phrase'],
            ['none', 'Check behavior or completion only'],
        ],
        expected
            ? expected.subset
                ? 'subset'
                : 'exact'
            : source
              ? source.contains
                  ? 'phrase'
                  : 'none'
              : fromTrace
                ? 'exact'
                : outType === 'object'
                  ? 'subset'
                  : outType === 'json'
                    ? 'phrase'
                    : 'exact',
    );
    const expectedFields = typed(
        'point-expected',
        'Expected output',
        outputSchema,
        result,
        true,
        modal.error,
    );
    const phrase = input(source?.contains || '', 'e.g. 30 days', 512);
    const fields = Object.entries(outputSchema?.properties || {})
        .filter(([, v]) => shape(v).type === 'string')
        .map(([k]) => k);
    const answer = input(
        source?.field ||
            (!source
                ? fields.find((k) => ['answer', 'reply', 'response', 'text', 'output'].includes(k)) || ''
                : ''),
        'Blank for a string output',
        512,
    );
    const choices = el('datalist');
    choices.id = 'point-answers';
    for (const k of fields) choices.append(new Option(k, k));
    answer.setAttribute('list', choices.id);
    const phrases = el('div', 'lab-grid');
    phrases.append(field('Answer contains', phrase), field('Output field', answer), choices);
    const description = hint('');
    const helper = el('details', 'extra-phrase');
    helper.append(el('summary', '', 'Also check a phrase'));
    const ruleFields = el('div');
    match.onchange = () => {
        const m = match.value;
        expectedFields.root.hidden = !['subset', 'exact'].includes(m);
        helper.hidden = expectedFields.root.hidden;
        if (m === 'phrase') ruleFields.append(phrases);
        else helper.append(phrases);
        description.textContent = {
            subset: 'Add just the fields that must stay true. Extra response fields are ignored.',
            exact: 'Check every returned field and array position. This works best for deterministic answers.',
            phrase: 'Choose the text the answer must include. The match is case-sensitive.',
            none: 'A completed run passes unless it breaks a rule below.',
        }[m];
    };
    match.onchange();
    if (source?.contains) helper.open = true;
    const nodes = options(lab, source);
    const must = selection([['', 'Any visit'], ...nodes], source?.must);
    const avoid = selection([['', 'None'], ...nodes], source?.avoid);
    const doc = input(source?.document || '', 'e.g. returns:1', 512);
    const docs = el('datalist');
    docs.id = 'point-docs';
    for (const item of finalRanking(lab.current)?.items || [])
        if (item.key) docs.append(new Option(item.key, item.key));
    doc.setAttribute('list', docs.id);
    const k = budget(source?.k ?? 2);
    k.min = 1;
    k.max = 1000;
    doc.oninput = () => {
        k.disabled = !doc.value.trim();
    };
    doc.oninput();
    const ms = budget(source?.maxMs),
        tokens = budget(source?.maxTokens);
    const rules = el('details', 'point-rules');
    const grid = el('div', 'lab-grid');
    grid.append(
        field('Must visit', must),
        field('Must avoid', avoid),
        field('Required document', doc),
        field('In final top K', k),
        field('Max duration · ms', ms),
        field('Max tokens', tokens),
        docs,
    );
    rules.append(el('summary', '', 'Routes, retrieval and budgets'), grid);
    rules.open = !!(
        source?.must ||
        source?.avoid ||
        source?.document ||
        source?.maxMs != null ||
        source?.maxTokens != null
    );
    const notes = el('textarea');
    notes.rows = 2;
    notes.maxLength = 2000;
    notes.value = source?.notes || '';
    notes.placeholder = 'What would make this answer useful to a reviewer?';
    output.append(
        field('Success criterion', match),
        description,
        expectedFields.root,
        ruleFields,
        helper,
        rules,
        field('Reviewer notes', notes),
    );

    const warning = hint('');
    warning.classList.add('point-warning');
    const summary = el('div', 'point-summary');
    const entries = () =>
        existing ? examples.map((c) => (c === existing ? record : c)) : [...examples, record];
    const dest = storage(lab, entries, true);
    const updateButton = () => {
        if (step === 2)
            modal.accept.textContent =
                dest.format.value === 'memory'
                    ? 'Keep in panel'
                    : existing
                      ? 'Save changes'
                      : 'Save data point';
    };
    dest.format.addEventListener('change', updateButton);
    save.append(summary, warning, dest.box);
    function go(next) {
        step = next;
        modal.error.textContent = '';
        pages.forEach((p, i) => {
            p.hidden = i !== step;
            const li = steps.children[i];
            li.classList.toggle('complete', i < step);
            if (i === step) li.setAttribute('aria-current', 'step');
            else li.removeAttribute('aria-current');
        });
        back.hidden = step === 0;
        again.hidden = step !== 2;
        modal.accept.textContent = step === 0 ? 'Next · Expected output' : 'Next · Storage';
        updateButton();
        modal.form.closest('dialog').scrollTop = 0;
        if (step === 0) name.focus();
        if (step === 1) match.focus();
        if (step === 2) dest.refresh();
    }
    function submit() {
        if (target !== lab.target || lab.batch || lab.s.busy || set !== lab.dataset)
            throw Error('Target changed. Reopen this form.');
        if (step === 0) {
            if (!existing && lab.library.length >= MAX_CASES)
                throw Error('A panel holds up to ' + MAX_CASES + ' cases.');
            if (!name.value.trim()) {
                name.focus();
                throw Error('Choose a short name for this example.');
            }
            if (!id.value.trim()) id.value = nextId(name.value, examples);
            if (examples.some((c) => c !== existing && c.id === id.value.trim())) {
                id.focus();
                throw Error('Choose a unique case ID.');
            }
            const value = plainLabel.hidden ? requestFields.control.read() : plain.value;
            const issue = inputIssue(value, inputSchema);
            if (issue) throw Error(issue);
            record = {
                id: id.value.trim(),
                name: name.value.trim(),
                input: value,
                config: existing?.config || {},
                target,
            };
            go(1);
            return false;
        }
        if (step === 1) {
            const useText = match.value !== 'none' && (match.value === 'phrase' || helper.open);
            if (match.value === 'phrase' && !phrase.value.trim()) throw Error('Enter a phrase to check.');
            for (const b of [ms, tokens, k])
                if (!b.disabled && (!b.validity.valid || (b === k && !b.value)))
                    throw Error(
                        'Check ' + b.getAttribute('aria-label') + ' and enter a whole number in range.',
                    );
            const expectation = expectedFields.root.hidden
                ? null
                : { value: expectedFields.control.read(), subset: match.value === 'subset' };
            if (expectation) {
                if (
                    expectation.subset &&
                    (!expectation.value ||
                        typeof expectation.value !== 'object' ||
                        Array.isArray(expectation.value) ||
                        !Object.keys(expectation.value).length)
                )
                    throw Error('Add at least one expected field or choose another success criterion.');
                const issue = inputIssue(expectation.value, outputSchema, '$', expectation.subset);
                if (issue) throw Error(issue);
            }
            Object.assign(record, {
                expectation,
                notes: notes.value.trim(),
                contains: useText ? phrase.value : '',
                field: useText && phrase.value ? answer.value.trim() : '',
                must: must.value,
                avoid: avoid.value,
                document: doc.value.trim(),
                k: k.disabled ? null : k.valueAsNumber,
                maxMs: ms.value ? ms.valueAsNumber : null,
                maxTokens: tokens.value ? tokens.valueAsNumber : null,
            });
            const parsed = parseDataset(
                JSON.stringify({ version: 1, name: 'Point', cases: [encodeCase(record)] }),
                target,
            ).cases[0];
            record = { ...parsed, config: record.config };
            const duplicate = duplicateInput(record, examples);
            warning.hidden = !duplicate;
            if (duplicate)
                warning.textContent =
                    'This input is also used by ' +
                    duplicate.id +
                    '. Keep both for a deliberate comparison, or go back to change it.';
            summary.replaceChildren(
                el('strong', '', record.name),
                el('small', '', record.id + ' · ' + match.selectedOptions[0].textContent),
            );
            go(2);
            return false;
        }
        return dest.save().then(() => {
            if (existing) lab.library.splice(lab.library.indexOf(existing), 1, record);
            else lab.library.push(record);
            set.latest = null;
            set.filter = 'all';
            lab.show('suite');
            if (more.checked)
                modal.form
                    .closest('dialog')
                    .addEventListener('close', () => pointEditor(lab), { once: true });
        });
    }
    modal.form.oninput = (e) => {
        modal.error.textContent = '';
        e.target.removeAttribute('aria-invalid');
    };
    go(0);
    modal.open();
    name.focus();
}
