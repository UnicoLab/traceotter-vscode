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

test('automatic discovery handles imports, SDK classes and hosted agents, ignoring strings and comments', () => {
    const { detect } = require('../src/discovery');
    for (const snippet of [
        'import langchain as lc',
        'from langgraph.graph import StateGraph as Builder',
        'import json, langchain_core',
        'from langchain_openai import ChatOpenAI',
        'from deepagents import create_deep_agent',
        'class Example(BaseGraphAgent[State]): pass',
        'class Example(GraphAgent[Request, Response]): pass',
        'class ServiceAgent(Other):\n    async def execute(self,ctx): pass',
        'agent = MyAgent(client)',
        'work = self.new_graph()',
    ])
        assert.ok(detect(snippet), snippet);
    for (const text of [
        '# import langgraph',
        '"""from langchain import x"""',
        'result = "StateGraph(State)"',
        'from langchaintest import app',
        'class Plain:\n    def run(self): pass',
    ])
        assert.equal(detect(text), undefined);
});

test('call navigation shows direct neighbors and retains the searchable set', () => {
    const { neighborhood } = require('../ui/model.cjs');
    const graph = {
        callGraph: true,
        nodes: ['one', 'two', 'three', 'four'].map((id) => ({ id })),
        edges: [
            { from: 'one', to: 'two' },
            { from: 'two', to: 'three' },
            { from: 'three', to: 'four' },
        ],
    };
    const view = neighborhood(graph, 'two');
    assert.deepEqual(
        view.nodes.map((n) => n.id),
        ['one', 'two', 'three'],
    );
    assert.equal(view.allNodes.length, 4);
    assert.equal(view.edges.length, 2);
});
test('runtime measurements preserve source topology when an SDK has no get_graph', () => {
    const source = {
        symbol: 'Agent',
        factory: true,
        nodes: [{ id: 'one' }],
        edges: [],
        kind: 'Agent graph',
        fields: [],
    };
    const result = enrich(
        { ...source, runtime: true, sourceFallback: true, nodes: [{ id: 'runnable' }] },
        source,
    );
    assert.deepEqual(result.nodes, source.nodes);
    assert.ok(result.runtime);
});
