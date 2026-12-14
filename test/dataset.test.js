'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { parseDataset, encodeDataset, captureSuite, compareSuite, summarize } = require('../ui/dataset.cjs');
const { evaluateCase, snapshot } = require('../ui/experiments.cjs');
const { datasetFile } = require('../src/datasets');
const source = (cases) => JSON.stringify({ version: 1, name: 'Customer examples', cases });
const doc = (rows) => parseDataset(source(rows), 'agent');
const sample = {
    id: 'one',
    input: { question: 'What happens next?' },
    checks: { field: 'reply', contains: 'next', document: 'guide', topK: 3 },
};
const result = (status, actual) => ({ status, ms: 23, tokens: 12, actual });

test('round trip the offline dataset through YAML, JSON and JSONL without runtime details', async () => {
    const sample = await fs.readFile('examples/support.traceotter.yaml', 'utf8');
    const { name, cases } = parseDataset(sample, 'agent');
    const base = structuredClone(cases);
    for (const c of cases) {
        c.config = { key: 'local data' };
        c.result = result('Pass', 'observed answer');
    }
    for (const format of ['yaml', 'json', 'jsonl']) {
        const text = encodeDataset(name, cases, null, format);
        assert.doesNotMatch(text, /local data|observed answer|target:|config:/);
        assert.deepEqual(parseDataset(text, 'agent').cases, base);
        const pin = captureSuite('first', cases);
        const exported = encodeDataset(name, cases, pin, format);
        assert.deepEqual(parseDataset(exported, 'agent').baseline, pin);
        assert.doesNotMatch(exported, /local data/);
    }
});
test('business rows accept nested, scalar and null examples, preserving ID and field semantics', () => {
    const rows = [
        sample,
        { id: 'two', input: 0, expected: false },
        { id: 'empty', input: null, expected: null },
        { id: 'list', input: [{ a: 1 }], expected: { total: 1 }, match: 'subset' },
    ];
    const dataset = doc(rows);
    assert.deepEqual(parseDataset(encodeDataset(dataset.name, dataset.cases), 'agent'), dataset);
    const c = dataset.cases[0];
    const run = snapshot({
        calls: [],
        result: { output: { reply: 'Read the next page' } },
        batches: [{ stage: 'rerank', total: 1, items: [{ id: 'guide', rank: 1 }] }],
    });
    assert.equal(evaluateCase(c, run).status, 'Pass');
    assert.equal(evaluateCase({ ...c, contains: 'missing' }, run).status, 'Fail');
    assert.equal(evaluateCase({ ...c, field: 'absent' }, run).status, 'Fail');
    assert.equal(evaluateCase({ contains: 'next' }, { ...run, output: 'next' }).status, 'Pass');
});
test('dataset validation rejects duplicates, unsupported directives, target overrides, broken checks and overflows', () => {
    for (const cases of [
        [],
        [sample, sample],
        [{ ...sample, input: undefined }],
        [{ ...sample, target: 'other' }],
        [{ ...sample, config: {} }],
        [{ ...sample, checks: { maxTokens: -1 } }],
        [{ ...sample, checks: { field: 'reply' } }],
        [{ ...sample, checks: { topK: 2 } }],
        [{ ...sample, match: 'subset', expected: {} }],
    ])
        assert.throws(() => doc(cases));
    for (const text of [
        'version: 1\nversion: 2',
        'cases: &x [*x]',
        'version: !!str 1',
        '---\n1\n---\n2',
        '[',
        'a'.repeat(2 * 1024 * 1024 + 1),
        '__proto__: {}',
        'cases: [!unknown demo]',
    ])
        assert.throws(() => parseDataset(text, 'agent'));
    const many = Array.from({ length: 200 }, (_, i) => ({ id: 'c' + i, input: i }));
    assert.equal(doc(many).cases.length, 200);
    assert.throws(() => doc([...many, sample]));
});
test('compare stable IDs independent of order with new, missing, uncertain and changed answers', () => {
    const set = (name, rows) =>
        captureSuite(
            name,
            rows.map(([id, status, output]) => ({ id, result: result(status, output) })),
        );
    const a = set('first', [
        ['a', 'Pass', 1],
        ['b', 'Fail', 2],
        ['c', 'Pass', 3],
        ['d', 'Pass', 4],
    ]);
    const b = set('next', [
        ['b', 'Pass', 2],
        ['a', 'Fail', 3],
        ['c', 'Incomplete', 3],
        ['e', 'Pass', 5],
    ]);
    const diff = compareSuite(a, b);
    assert.deepEqual(
        diff.rows.map((r) => r.status),
        ['Fixed', 'Regressed', 'Uncertain', 'New'],
    );
    assert.equal(diff.regressions, 1);
    assert.equal(diff.fixes, 1);
    assert.equal(diff.changed, 1);
    assert.deepEqual(diff.removed, ['d']);
    assert.equal(summarize(a).rate, 75);
    assert.equal(captureSuite('early', [sample]), null);
});
test('local project file picker round trip supports cancellation and protects unsaved documents', async (t) => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'otter-dataset-'));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const target = {
        path: path.join(dir, 'sample.yaml'),
        toString() {
            return this.path;
        },
    };
    const vscode = {
        Uri: { joinPath: path.join },
        window: {
            showSaveDialog: async (opts) => {
                assert.equal(path.dirname(opts.defaultUri), dir);
                return target;
            },
            showOpenDialog: async () => [target],
        },
        workspace: {
            textDocuments: [],
            fs: {
                writeFile: (u, b) => fs.writeFile(u.path, b),
                stat: (u) => fs.stat(u.path),
                readFile: (u) => fs.readFile(u.path),
            },
        },
    };
    const request = { action: 'save', format: 'yaml', text: encodeDataset('Example', doc([sample]).cases) };
    assert.equal((await datasetFile(vscode, dir, request)).name, 'sample.yaml');
    const loaded = await datasetFile(vscode, dir, { action: 'open' });
    assert.equal(loaded.text, request.text);
    assert.equal(parseDataset(loaded.text, 'agent').cases[0].id, 'one');
    vscode.workspace.textDocuments = [{ uri: target, isDirty: true }];
    await assert.rejects(datasetFile(vscode, dir, request), /Save or revert/);
    await assert.rejects(datasetFile(vscode, dir, { ...request, format: 'json' }), /extension/);
    await assert.rejects(
        datasetFile(vscode, dir, { ...request, text: 'a'.repeat(2 * 1024 * 1024 + 1) }),
        /2 MiB/,
    );
    vscode.window.showSaveDialog = async () => undefined;
    assert.equal(await datasetFile(vscode, dir, request), null);
    vscode.window.showOpenDialog = async () => undefined;
    assert.equal(await datasetFile(vscode, dir, { action: 'open' }), null);
});

