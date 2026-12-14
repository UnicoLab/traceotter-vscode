'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { snapshot, compareRuns, evaluateCase, report } = require('../ui/experiments.cjs');
const node = (node, step, output = {}) => ({ node, kind: 'node', step, parent: 'root', output });
const run = (calls = [], output = { answer: 2 }, batches = []) =>
    snapshot({
        target: 'agent',
        calls,
        result: { submitted: { question: 'example' }, output, duration: 25 },
        batches,
    });
test('compare visits by occurrence and isolate a route change from output changes', () => {
    const a = run([node('a', 1), node('b', 2), node('b', 3, 1), node('c', 4)]);
    const b = run([node('a', 1), node('b', 2), node('b', 3, 2), node('d', 4)], { answer: 3 });
    const diff = compareRuns(a, b);
    assert.equal(diff.first, 3);
    assert.equal(diff.rows[2].index, 2);
    assert.deepEqual(
        diff.rows.map((r) => r.status),
        ['Same', 'Same', 'Output changed', 'Added', 'Skipped'],
    );
    assert.deepEqual([...diff.changed], ['b', 'd', 'c']);
    assert.equal(diff.output.changes[0].path, '$.answer');
    assert.equal(compareRuns(a, { ...b, target: 'other' }), null);
    assert.equal(compareRuns(b, run([])).first, 0);
});
test('concurrent sibling visits are stable across different callback start orders', () => {
    const a = node('a', 1),
        b = node('b', 1);
    assert.equal(compareRuns(run([a, b]), run([b, a])).first, -1);
    assert.equal(compareRuns(run([a]), run([a, node('next', 2)])).first, 1);
});
test('missing token data never passes a budget, reported zero is meaningful', () => {
    const model = { kind: 'model', name: 'local', tokens: { total_tokens: 0 } };
    for (const calls of [[], [model, { kind: 'model' }], [{ ...model, tokens: { total_tokens: -1 } }]])
        assert.equal(evaluateCase({ maxTokens: 1 }, run(calls)).status, 'Incomplete');
    assert.equal(evaluateCase({ maxTokens: 0 }, run([model])).status, 'Pass');
    assert.equal(
        evaluateCase(
            { maxTokens: 1 },
            run([model, { ...model, tokens: { input_tokens: 1, output_tokens: 2 } }]),
        ).status,
        'Fail',
    );
});
test('check route constraints, latency and expected subsets independently', () => {
    const c = {
        must: 'approved',
        avoid: 'fallback',
        maxMs: 25,
        expectation: { subset: true, value: { answer: 2 } },
    };
    assert.equal(evaluateCase(c, run([node('approved', 1)], { answer: 2, extra: 3 })).status, 'Pass');
    assert.equal(
        evaluateCase({ ...c, maxMs: 20 }, run([node('fallback', 1)], { answer: 4 })).reasons.length,
        4,
    );
    assert.equal(evaluateCase({ avoid: 'fallback' }, run()).status, 'Incomplete');
});
test('compare model names and RAG ranks without storing retrieved text in stage summaries', () => {
    const from = (id, model) =>
        run([{ kind: 'model', model }], {}, [
            { stage: 'retrieval', items: [{ id, rank: 1, text: 'omitted text' }] },
        ]);
    const a = from('A', 'one'),
        b = from('B', 'two');
    const diff = compareRuns(a, b);
    assert.equal(diff.models.total, 1);
    assert.equal(diff.stages.total, 1);
    assert.doesNotMatch(JSON.stringify(a.stages), /omitted/);
});
test('metrics Markdown is a strict projection even when fields contain unsafe data', () => {
    const hidden = 'untrusted sample | [link](URL)';
    const text = report([
        {
            name: hidden,
            input: hidden,
            config: hidden,
            result: { status: 'Pass', actual: hidden, reasons: [hidden], ms: 11.2, tokens: 12, visits: 2 },
        },
        { result: { status: hidden, ms: hidden, tokens: Infinity, visits: [], actual: hidden } },
    ]);
    assert.match(text, /1 \| Pass \| 11.2 \| 12 \| 2/);
    assert.match(text, /2 \| Unrun \| — \| — \| —/);
    assert.doesNotMatch(text, /untrusted|URL|Infinity/);
});

test('test the final ranking, distinguish truncated captures and missing results from misses', () => {
    const c = { document: 'id:policy', k: 1 };
    const retrieval = { stage: 'retrieval', total: 1, items: [{ id: 'policy', rank: 1 }] };
    const rerank = {
        stage: 'rerank',
        total: 2,
        items: [
            { id: 'other', rank: 1 },
            { id: 'policy', rank: 2 },
        ],
    };
    const check = (batches, rule = c) => evaluateCase(rule, run([], {}, batches)).status;
    assert.equal(check([retrieval]), 'Pass');
    assert.equal(check([retrieval, rerank]), 'Fail');
    assert.equal(check([retrieval, rerank], { ...c, k: 2 }), 'Pass');
    assert.equal(check([]), 'Incomplete');
    assert.equal(check([{ ...retrieval, items: [] }]), 'Incomplete');
    assert.equal(check([{ ...retrieval, total: 0, items: [] }]), 'Fail');
});
test('coverage excludes endpoints and repeated visits, returning unvisited nodes', () => {
    const { coverage } = require('../ui/experiments.cjs');
    const graph = {
        nodes: [
            { id: 'start', kind: 'input' },
            { id: 'loop' },
            { id: 'other' },
            { id: 'end', kind: 'output' },
        ],
    };
    assert.equal(coverage(graph, []), null);
    const result = evaluateCase({}, run([node('loop', 1), node('loop', 2)]));
    assert.deepEqual(coverage(graph, [{ result }]), { visited: 1, total: 2, missing: [{ id: 'other' }] });
});
