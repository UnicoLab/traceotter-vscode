'use strict';
const { seed, field } = require('./schema.cjs');
function enrich(graph, source) {
    if (!source || graph.symbol !== source.symbol || graph.factory !== source.factory) return graph;
    if (graph.sourceFallback && source.nodes.length) {
        return {
            ...source,
            ...graph,
            kind: source.kind,
            fields: source.fields,
            nodes: source.nodes,
            edges: source.edges,
            inputs: graph.inputs || source.inputs,
            outputs: graph.outputs || source.outputs,
        };
    }
    // Keep runtime topology authoritative. Match LCEL positions only for simple, equal-length sequences.
    const simple =
        source.kind === 'LangChain' &&
        source.nodes.length === graph.nodes.length &&
        source.edges.length === source.nodes.length - 1 &&
        graph.edges.length === graph.nodes.length - 1;
    const nodes = graph.nodes.map((item, i) => {
        const staticNode = source.nodes.find((n) => n.id === item.id) || (simple ? source.nodes[i] : null);
        if (!staticNode) return item;
        const node = { ...staticNode, ...item, sourceId: staticNode.id };
        if (Number.isInteger(staticNode.line)) {
            node.line = staticNode.line;
            node.file = staticNode.file;
        }
        if (item.kind === 'function' && staticNode.kind !== 'unknown') node.kind = staticNode.kind;
        for (const field of ['reads', 'writes', 'tools', 'model', 'prompts']) {
            if (staticNode[field]?.length && (!item[field]?.length || field === 'prompts'))
                node[field] = staticNode[field];
        }
        return node;
    });
    const edges = graph.edges.map((e) => {
        const i = source.edges.findIndex(
            (s) => s.from === e.from && s.to === e.to && (!e.label || !s.label || e.label === s.label),
        );
        return i < 0
            ? e
            : { ...e, via: source.edges[i].via, label: e.label || source.edges[i].label, sourceIndex: i };
    });
    edges.sort((a, b) => (a.sourceIndex ?? Infinity) - (b.sourceIndex ?? Infinity));
    const fields = [
        ...source.fields,
        ...graph.fields.filter((f) => !source.fields.some((x) => x.name === f.name)),
    ];
    return {
        ...graph,
        fields,
        nodes,
        edges,
        inputs: graph.inputs || source.inputs,
        outputs: graph.outputs || source.outputs,
        sample: source.sample,
        schema: source.schema,
        resources: source.resources || [],
    };
}
function sample(graph) {
    const input = {};
    if (graph?.sample && typeof graph.sample === 'object') return JSON.stringify(graph.sample, null, 2);
    const schema = field(graph?.inputs);
    if (schema.type !== 'object' && schema.type !== 'json')
        return JSON.stringify(seed(schema) ?? (['integer', 'number'].includes(schema.type) ? 0 : null));
    const names =
        schema.properties && Object.keys(schema.properties).length
            ? Object.keys(schema.properties)
            : graph?.fields?.map((f) => f.name) || [];
    if (names.includes('messages')) input.messages = [{ role: 'user', content: 'Hello' }];
    else if (names.includes('question') && !graph?.inputs?.inferred)
        input.question =
            graph.schema === 'Research' && names.includes('reranked')
                ? 'How do I return a defective item?'
                : graph.schema === 'Ticket' && names.includes('attempts')
                  ? 'Can I return my order?'
                  : '';
    else if (graph?.kind === 'LangChain' && !schema.properties) {
        for (const name of graph.nodes.find((n) => n.kind === 'prompt')?.reads || names) input[name] = '';
    }
    return JSON.stringify(input, null, 2);
}
function changedFields(call) {
    if (
        !call ||
        call.kind !== 'node' ||
        !call.output ||
        Array.isArray(call.output) ||
        typeof call.output !== 'object'
    )
        return [];
    return Object.entries(call.output)
        .filter(([k, v]) => JSON.stringify(call.input?.[k]) !== JSON.stringify(v))
        .map(([name, value]) => ({ name, value, before: call.input?.[name] }));
}
function traceFor(calls, id) {
    const matches = calls.filter((c) => c.node === id);
    const top = matches.filter((c) => c.kind === 'node');
    return top.length ? top : matches;
}
// A large Python call graph is navigated one function at a time. Keep the
// complete edge list in the inspector and let search reach every indexed node.
function neighborhood(graph, id) {
    if (!graph?.callGraph) return graph;
    const inbound = graph.edges.filter((edge) => edge.to === id && edge.from !== id).slice(0, 3);
    const outgoing = graph.edges
        .filter((edge) => edge.from === id)
        .sort((a, b) => Number(b.label === 'await') - Number(a.label === 'await'))
        .slice(0, 7);
    const edges = [...inbound, ...outgoing];
    const visible = new Set([id, ...edges.flatMap((edge) => [edge.from, edge.to])]);
    return {
        ...graph,
        edges,
        nodes: graph.nodes.filter((node) => visible.has(node.id)),
        allNodes: graph.nodes,
        focus: id,
    };
}
module.exports = { enrich, sample, changedFields, traceFor, neighborhood };
