'use strict';
// Reference judgments are local webview data. They are never forwarded to an agent.
function references(text) {
    const value = JSON.parse(text);
    const rows = Array.isArray(value) ? value : [value];
    if (rows.length > 5000) throw Error('Use up to 5,000 reference queries.');
    const result = new Map();
    for (const row of rows) {
        if (
            !row ||
            typeof row.query !== 'string' ||
            !Array.isArray(row.relevant) ||
            row.relevant.some((id) => !['number', 'string'].includes(typeof id) || !String(id).trim())
        )
            throw Error('Each row needs a query string and a relevant array of document IDs.');
        if (row.k != null && (!Number.isInteger(row.k) || row.k < 1 || row.k > 100))
            throw Error('Use an integer k from 1 to 100.');
        if (row.answer != null && typeof row.answer !== 'string')
            throw Error('The reference answer must be a string.');
        if (result.has(row.query)) throw Error('Duplicate query. Combine its relevant IDs into one list.');
        result.set(row.query, { ...row, relevant: [...new Set(row.relevant.map(String))] });
    }
    return result;
}

function evaluate(batch, ref, k) {
    if (batch.stage === 'chunks' || !ref?.relevant.length || !Number.isInteger(k) || k < 1) return null;
    const top = batch.items.slice(0, k);
    if (top.length < Math.min(batch.total, k) || top.some((d) => d.id == null)) return null;
    const relevant = new Set(ref.relevant);
    const hits = new Set();
    let rr = 0,
        dcg = 0,
        ideal = 0;
    for (let i = 0; i < Math.min(relevant.size, k); i++) ideal += 1 / Math.log2(i + 2);
    for (const item of top) {
        if (!relevant.has(item.id) || hits.has(item.id)) continue;
        hits.add(item.id);
        rr ||= 1 / item.rank;
        dcg += 1 / Math.log2(item.rank + 1);
    }
    return {
        hits: hits.size,
        precision: hits.size / k,
        recall: hits.size / relevant.size,
        rr,
        ndcg: dcg / ideal,
        missed: [...relevant].filter((id) => !hits.has(id)),
    };
}

function recordBatch(s, event) {
    const batch = event.documents;
    const call = s.byId.get(event.id);
    const name = call?.name || event.node || batch.stage;
    // Ignore a wrapper merely forwarding the same retriever documents. Repeated searches stay distinct.
    if (event.type === 'finish' && call?.kind !== 'retriever' && batch.stage === 'retrieval') {
        const echo = s.batches.some(
            (b) =>
                b.parent === event.id &&
                b.stage === batch.stage &&
                b.total === batch.total &&
                b.items.every(
                    (d, i) =>
                        d.id === batch.items[i]?.id &&
                        d.digest === batch.items[i]?.digest &&
                        JSON.stringify(d.scores) === JSON.stringify(batch.items[i]?.scores),
                ),
        );
        if (echo) return;
    }
    s.batches.push({
        ...batch,
        callId: event.id,
        parent: call?.parent,
        node: call?.node || event.node,
        name,
        duration: call?.duration,
        ordinal: s.batches.length,
    });
}

function documentKey(doc) {
    return doc.id != null ? 'id:' + doc.id : doc.digest ? 'hash:' + doc.digest : null;
}

function movements(batches, batch) {
    if (batch.stage !== 'rerank') return null;
    const previous = batches
        .slice(0, batch.ordinal)
        .reverse()
        .filter((b) => b.stage === 'retrieval' && b.query === batch.query);
    const matching = previous.filter((b) =>
        batch.items.some(
            (doc) => documentKey(doc) && b.items.some((old) => documentKey(doc) === documentKey(old)),
        ),
    );
    if (matching.length !== 1) return null;
    const before = matching[0];
    const ranks = new Map();
    for (const d of before.items) {
        const key = documentKey(d);
        if (key) ranks.set(key, ranks.has(key) ? null : d.rank);
    }
    const now = new Set(batch.items.map(documentKey));
    return { before, ranks, dropped: before.items.filter((d) => documentKey(d) && !now.has(documentKey(d))) };
}

function usage(call) {
    const result = call.output;
    const raw =
        call.tokens ||
        result?.llm_output?.token_usage ||
        result?.llm_output?.usage ||
        result?.generations?.[0]?.[0]?.message?.usage_metadata;
    if (!raw) return null;
    const input = raw.input_tokens ?? raw.prompt_tokens,
        output = raw.output_tokens ?? raw.completion_tokens;
    const total =
        raw.total_tokens ?? (Number.isFinite(input) && Number.isFinite(output) ? input + output : null);
    return Number.isFinite(total) ? { input, output, total } : null;
}

