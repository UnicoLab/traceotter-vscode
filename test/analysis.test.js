'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
    references,
    evaluate,
    movements,
    recordBatch,
    decisions,
    diagnostics,
    usage,
    handoffs,
    memberCalls,
} = require('../ui/analysis.cjs');
const batch = (...ids) => ({
    stage: 'retrieval',
    query: 'test',
    total: ids.length,
    items: ids.map((id, i) => ({ id, rank: i + 1 })),
});
test('retrieval quality uses unique hits and a fixed k denominator', () => {
    const ref = references('[{"query":"test","relevant":["a","a","b"],"k":3}]').get('test');
    const m = evaluate(batch('x', 'a', 'a', 'b'), ref, 3);
    assert.equal(m.hits, 1);
    assert.equal(m.precision, 1 / 3);
    assert.equal(m.recall, 0.5);
    assert.equal(m.rr, 0.5);
    assert.ok(Math.abs(m.ndcg - 1 / Math.log2(3) / (1 + 1 / Math.log2(3))) < 1e-8);
    assert.deepEqual(m.missed, ['b']);
    assert.equal(evaluate(batch('a'), ref, 2).precision, 0.5);
    assert.equal(evaluate(batch(), ref, 2).recall, 0);
    assert.equal(evaluate(batch(null), ref, 1), null);
    assert.equal(evaluate({ ...batch('a'), total: 2 }, ref, 2), null);
    assert.equal(evaluate({ ...batch('a'), stage: 'chunks' }, ref, 2), null);
    assert.throws(() => references('[{"query":"test","relevant":["a"],"k":0}]'));
    assert.throws(() => references('[{"query":"test","relevant":[]},{"query":"test","relevant":[]}]'));
});
test('reranking preserves original ranks and avoids pairing unrelated searches', () => {
    const before = batch('a', 'c', 'b');
    const after = { ...batch('a', 'b'), stage: 'rerank', ordinal: 1 };
    const m = movements([before, after], after);
    assert.equal(m.ranks.get('id:b'), 3);
    assert.equal(m.dropped[0].id, 'c');
    assert.equal(movements([{ ...before, query: 'else' }, after], after), null);
    assert.equal(movements([before, before, after], { ...after, ordinal: 2 }), null);
});
test('forwarding wrappers do not duplicate retrieval callbacks', () => {
    const s = {
        batches: [],
        byId: new Map([
            ['a', { kind: 'retriever', parent: 'b' }],
            ['b', { kind: 'node' }],
        ]),
    };
    for (const id of ['a', 'b', 'a']) recordBatch(s, { type: 'finish', id, documents: batch('d') });
    assert.equal(s.batches.length, 2);
});
test('parallel visits are not sufficient evidence for ambiguous branches', () => {
    const graph = {
        edges: ['a', 'b'].map((from) => ({ from, to: 'c', conditional: true, via: 'choose', label: 'ok' })),
    };
    const calls = ['a', 'b', 'c'].map((node, i) => ({
        id: node,
        parent: 'root',
        kind: 'node',
        step: i === 2 ? 2 : 1,
        node,
        duration: 1,
    }));
    assert.ok(decisions(graph, calls).every((r) => !r.edge));
    calls.push({ kind: 'chain', node: 'a', id: 'decision', parent: 'a', name: 'choose', output: 'ok' });
    const result = decisions(graph, calls);
    assert.equal(result[0].edge.from, 'a');
    assert.equal(result[0].explicit, true);
    assert.equal(result[1].edge, undefined);
    assert.equal(decisions(graph, [calls[0], calls[2]])[0].source, 'Next step');
});
test('agent delegation includes the target and preserves role attribution', () => {
    const calls = [
        { kind: 'tool', agent: 'lead', name: 'task', input: { subagent_type: 'editor' } },
        { kind: 'model', agent: 'editor', name: 'Fake' },
        { kind: 'tool', name: 'transfer_to_finance', agent: 'welcome' },
    ];
    assert.deepEqual(
        handoffs(calls).map((c) => c.to),
        ['editor', 'finance'],
    );
    assert.deepEqual(
        memberCalls(calls, { members: ['editor'] }).map((c) => c.node),
        ['editor'],
    );
});
test('alerts include configuration, timing, empty results and heap growth', () => {
    const state = {
        limits: { slowMs: 10, heapMiB: 1 },
        resources: [{ driver: 'pg', env: ['DB_URL'] }],
        present: { DB_URL: false },
        calls: [{ kind: 'node', duration: 20 }],
        batches: [batch()],
        connections: [],
        samples: [{ heap: 0 }, { heap: 2 * 1048576 }],
    };
    assert.equal(diagnostics(state).length, 4);
    assert.equal(
        usage({ output: { llm_output: { token_usage: { prompt_tokens: 2, completion_tokens: 3 } } } }).total,
        5,
    );
    assert.equal(usage({ output: {} }), null);
});

test('human interrupt waits, resumes once and keeps the in-memory checkpoint', async () => {
    const { invoke, validateRequest } = require('../src/runtime');
    const python = require('./python-path');
    const path = require('node:path');
    const req = validateRequest(
        { action: 'run', config: {}, input: {}, target: 'agent', interactive: true },
        path.resolve('examples/approval.py'),
    );
    const events = [];
    await invoke(python, path.resolve('python/runtime.py'), req, {
        cwd: process.cwd(),
        seconds: 20,
        signal: new AbortController().signal,
        onEvent: (event, resume) => {
            events.push(event);
            if (event.type === 'interrupt') {
                resume(false);
                resume(true);
            }
        },
    });
    assert.equal(events.at(-1).output.approved, false);
    assert.equal(events.filter((x) => x.type === 'interrupt').length, 1);
    assert.equal(
        events.some((e) => e.error),
        false,
    );
});
