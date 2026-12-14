'use strict';
const { compareValues } = require('./schema.cjs');
const { usage, documentKey } = require('./analysis.cjs');

// Prefer node visits. Runnables without graph callbacks still have useful tool and chain events.
function visits(calls) {
    const nodes = calls.filter((c) => c.kind === 'node' && c.node);
    const events = nodes.length
        ? nodes
        : calls.filter((c) => ['tool', 'chain', 'model', 'retriever'].includes(c.kind));
    const groups = [];
    for (const c of events) {
        const prev = groups.at(-1);
        if (
            nodes.length &&
            Number.isInteger(c.step) &&
            prev &&
            prev[0].step === c.step &&
            prev[0].parent === c.parent
        )
            prev.push(c);
        else groups.push([c]);
    }
    const seen = new Map();
    const result = [];
    for (const group of groups) {
        // Scheduling order within the same parallel superstep is not a branch change.
        group.sort((a, b) => a.node.localeCompare(b.node));
        for (const c of group) {
            const name = nodes.length ? c.node : c.name || c.kind;
            const key = JSON.stringify([c.agent, c.kind, name]);
            const index = (seen.get(key) || 0) + 1;
            seen.set(key, index);
            result.push({ key: key + '#' + index, name, index, call: c });
        }
    }
    return result;
}
function snapshot(s) {
    const models = s.calls.filter((c) => c.kind === 'model');
    const counts = models.map((c) => usage(c)?.total);
    return {
        target: s.target,
        input: s.result?.submitted,
        output: s.result?.output,
        ms: s.result?.duration,
        visits: visits(s.calls),
        prompts: models.map((c) => c.input),
        models: models.map((c) => c.model || c.name),
        tokens:
            counts.length && counts.every((n) => Number.isSafeInteger(n) && n >= 0)
                ? counts.reduce((a, b) => a + b, 0)
                : null,
        tools: s.calls.filter((c) => c.kind === 'tool').map((c) => c.name),
        stages: s.batches.map((b) => ({
            stage: b.stage,
            name: b.name,
            total: b.total,
            query: b.query,
            items: b.items.map((d) => ({
                key: documentKey(d),
                digest: d.digest,
                rank: d.rank,
                scores: d.scores,
            })),
        })),
    };
}
function compareRuns(before, after) {
    if (!before || !after || before.target !== after.target) return null;
    const previous = new Map(before.visits.map((v) => [v.key, v]));
    const rows = [];
    let first = -1;
    const count = Math.max(before.visits.length, after.visits.length);
    for (let i = 0; i < count; i++) {
        if (before.visits[i]?.key !== after.visits[i]?.key) {
            first = i;
            break;
        }
    }
    for (const v of after.visits) {
        const old = previous.get(v.key);
        previous.delete(v.key);
        const delta = old ? compareValues(v.call.output, old.call.output) : null;
        const inputs = old ? compareValues(v.call.input, old.call.input) : null;
        const status = !old
            ? 'Added'
            : delta.total
              ? 'Output changed'
              : inputs?.total
                ? 'Input changed'
                : 'Same';
        rows.push({ ...v, status, old, delta, inputs });
    }
    for (const v of previous.values()) rows.push({ ...v, old: v, call: null, status: 'Skipped' });
    return {
        first,
        rows,
        input: compareValues(after.input, before.input),
        output: compareValues(after.output, before.output),
        prompts: compareValues(after.prompts, before.prompts),
        models: compareValues(after.models, before.models),
        tools: compareValues(after.tools, before.tools),
        stages: compareValues(after.stages, before.stages),
        changed: new Set(
            rows
                .filter((r) => r.status !== 'Same')
                .map((r) => r.call?.node || r.old?.call.node)
                .filter(Boolean),
        ),
    };
}

function finalRanking(run) {
    return run?.stages.findLast((b) => b.stage === 'rerank' || b.stage === 'retrieval');
}

function coverage(graph, cases) {
    const seen = new Set(cases.flatMap((c) => c.result?.nodes || []));
    const nodes = (graph?.nodes || []).filter((n) => !['input', 'output'].includes(n.kind));
    const missing = nodes.filter((n) => !seen.has(n.id));
    if (nodes.length === missing.length) return null;
    return { visited: nodes.length - missing.length, total: nodes.length, missing };
}

function evaluateCase(c, run) {
    const reasons = [],
        unknown = [];
    const output = c.expectation
        ? compareValues(run.output, c.expectation.value, c.expectation.subset)
        : null;
    if (output?.total) reasons.push(output.total + ' output difference' + (output.total === 1 ? '' : 's'));
    if (c.must && !run.visits.some((v) => v.name === c.must))
        (run.visits.length ? reasons : unknown).push('Missing visit · ' + c.must);
    if (c.avoid) {
        if (!run.visits.length) unknown.push('No visits captured');
        else if (run.visits.some((v) => v.name === c.avoid)) reasons.push('Unexpected visit · ' + c.avoid);
    }
    if (c.contains) {
        const value = c.field
            ? run.output != null && Object.hasOwn(run.output, c.field)
                ? run.output[c.field]
                : undefined
            : run.output;
        if (typeof value !== 'string' || !value.includes(c.contains))
            reasons.push('Missing text' + (c.field ? ' in ' + c.field : '') + ' · ' + c.contains);
    }
    if (c.document) {
        const batch = finalRanking(run);
        if (!batch) unknown.push('No retrieval stage captured');
        else {
            const found = batch.items.find((d) => d.key === c.document && d.rank <= c.k);
            if (!found) {
                const prefix = batch.items.filter((d) => d.rank <= c.k);
                const partial = prefix.length < Math.min(batch.total, c.k) || prefix.some((d) => !d.key);
                (partial ? unknown : reasons).push(
                    partial ? 'Incomplete top results' : 'Reference absent from top ' + c.k,
                );
            }
        }
    }
    for (const [limit, metric, label] of [
        [c.maxMs, run.ms, 'ms'],
        [c.maxTokens, run.tokens, 'tokens'],
    ]) {
        if (limit == null) continue;
        if (!Number.isFinite(metric)) unknown.push('No complete measurement · ' + label);
        else if (metric > limit) reasons.push(metric + ' > ' + limit + ' ' + label);
    }
    return {
        status: reasons.length ? 'Fail' : unknown.length ? 'Incomplete' : 'Pass',
        reasons: [...reasons, ...unknown],
        ms: run.ms,
        tokens: run.tokens,
        visits: run.visits.length,
        nodes: [...new Set(run.visits.filter((v) => v.call.kind === 'node').map((v) => v.call.node))],
        output,
        actual: run.output,
    };
}

// A closed schema is intentional. No interpolation of names, exceptions, paths or model-generated text.
function report(cases) {
    const numeric = (n) =>
        typeof n === 'number' && Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : '—';
    return [
        '## TraceOtter · Test Lab',
        '',
        '| Case | Result | Duration (ms) | Tokens | Visits |',
        '| ---: | --- | ---: | ---: | ---: |',
        ...cases.map(({ result: r }, i) => {
            const state = ['Pass', 'Fail', 'Incomplete', 'Stopped', 'Error'].includes(r?.status)
                ? r.status
                : 'Unrun';
            return (
                '| ' +
                [i + 1, state, numeric(r?.ms), numeric(r?.tokens), numeric(r?.visits)].join(' | ') +
                ' |'
            );
        }),
    ].join('\n');
}
module.exports = { snapshot, compareRuns, evaluateCase, report, finalRanking, coverage };
