import { get, el, key, button, duration } from './common';
import { data, difference } from './values';
import { snapshot, compareRuns, evaluateCase, report, finalRanking, coverage } from './experiments.cjs';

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
    form.onsubmit = (e) => {
        e.preventDefault();
        try {
            if (submit() !== false) d.close();
        } catch (err) {
            error.textContent = err.message;
        }
    };
    d.replaceChildren(form);
    d.onclose = () => {
        d.replaceChildren();
        d.onclose = null;
    };
    return { body, accept, open: () => d.showModal() };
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
const count = (n) => (n == null ? '—' : n.toLocaleString());
const signed = (n) => (n === 0 ? 'Same' : (n > 0 ? '+' : '−') + count(Math.abs(n)));

export class Lab {
    constructor(state, actions, execute, restore) {
        this.s = state;
        this.actions = actions;
        this.execute = execute;
        this.restore = restore;
        this.reset();
    }
    reset() {
        this.library = [];
        this.baseline = this.current = this.diff = this.batch = null;
        this.mode = 'suite';
    }
    get target() {
        return key(this.s.graph) || this.s.target;
    }
    get cases() {
        return this.library.filter((c) => c.target === this.target);
    }
    get pinned() {
        return this.baseline?.target === this.target;
    }
    get ready() {
        return this.current && this.current.target === this.target && !this.s.busy && !this.batch;
    }
    get changes() {
        return this.mode === 'compare' && this.ready ? this.diff?.changed : null;
    }
    show(mode) {
        this.mode = mode;
        this.actions.tab('tests');
    }
    pin() {
        this.baseline = this.current;
        this.diff = null;
        this.show('compare');
    }
    traceActions(out) {
        if (!this.ready) return;
        const buttons = row(button('Save case', () => this.edit()));
        if (this.baseline !== this.current) buttons.prepend(button('Pin baseline', () => this.pin()));
        if (this.diff) buttons.prepend(button('Compare runs', () => this.show('compare'), 'primary'));
        out.append(buttons);
    }
    edit(existing) {
        const run = existing || this.s.test?.request;
        if (!run) return;
        const target = run.target;
        const name = el('input');
        name.required = true;
        name.maxLength = 70;
        name.value = existing?.name || 'Case ' + (this.cases.length + 1);
        const ms = budget(existing?.maxMs);
        const tokens = budget(existing?.maxTokens);
        const names = new Set(
            [
                ...(this.s.graph?.nodes || [])
                    .filter((n) => !['input', 'output'].includes(n.kind))
                    .map((n) => n.id),
                ...(this.current?.visits || []).map((v) => v.name),
                existing?.must,
                existing?.avoid,
            ].filter(Boolean),
        );
        const options = [['', 'Any'], ...Array.from(names, (n) => [n, n])];
        const must = selection(options, existing?.must);
        const avoid = selection([['', 'None'], ...options.slice(1)], existing?.avoid);
        const output = selection([
            ...(run.expectation
                ? [['expected', run.expectation.subset ? 'Keep selected fields' : 'Keep exact expectation']]
                : []),
            ...(!existing ? [['actual', 'Match this output exactly']] : []),
            ['ignore', 'Check completion and rules only'],
        ]);
        const ranking = finalRanking(this.current);
        const ids = [
            ...new Set([existing?.document, ...(ranking?.items.map((d) => d.key) || [])].filter(Boolean)),
        ];
        const ref = selection([['', 'No check'], ...ids.map((id) => [id, id])], existing?.document);
        const k = budget(existing?.k ?? 2);
        k.min = 1;
        k.max = 1000;
        ref.onchange = () => {
            k.disabled = !ref.value;
            k.required = !!ref.value;
        };
        ref.onchange();
        const captured = this.current?.output;
        const modal = dialog(
            existing ? 'Edit checks' : 'Save a test case',
            existing ? 'Update case' : 'Save',
            () => {
                if (this.target !== target || this.s.busy || this.batch)
                    throw Error('Target changed. Reopen this form.');
                if (!name.value.trim()) throw Error('Choose a case name.');
                if (this.cases.some((c) => c !== existing && c.name === name.value.trim()))
                    throw Error('Choose a unique case name.');
                if (must.value && must.value === avoid.value)
                    throw Error('Choose different required and forbidden visits.');
                if (!existing && this.library.length >= 20)
                    throw Error('Remove a case first. Each panel holds up to 20.');
                const record = {
                    name: name.value.trim(),
                    target,
                    input: run.input,
                    config: run.config,
                    schema: run.schema,
                    expectation:
                        output.value === 'expected'
                            ? run.expectation
                            : output.value === 'actual'
                              ? { value: captured, subset: false }
                              : null,
                    maxMs: ms.value === '' ? null : ms.valueAsNumber,
                    maxTokens: tokens.value === '' ? null : tokens.valueAsNumber,
                    document: ref.value,
                    k: ref.value ? k.valueAsNumber : null,
                    must: must.value,
                    avoid: avoid.value,
                };
                if (existing) this.library.splice(this.library.indexOf(existing), 1, record);
                else this.library.push(record);
                this.show('suite');
            },
        );
        const grid = el('div', 'lab-grid');
        grid.append(
            field('Must visit', must),
            field('Must avoid', avoid),
            field('Max duration · ms', ms),
            field('Max tokens', tokens),
        );
        if (ids.length) grid.append(field('Required document', ref), field('In final top K', k));
        modal.body.append(
            field('Case name', name),
            field('Output check', output),
            grid,
            hint(
                'Input and runnable config stay in this panel until cleared or closed. The suite compares captured values, including any masking or truncation.',
            ),
        );
        modal.open();
        name.select();
    }
    confirm(cases) {
        const list = el('ol');
        for (const c of cases) list.append(el('li', '', c.name));
        const modal = dialog(
            'Run ' + cases.length + (cases.length === 1 ? ' case' : ' cases') + ' · ' + this.target,
            'Start suite',
            () => {
                if (this.batch || this.s.busy || cases.some((c) => !this.cases.includes(c)))
                    throw Error('Review the current target before running.');
                for (const c of cases) c.result = null;
                this.batch = { cases, index: 0 };
                this.next();
            },
        );
        modal.body.append(
            list,
            el(
                'p',
                'caution',
                'Each case imports and runs saved Python code with its original input and config. Models and tools can incur charges or change data. Use a test environment.',
            ),
            hint(
                'Runs sequentially without profiling or interactive resumes. External services and configured threads may share state.',
            ),
        );
        modal.open();
    }
    next() {
        const c = this.batch.cases[this.batch.index];
        this.show('suite');
        this.execute(c);
    }
    finish() {
        const s = this.s;
        this.current = s.result && !s.error && !s.result.paused ? snapshot(s) : null;
        this.diff = compareRuns(this.baseline, this.current);
        const queue = this.batch;
        if (!queue) return;
        const c = queue.cases[queue.index];
        if (queue.stopped) c.result = { status: 'Stopped', reasons: ['Stopped by user'] };
        else if (s.error || !s.result || c.target !== s.target)
            c.result = { status: 'Error', reasons: ['Run failed. Inspect Trace for details.'] };
        else if (!this.current)
            c.result = { status: 'Incomplete', reasons: ['Run interrupted before completion'] };
        else c.result = evaluateCase(c, this.current);
        if (!queue.stopped && this.current && c.target === s.target && ++queue.index < queue.cases.length)
            this.next();
        else {
            this.batch = null;
            this.show('suite');
        }
    }
    rejected() {
        if (!this.batch) return;
        const { cases, index } = this.batch;
        cases[index].result = { status: 'Error', reasons: ['Could not start. Check the message above.'] };
        this.batch = null;
        this.show('suite');
    }
    share() {
        const text = el('textarea');
        text.readOnly = true;
        text.rows = 9;
        text.value = report(this.cases);
        text.setAttribute('aria-label', 'Markdown report');
        const status = hint(
            'Only numbered cases, outcomes and measurements are included. Review these metrics before sharing.',
        );
        status.setAttribute('role', 'status');
        const modal = dialog(
            'Metrics report',
            'Copy Markdown',
            () => {
                text.select();
                const fallback = () => {
                    status.textContent = 'Selection ready. Copy with Ctrl+C or ⌘C.';
                };
                if (!navigator.clipboard) fallback();
                else
                    navigator.clipboard.writeText(text.value).then(() => {
                        status.textContent = 'Copied to clipboard.';
                    }, fallback);
                return false;
            },
            'Close',
        );
        modal.body.append(status, text);
        modal.open();
    }
    render(out) {
        const options = el('div', 'lab-switch');
        for (const [id, name] of [
            ['suite', 'Cases · ' + this.cases.length],
            ['compare', 'Compare'],
        ]) {
            const control = button(name, () => this.show(id));
            control.setAttribute('aria-pressed', String(this.mode === id));
            options.append(control);
        }
        const heading = el('div', 'lab-head');
        heading.append(el('h2', '', 'Test Lab'), options);
        out.append(heading);
        if (this.batch || this.s.busy) {
            const q = this.batch;
            out.append(
                hint(
                    q
                        ? 'Running ' + (q.index + 1) + ' of ' + q.cases.length + ' · ' + q.cases[q.index].name
                        : 'Waiting for the current run…',
                ),
            );
            if (q) {
                const progress = el('progress');
                progress.max = q.cases.length;
                progress.value = q.index;
                out.append(progress);
            }
            return;
        }
        if (this.mode === 'compare') this.compare(out);
        else this.suite(out);
        const privacy = el('div', 'lab-bottom');
        privacy.append(hint('Local to this panel · ' + (this.target || 'Select a target')));
        if (this.library.length || this.baseline)
            privacy.append(
                button(
                    'Clear lab',
                    () => {
                        const modal = dialog('Clear Test Lab?', 'Clear lab', () => {
                            const current = this.current;
                            this.reset();
                            this.current = current;
                            this.actions.tab('tests');
                        });
                        modal.body.append(
                            hint(
                                'Removes all cases and the baseline across targets. Use Clear in Trace to erase the current run and editor drafts too.',
                            ),
                        );
                        modal.open();
                    },
                    'link',
                ),
            );
        out.append(privacy);
    }
    suite(out) {
        const cases = this.cases;
        if (!cases.length) {
            const intro = el('section', 'lab-welcome');
            intro.append(
                el('strong', '', 'Catch a regression before you ship'),
                hint(
                    'Run an agent, save the request and choose what must stay true. Check output fields, guard a route or set a latency budget.',
                ),
            );
            out.append(intro);
        } else {
            const done = cases.filter((c) => c.result);
            const passed = done.filter((c) => c.result.status === 'Pass').length;
            const elapsed = done.filter((c) => Number.isFinite(c.result.ms)).map((c) => c.result.ms);
            out.append(
                metrics([
                    ['Passed', passed + ' / ' + cases.length, 'saved cases'],
                    ['Review', done.length - passed, 'need attention'],
                    ['Slowest', elapsed.length ? duration(Math.max(...elapsed)) : '—', 'measured run'],
                ]),
            );
        }
        const reach = coverage(this.s.graph, cases);
        if (reach) {
            const section = el('details', 'lab-coverage');
            const total = el('summary', '', reach.visited + ' / ' + reach.total + ' nodes visited');
            const meter = el('progress');
            meter.value = reach.visited;
            meter.max = reach.total;
            total.append(meter);
            section.append(
                total,
                hint(
                    reach.missing.length
                        ? 'No visit recorded in the latest results. Select a node to inspect it.'
                        : 'Every graph node had a recorded visit. Other branches may remain untested.',
                ),
            );
            for (const node of reach.missing)
                section.append(button(node.id, () => this.actions.locate(node.id), 'link'));
            out.append(section);
        }
        const controls = row();
        if (cases.length) controls.append(button('Run suite', () => this.confirm(cases), 'primary', 'run'));
        if (this.ready) controls.append(button('Save case', () => this.edit()));
        else if (!cases.length)
            controls.append(button('Run agent', () => this.actions.configure('run'), 'primary', 'run'));
        if (cases.some((c) => c.result)) controls.append(button('Report', () => this.share(), 'link'));
        out.append(controls);
        for (const c of cases) {
            const card = el('section', 'lab-case');
            const r = c.result;
            const head = el('div', 'lab-head');
            head.append(
                el('strong', '', c.name),
                el('span', 'lab-status ' + (r?.status || ''), r?.status || 'Unrun'),
            );
            card.append(head);
            const rules = [
                c.expectation ? (c.expectation.subset ? 'Selected fields' : 'Exact output') : 'Completion',
                c.document ? 'Top ' + c.k + ' · ' + c.document : '',
                c.must ? 'Visit ' + c.must : '',
                c.avoid ? 'Avoid ' + c.avoid : '',
                c.maxMs != null ? '≤ ' + c.maxMs + ' ms' : '',
                c.maxTokens != null ? '≤ ' + c.maxTokens + ' tokens' : '',
            ];
            card.append(hint(rules.filter(Boolean).join(' · ')));
            if (r) {
                if (r.ms != null)
                    card.append(
                        el(
                            'small',
                            'lab-time',
                            duration(r.ms) + ' · ' + count(r.tokens) + ' tokens · ' + r.visits + ' visits',
                        ),
                    );
                for (const reason of r.reasons) card.append(el('p', 'lab-reason', reason));
                if (r.output?.total)
                    card.append(fold('Output differences', r.output, false, 'Expected', 'Actual'));
                if ('actual' in r) card.append(data('Captured output', r.actual));
            }
            const links = row(
                button('Run', () => this.confirm([c]), 'link', 'run'),
                button('Open input', () => this.restore(c), 'link'),
                button('Edit checks', () => this.edit(c), 'link'),
                button(
                    'Remove',
                    () => {
                        this.library.splice(this.library.indexOf(c), 1);
                        this.show('suite');
                    },
                    'link',
                ),
            );
            card.append(links);
            out.append(card);
        }
    }
    compare(out) {
        const a = this.baseline,
            b = this.current,
            d = this.diff;
        if (!this.pinned || !this.ready || !d) {
            const intro = el('section', 'lab-welcome');
            intro.append(
                el('strong', '', this.pinned ? 'Baseline pinned' : 'Spot the first change'),
                hint(
                    this.pinned
                        ? 'Run this target again after changing the input or saving the code. Review route changes and output fields here.'
                        : 'Pin a completed run. Compare its steps, model calls, retrieval stages and final answer with your next run.',
                ),
            );
            if (this.pinned) intro.append(data('Baseline input', a.input), data('Baseline output', a.output));
            out.append(intro);
            if (!this.pinned && this.ready)
                out.append(button(a ? 'Replace baseline' : 'Pin baseline', () => this.pin(), 'primary'));
            else out.append(button('Run again', () => this.actions.configure('run'), 'primary', 'run'));
            return;
        }
        const banner = el('section', 'lab-welcome');
        banner.append(
            el(
                'small',
                '',
                d.input.total
                    ? 'Input changed · ' + d.input.total + (d.input.total === 1 ? ' field' : ' fields')
                    : 'Same captured input',
            ),
        );
        const first = d.first;
        banner.append(
            el(
                'strong',
                '',
                first === -1
                    ? b.visits.length
                        ? 'Same observed route'
                        : 'No recorded visits'
                    : 'Route split at visit ' + (first + 1),
            ),
        );
        if (first !== -1)
            banner.append(
                el('code', '', (a.visits[first]?.name || 'End') + ' → ' + (b.visits[first]?.name || 'End')),
            );
        out.append(
            banner,
            metrics([
                [
                    'Duration',
                    duration(b.ms),
                    Number.isFinite(b.ms - a.ms)
                        ? signed(Math.round((b.ms - a.ms) * 100) / 100) + ' ms'
                        : '—',
                ],
                ['Model calls', b.models.length, signed(b.models.length - a.models.length)],
                [
                    'Tokens',
                    count(b.tokens),
                    b.tokens == null || a.tokens == null ? 'No comparison' : signed(b.tokens - a.tokens),
                ],
            ]),
        );
        out.append(
            row(
                button('New baseline', () => this.pin(), 'link'),
                button('Run again', () => this.actions.configure('run'), 'link', 'run'),
            ),
        );
        const visitHead = el('div', 'lab-head');
        visitHead.append(el('strong', '', 'Visits'), el('small', '', 'Baseline → Current'));
        out.append(visitHead);
        for (const v of d.rows.slice(0, 100)) {
            const line = el('div', 'lab-visit');
            const jump = button('', () => this.actions.call(v.call));
            jump.disabled = !v.call;
            jump.title = v.call ? 'Open current call in Trace' : 'Only visited in baseline';
            jump.append(
                el('span', '', v.name + ' · ' + v.index),
                el('small', v.status === 'Same' ? '' : 'lab-reason', v.status),
                el(
                    'small',
                    '',
                    (v.old ? duration(v.old.call.duration) : '—') +
                        ' → ' +
                        (v.call ? duration(v.call.duration) : '—'),
                ),
            );
            line.append(jump);
            if (v.delta?.total) line.append(fold('Changed fields', v.delta));
            if (v.inputs?.total) line.append(fold('Visit inputs', v.inputs));
            out.append(line);
        }
        if (d.rows.length > 100) out.append(hint('Showing the first 100 visits.'));
        for (const [label, changes] of [
            ['Final output', d.output],
            ['Input', d.input],
            ['Models', d.models],
            ['Model inputs', d.prompts],
            ['Tools', d.tools],
            ['Document stages', d.stages],
        ]) {
            if (changes.total) out.append(fold(label, changes, label === 'Final output'));
            else if (label === 'Final output') out.append(hint('Final output matches the baseline.'));
        }
        out.append(data('Baseline output', a.output), data('Current output', b.output));
    }
}
