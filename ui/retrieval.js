import { el, button, pretty, duration } from './common';
import { evaluate, movements, documentKey } from './analysis.cjs';

export const phase = (b) =>
    ({ chunks: 'Chunks', retrieval: 'Retrieval', rerank: 'Rerank' })[b.stage] || b.stage;
export const hint = (text) => el('p', 'hint', text);
export function band(...children) {
    const wrap = el('div', 'row');
    wrap.append(...children);
    return wrap;
}
export function metrics(items) {
    const grid = el('div', 'metrics');
    for (const [name, value, tooltip] of items) {
        const cell = el('div', 'metric');
        cell.append(el('strong', '', value), el('small', '', name));
        cell.title = tooltip || name;
        grid.append(cell);
    }
    return grid;
}
const frac = (n) => (n === 1 || n === 0 ? String(n) : n.toFixed(2));
const pct = (n) => Math.round(n * 100) + '%';
const score = (n) => Number(n.toPrecision(5)).toString();
function report(out, s, b, ref, k, movement, actions) {
    const bar = band(
        el('h3', '', 'Reference metrics'),
        button(ref ? 'Edit labels' : 'Add references', () => actions.references(b), 'link', 'step'),
    );
    const limit = el('select');
    limit.setAttribute('aria-label', 'Ranking cutoff');
    for (const n of [...new Set([1, 2, 3, 5, 10, 20, 50, 100, k])].sort((a, b) => a - b))
        limit.append(new Option('Top ' + n, n));
    limit.value = k;
    limit.onchange = () => actions.limit(b.query, Number(limit.value));
    bar.append(limit);
    out.append(bar);
    const m = evaluate(b, ref, k);
    if (m) {
        const summary = metrics([
            ['Precision', pct(m.precision), 'Distinct relevant IDs in the first k positions, divided by k'],
            ['Recall', pct(m.recall), 'Fraction of known relevant IDs found by rank k'],
            ['RR', frac(m.rr), 'Reciprocal rank of the first relevant ID by rank k'],
            [
                'nDCG',
                frac(m.ndcg),
                'Normalized discounted gain with binary relevance. Duplicate IDs count once.',
            ],
        ]);
        summary.id = 'quality';
        out.append(summary);
        const before = movement && evaluate(movement.before, ref, k);
        if (before) {
            const change = el('div', 'comparison');
            change.append(
                el('span', '', 'Recall @' + k + ' · rerank'),
                el('strong', '', pct(before.recall) + ' → ' + pct(m.recall)),
            );
            out.append(change);
        }
        if (m.missed.length) out.append(hint('Missing from top ' + k + ' · ' + m.missed.join(', ')));
    } else
        out.append(
            hint(
                ref?.relevant.length
                    ? 'Metrics need a complete top k with stable IDs.'
                    : 'Mark relevant IDs below or load reference data. Metrics use the exact query.',
            ),
        );
    if (ref?.answer != null) {
        const text = typeof s.result?.output === 'string' ? s.result.output : s.result?.output?.answer;
        const match =
            typeof text === 'string'
                ? text.trim() === ref.answer.trim()
                    ? 'Exact match'
                    : 'Different answer'
                : 'Answer unavailable';
        const d = el('details', 'json');
        d.append(
            el('summary', '', 'Reference answer · ' + match),
            el('pre', '', ref.answer),
            el('pre', '', text ?? '—'),
        );
        out.append(d);
    }
}

function documentCard(s, b, doc, movement, ref, actions) {
    const d = el('details', 'document-card');
    const key = b.ordinal + '-' + doc.rank;
    d.open = s.openDocs.has(key);
    d.ontoggle = () => {
        if (d.isConnected) {
            if (d.open) s.openDocs.add(key);
            else s.openDocs.delete(key);
        }
    };
    const summary = el('summary');
    const title = el('div', 'doc-info');
    const relevant = ref?.relevant.includes(doc.id);
    const id = doc.id || doc.source || 'Document ' + doc.rank;
    const size = doc.chars.toLocaleString() + ' chars';
    title.append(
        el('strong', '', id),
        el('small', '', [doc.source !== id ? doc.source : null, size].filter(Boolean).join(' · ')),
    );
    const main = el('div', 'doc-main');
    main.append(el('span', 'rank', doc.rank), title);
    if (relevant) main.append(el('span', 'is-hit', 'Relevant'));
    const old = movement?.ranks.get(documentKey(doc));
    if (old != null && old !== doc.rank)
        main.append(el('span', old > doc.rank ? 'up' : 'down', '#' + old + ' → ' + doc.rank));
    const text = el(
        'p',
        'doc-text',
        doc.content || (doc.truncated ? 'Preview limit reached' : 'Empty document'),
    );
    summary.append(main, text);
    const badges = el('div', 'doc-tags');
    for (const [metric, value] of Object.entries(doc.scores)) {
        const tag = el('code', 'score', metric.replaceAll('_', ' ') + ' ' + score(value));
        tag.title = metric + ' = ' + value;
        badges.append(tag);
    }
    if (b.stage === 'chunks') {
        const m = doc.metadata;
        if (m.start_index != null)
            badges.append(
                el(
                    'code',
                    'score',
                    'Offset ' + m.start_index + (m.end_index != null ? '–' + m.end_index : ''),
                ),
            );
        if (m.page != null) badges.append(el('code', 'score', 'Page ' + m.page));
    } else if (!badges.childNodes.length) badges.append(el('small', '', 'Score not reported'));
    summary.append(badges);
    d.append(summary);
    if (doc.truncated)
        d.append(hint('Text preview truncated. The size above is the original character count.'));
    if (doc.id != null && b.stage !== 'chunks') {
        d.append(
            button(
                relevant ? 'Remove relevance label' : 'Mark as relevant',
                () => actions.judge(b, doc.id),
                'link',
                'check',
            ),
        );
    }
    const original = s.batches
        .filter((x) => x.stage === 'chunks')
        .flatMap((x) => x.items.map((i) => ({ x, i })))
        .filter(({ i }) => documentKey(i) && documentKey(i) === documentKey(doc));
    if (original.length === 1 && b.stage !== 'chunks') {
        d.append(
            button(
                'Open source chunk ' + original[0].i.rank,
                () => actions.rag(original[0].x, original[0].i.rank),
                'link',
                'input',
            ),
        );
    }
    if (Object.keys(doc.metadata).length) d.append(el('pre', 'doc-meta', pretty(doc.metadata)));
    d.dataset.doc = key;
    return d;
}