test('JSONL supports ordinary input-output pairs, blank lines, escapes, and stable generated IDs', () => {
    const rows = [
        { input: { question: 'a\nb' }, output: false },
        { input: null, expected: 0 },
        { id: 'named', input: 'Café', output: ['yes', null] },
    ];
    const dataset = parseDataset(rows.map((r) => JSON.stringify(r)).join('\r\n\r\n'), 'agent');
    assert.deepEqual(
        dataset.cases.map((c) => c.id),
        ['case-1', 'case-2', 'named'],
    );
    assert.equal(dataset.cases[0].input.question, 'a\nb');
    assert.equal(dataset.cases[0].expectation.value, false);
    const lines = encodeDataset('Rows', dataset.cases, null, 'jsonl')
        .trimEnd()
        .split('\n')
        .map((l) => JSON.parse(l));
    assert.equal(lines.length, 3);
    assert.ok(lines.every((row) => Object.hasOwn(row, 'input')));
    assert.equal(lines[0]._traceotter.name, 'Rows');
    assert.equal(lines[1]._traceotter, undefined);
    assert.equal(parseDataset('{"input":"Hi","output":"Hello"}', 'agent').cases.length, 1);
});
test('JSONL rejects malformed rows and ambiguous data without accepting a prefix', () => {
    const first = '{"id":"one","input":1}\n';
    for (const bad of [
        '{"input":0,}',
        '{"input":0,"input":1}',
        'broken',
        'null',
        '[1]',
        '{}',
        '{"input":0,"expected":2,"output":1}',
    ])
        assert.throws(() => parseDataset(first + bad, 'agent'), /line 2/);
    for (const bad of [
        '{"id":"one","input":1}',
        '{"input":0,"_traceotter":{}}',
        '{"input":0,"config":{}}',
        '{"input":0,"target":"x"}',
    ])
        assert.throws(() => parseDataset(first + bad, 'agent'));
    assert.throws(() => parseDataset('{"version":1,"name":"x","cases":[]}', 'agent', 'jsonl'), /line 1/);
});
test('check input contracts, repeat IDs and inconsistent expectations', () => {
    const { audit, inputIssue, nextId, duplicateInput, slug } = require('../ui/points.cjs');
    const schema = {
        type: 'object',
        properties: { people: { type: 'array', items: { type: 'integer', minimum: 1 }, minItems: 1 } },
        required: ['people'],
    };
    assert.match(inputIssue({}, schema), /people is required/);
    assert.match(inputIssue({ people: [0] }, schema), /at least 1/);
    assert.equal(inputIssue({ people: [1] }, schema), '');
    assert.equal(inputIssue({}, schema, '$', true), '');
    assert.equal(slug('Café / review?'), 'cafe-review');
    assert.equal(nextId('One', [{ id: 'one' }, { id: 'one-2' }]), 'one-3');
    const cases = doc([
        { id: 'first', input: { a: 1, b: 2 } },
        { id: 'next', input: { b: 2, a: 1 }, expected: 'yes' },
    ]).cases;
    assert.equal(duplicateInput(cases[1], cases), cases[0]);
    assert.deepEqual(
        audit(cases).map((n) => n.id),
        ['first', 'next'],
    );
    assert.match(audit(cases)[1].reason, /different checks/);
});
test('managed project saves create the folder once, reject collisions and preserve external edits', async (t) => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'otter-project-'));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const file = (fsPath) => ({ fsPath, scheme: 'file', toString: () => fsPath });
    const vscode = { Uri: { file }, workspace: { textDocuments: [] } };
    const invoke = (req) => datasetFile(vscode, file(dir), req);
    assert.deepEqual((await invoke({ action: 'list' })).names, []);
    const folder = path.join(dir, 'datasets');
    await assert.rejects(fs.stat(folder), { code: 'ENOENT' });
    for (const format of ['jsonl', 'yaml', 'json']) {
        const name = 'team.traceotter.' + format;
        const text = encodeDataset('Team', doc([sample]).cases, null, format);
        const req = { action: 'store', name, format, text };
        const saved = await invoke(req);
        const read = await invoke({ action: 'read', name });
        assert.equal(read.revision, saved.revision);
        assert.equal(read.text, text);
        await assert.rejects(invoke(req), /already exists/);
        const update = { ...req, revision: read.revision, text: text.replace('Team', 'Team 2') };
        const dest = path.join(folder, name);
        vscode.workspace.textDocuments = [{ uri: file(dest), isDirty: true }];
        await assert.rejects(invoke(update), /Save or revert/);
        vscode.workspace.textDocuments = [];
        await invoke(update);
        assert.equal(await fs.readFile(dest, 'utf8'), update.text);
        await fs.writeFile(dest, 'another edit');
        await assert.rejects(invoke(update), /changed/);
        assert.equal(await fs.readFile(dest, 'utf8'), 'another edit');
    }
    await fs.writeFile(path.join(folder, 'unrelated.json'), '{}');
    assert.equal((await invoke({ action: 'list' })).names.length, 3);
    for (const name of [
        '../test.traceotter.json',
        'other.json',
        'abc/def.traceotter.yaml',
        'test.traceotter.jsonl\n',
    ])
        await assert.rejects(invoke({ name, action: 'read' }));
    assert.equal((await fs.readdir(folder)).length, 4);
});
test('managed file storage refuses redirected project folders', async (t) => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'otter-symlink-'));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    await fs.symlink(dir, path.join(dir, 'datasets'), 'junction');
    await assert.rejects(
        datasetFile({}, { fsPath: dir, scheme: 'file' }, { action: 'list' }),
        /regular folder/,
    );
});

test('adding a batch keeps existing IDs and rejects conflicting changes without a partial merge', () => {
    const { additions } = require('../ui/points.cjs');
    const current = doc([sample]).cases;
    const incoming = doc([sample, { id: 'two', input: 'next' }]).cases;
    assert.deepEqual(
        additions(current, incoming).map((x) => x.id),
        ['two'],
    );
    assert.throws(
        () => additions(current, [incoming[1], { ...incoming[0], notes: 'Different' }]),
        /already exists/,
    );
    assert.equal(current.length, 1);
    assert.equal(current[0].notes, '');
});
