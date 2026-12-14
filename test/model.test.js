'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { enrich, traceFor, changedFields, sample } = require('../ui/model.cjs');
const { validateRequest, invoke } = require('../src/runtime');
const python = require('./python-path');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');

test('runtime topology wins while preserving source locations, templates and state', () => {
    const source = {
        symbol: 'app',
        factory: false,
        kind: 'LangGraph',
        fields: [{ name: 'messages', type: 'list' }],
        nodes: [
            { id: 'draft', kind: 'prompt', line: 9, writes: ['messages'], prompts: [{ text: 'Hello' }] },
            { id: 'missing' },
        ],
        edges: [{ from: 'draft', to: 'draft', label: 'again', via: 'route' }],
    };
    const graph = {
        symbol: 'app',
        factory: false,
        kind: 'LangGraph',
        fields: [{ name: 'other' }],
        nodes: [{ id: 'draft', kind: 'function' }],
        edges: [{ from: 'draft', to: 'draft', conditional: true }],
    };
    const result = enrich(graph, source);
    assert.deepEqual(
        result.nodes.map((n) => n.id),
        ['draft'],
    );
    assert.equal(result.nodes[0].kind, 'prompt');
    assert.equal(result.nodes[0].line, 9);
    assert.equal(result.edges[0].label, 'again');
    assert.equal(result.edges[0].via, 'route');
    assert.deepEqual(
        result.fields.map((f) => f.name),
        ['messages', 'other'],
    );
    assert.equal(JSON.parse(sample(result)).messages[0].role, 'user');
    assert.equal(enrich({ ...graph, symbol: 'other' }, source).nodes[0].line, undefined);
});

test('trace separates nested calls and repeat node visits', () => {
    const calls = [
        { kind: 'node', node: 'draft', input: { x: 1, y: true }, output: { x: 2, y: true, z: 0 } },
        { kind: 'model', node: 'draft' },
        { kind: 'node', node: 'draft' },
        { kind: 'tool', node: 'tools' },
    ];
    assert.deepEqual(traceFor(calls, 'draft'), [calls[0], calls[2]]);
    assert.deepEqual(changedFields(calls[0]), [
        { name: 'x', before: 1, value: 2 },
        { name: 'z', before: undefined, value: 0 },
    ]);
});
test('requests use the host file and a named symbol', () => {
    const message = { action: 'run', config: {}, input: { x: 1 }, target: 'build()', path: 'different.py' };
    const req = validateRequest(message, 'agent.py');
    assert.equal(req.path, 'agent.py');
    assert.equal(req.factory, true);
    for (const target of ['build(3)', 'obj.method()', 'bad name', '__builtins__', ';exit()']) {
        assert.throws(() => validateRequest({ ...message, target }, 'agent.py'));
    }
    assert.throws(() => validateRequest({ ...message, config: { callbacks: [] } }, 'agent.py'));
});
test('cancellation and timeouts cleanly stop a worker', async (t) => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-graph-'));
    t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
    const file = path.join(cwd, 'worker.py');
    fs.writeFileSync(file, 'import time\ntime.sleep(30)\n');
    const controller = new AbortController();
    const start = (seconds) =>
        invoke(
            python,
            file,
            { action: 'load' },
            { cwd, seconds, signal: controller.signal, onEvent: () => {} },
        );
    await assert.rejects(start(0.1), /Time limit/);
    const task = start(10);
    controller.abort();
    await assert.rejects(task, /Stopped/);
});
test('installed bridge streams live messages and a final result', async () => {
    const events = [];
    const cwd = process.cwd();
    const request = validateRequest(
        { action: 'run', config: {}, target: 'chain', input: { city: 'Lyon' } },
        path.resolve('examples/chain.py'),
    );
    await invoke(python, path.resolve('python/runtime.py'), request, {
        cwd,
        seconds: 20,
        signal: new AbortController().signal,
        onEvent: (e) => events.push(e),
    });
    assert.equal(events[0].type, 'graph');
    assert.match(events.find((e) => e.kind === 'model').input[0][1].content, /Lyon/);
    assert.match(events.at(-1).output, /Rhône/);
});

test('workspace picker resolves graphs only from indexed Python files', () => {
    const { entries } = require('../src/discovery');
    const config = JSON.stringify({
        graphs: {
            main: './agents/main.py:agent',
            second: 'agents.main:build',
            outside: '../other.py:app',
            bad: 'file.py:oops()',
        },
        env: '.env',
    });
    const file = path.resolve('agents/main.py');
    assert.deepEqual(entries(config, path.resolve('langgraph.json'), new Set([file])), [
        { name: 'main', symbol: 'agent', file },
        { name: 'second', symbol: 'build', file },
    ]);
});