export function retrieval(out, s, actions) {
    const b = s.batches[s.batch] || s.batches.at(-1);
    if (!b) {
        out.append(
            el('h2', '', 'Retrieval inspector'),
            hint('Run an agent to inspect retriever results, chunk boundaries and reranked documents.'),
        );
        out.append(button('Reference data', () => actions.references(), 'link', 'step'));
        if (!s.busy) out.append(button('Run agent', () => actions.configure('run'), 'primary', 'run'));
        return;
    }
    const picker = el('select', 'phase');
    picker.setAttribute('aria-label', 'Document stage');
    for (const item of s.batches)
        picker.append(
            new Option(
                item.ordinal + 1 + ' · ' + phase(item) + ' · ' + item.name + ' (' + item.total + ')',
                item.ordinal,
            ),
        );
    picker.value = b.ordinal;
    picker.onchange = () => actions.rag(s.batches[Number(picker.value)]);
    const bar = band(picker);
    if (s.byId.has(b.callId))
        bar.append(button('Call', () => actions.call(s.byId.get(b.callId)), 'link', 'activity'));
    out.append(bar);
    if (b.query) out.append(el('p', 'question', b.query));
    const size = b.items.reduce((sum, d) => sum + d.chars, 0);
    const sources = new Set(b.items.map((d) => d.source).filter(Boolean));
    const unique = b.items.map((d) => d.digest).filter(Boolean);
    const duplicates = unique.length - new Set(unique).size;
    const timings = el('div', 'line-stats');
    for (const label of [
        b.total + ' ' + (b.stage === 'chunks' ? 'chunks' : 'results'),
        sources.size ? sources.size + ' sources' : '',
        size.toLocaleString() + ' chars',
        duration(b.duration),
    ])
        if (label) timings.append(el('span', '', label));
    out.append(timings);
    const movement = movements(s.batches, b);
    const ref = s.refs.get(b.query);
    const k = s.ks.get(b.query) || ref?.k || 2;
    if (b.stage !== 'chunks') report(out, s, b, ref, k, movement, actions);
    else if (b.items.length) {
        const sizes = b.items.map((d) => d.chars);
        out.append(
            metrics([
                ['Shortest', Math.min(...sizes)],
                ['Mean chars', Math.round(size / sizes.length)],
                ['Longest', Math.max(...sizes)],
                ['Duplicates', duplicates],
            ]),
        );
        const strip = el('div', 'chunks');
        for (const doc of b.items) {
            const btn = button(String(doc.rank), () => actions.rag(b, doc.rank), 'chunk');
            btn.style.flexGrow = String(doc.chars || 1);
            btn.title = (doc.source || doc.id || 'Chunk') + ' · ' + doc.chars + ' chars';
            strip.append(btn);
        }
        out.append(strip);
    }
    if (!b.total) {
        out.append(
            hint('No results. Check the filter, collection and query before changing the model prompt.'),
        );
        return;
    }
    if (movement?.dropped.length && !b.truncated)
        out.append(
            hint(
                'Dropped after reranking · ' +
                    movement.dropped.map((d) => d.id || d.source || '#' + d.rank).join(', '),
            ),
        );
    if (duplicates && b.stage !== 'chunks')
        out.append(hint(duplicates + ' duplicate text matches in this result.'));
    const filter = el('input', 'doc-filter');
    filter.type = 'search';
    filter.placeholder = 'Filter by text, ID or metadata';
    filter.setAttribute('aria-label', filter.placeholder);
    filter.value = s.docQuery;
    out.append(filter);
    const list = el('div', 'doc-list');
    for (const doc of b.items) list.append(documentCard(s, b, doc, movement, ref, actions));
    const status = hint('No documents match this filter.');
    filter.oninput = () => {
        s.docQuery = filter.value;
        let count = 0;
        for (const card of list.children) {
            card.hidden = !card.textContent.toLowerCase().includes(s.docQuery.trim().toLowerCase());
            if (!card.hidden) count++;
        }
        status.hidden = !!count;
    };
    filter.oninput();
    out.append(
        list,
        status,
        hint(
            b.stage === 'chunks'
                ? 'Order follows the preprocessing output.'
                : 'Ranks follow the returned order. Scores retain their original units and direction.',
        ),
    );
}