function decisions(graph, calls) {
    if (!graph) return [];
    const result = [];
    const visits = calls.filter((c) => c.kind === 'node' && c.node);
    const groups = new Map();
    const children = new Map();
    for (const c of calls) {
        if (!children.has(c.parent)) children.set(c.parent, []);
        children.get(c.parent).push(c);
    }
    for (const c of visits) {
        if (!Number.isInteger(c.step)) continue;
        const id = c.parent + ':' + c.step;
        if (!groups.has(id)) groups.set(id, []);
        groups.get(id).push(c);
    }
    for (const c of visits) {
        const routes = graph.edges.filter((e) => e.from === c.node && e.conditional);
        if (!routes.length) continue;
        const labels = (v) =>
            Array.isArray(v)
                ? v.flatMap((x) => (typeof x === 'string' ? [x] : []))
                : typeof v === 'string'
                  ? [v]
                  : [];
        const signals = [];
        if (c.output?.goto != null) signals.push({ value: c.output.goto, source: 'Command.goto', call: c });
        for (const child of children.get(c.id) || []) {
            if (child.kind !== 'chain' || child.error || !labels(child.output).length) continue;
            const router =
                child.name === 'route_to_active_agent' ||
                routes.some(
                    (e) =>
                        e.via &&
                        (e.via === child.name || (e.via.startsWith('lambda ') && child.name === 'chain')),
                );
            if (router)
                signals.push({
                    value: child.output,
                    source: child.name === 'chain' ? 'lambda' : child.name,
                    call: child,
                });
        }
        const next = groups.get(c.parent + ':' + (c.step + 1)) || [];
        const siblings = groups.get(c.parent + ':' + c.step) || [];
        let found = false;
        for (const signal of signals) {
            for (const value of labels(signal.value)) {
                const matches = routes.filter(
                    (e) =>
                        e.label === value ||
                        (!e.label && (e.to === value || e.to.startsWith(value + ':'))) ||
                        (signal.source === 'Command.goto' && e.to === value),
                );
                const edge = matches.length === 1 ? matches[0] : null;
                result.push({
                    call: c,
                    edge,
                    value,
                    source: signal.source,
                    router: signal.call,
                    explicit: true,
                });
                found = true;
            }
        }
        if (found) continue;
        for (const neighbor of next) {
            const possible = graph.edges.filter(
                (e) => e.to === neighbor.node && siblings.some((v) => v.node === e.from),
            );
            if (
                possible.length === 1 &&
                routes.includes(possible[0]) &&
                siblings.filter((v) => v.node === c.node).length === 1
            ) {
                result.push({ call: c, edge: possible[0], source: 'Next step', next: neighbor });
                found = true;
            }
        }
        if (!found && c.duration != null)
            result.push({ call: c, source: c.error ? 'Failed' : 'Route unreported' });
    }
    return result;
}

function diagnostics(s) {
    const items = [];
    const push = (text, action, level = 'warning') => items.push({ text, action, level });
    const config = s.limits || {};
    const seen = new Set();
    for (const [i, r] of (s.graph?.resources || s.resources || []).entries()) {
        if (r.literal)
            push(r.driver + ' may contain an inline credential. Use a secret provider.', { resource: i });
        for (const key of r.env) {
            if (s.present?.[key] === false && !seen.has(key)) {
                seen.add(key);
                push(key + ' is unset. Check the environment or fallback used by ' + r.driver + '.', {
                    resource: i,
                });
            }
        }
        if (
            r.kind === 'chunking' &&
            r.options.chunk_overlap >= r.options.chunk_size &&
            r.options.chunk_size > 0
        )
            push('Chunk overlap meets or exceeds the chunk size.', { resource: i });
    }
    for (const c of s.calls) {
        if (c.error && !s.calls.some((x) => x.parent === c.id && x.error)) {
            push((c.fault || 'Failure') + ' in ' + c.name + '. Open the failing call.', { call: c }, 'error');
        }
        if (c.kind !== 'root' && c.duration > config.slowMs && config.slowMs > 0)
            push(c.name + ' exceeded ' + config.slowMs + ' ms. Inspect its nested calls.', { call: c });
    }
    if (s.fault && !s.calls.some((c) => c.fault === s.fault))
        push(s.fault + ' error. Inspect the error and environment.', { tab: 'trace' }, 'error');
    for (const c of s.connections)
        if (c.status === 'failed')
            push(c.driver + ' reported a failed connection.', { tab: 'resources' }, 'error');
    for (const b of s.batches) {
        if (!b.total && b.stage !== 'chunks')
            push(b.name + ' returned no documents. Check the query and filters.', { batch: b });
        const ids = b.items.map((d) => d.id).filter((x) => x != null);
        if (new Set(ids).size < ids.length)
            push(b.name + ' returned duplicate IDs. Check chunk identifiers.', { batch: b });
        if (b.items.some((d) => !d.chars)) push(b.name + ' contains empty text.', { batch: b });
        if (b.truncated) push(b.name + ' exceeds the displayed document limit.', { batch: b });
    }
    const start = s.samples[0]?.heap;
    const end = s.profile?.heap ?? s.samples.at(-1)?.heap;
    if (config.heapMiB > 0 && end - start > config.heapMiB * 1048576)
        push('Traced heap grew by more than ' + config.heapMiB + ' MiB. Check retained allocations.', {
            tab: 'performance',
        });
    return items;
}

module.exports = { references, evaluate, recordBatch, movements, documentKey, usage, decisions, diagnostics };

// Separate the declared team from the graph of internal middleware and tools.
function handoffs(calls) {
    const transfers = [];
    for (const c of calls.filter((x) => x.kind === 'tool')) {
        const task = c.input?.subagent_type || c.input?.agent_name || c.input?.target_agent;
        const to = task || c.name.match(/^(?:transfer_to_|handoff_to_|delegate_to_)(.+)$/i)?.[1];
        if (to)
            transfers.push({
                from: c.agent || c.node?.split(':')[0] || 'caller',
                to: String(to),
                call: c,
                task: c.input?.description,
            });
    }
    return transfers;
}
function memberCalls(calls, team) {
    if (!team) return calls;
    const projected = [];
    for (const c of calls) {
        const id = c.agent || c.node?.split(':')[0];
        if (!team.members.includes(id)) continue;
        if (c.kind === 'model' || c.kind === 'tool') {
            projected.push({ ...c, node: id, kind: c.kind === 'model' ? 'node' : 'tool' });
        }
    }
    return projected;
}
module.exports.handoffs = handoffs;
module.exports.memberCalls = memberCalls;
