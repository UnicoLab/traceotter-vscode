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

test('round trip the offline dataset through YAML and JSON without runtime details', async () => {
    const sample = await fs.readFile('examples/support.traceotter.yaml', 'utf8');
    const { name, cases } = parseDataset(sample, 'agent');
    const base = structuredClone(cases);
    for (const c of cases) {
        c.config = { key: 'local data' };
        c.result = result('Pass', 'observed answer');
    }
    for (const format of ['yaml', 'json']) {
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
