'use strict';
const YAML = require('yaml');
const { compareValues } = require('./schema.cjs');
const MAX_CASES = 200;
const MAX_BYTES = 2 * 1024 * 1024;
const plain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const has = (o, k) => Object.hasOwn(o, k);

function fail(message) {
    throw Error(message);
}
function checkKeys(obj, allowed, label) {
    if (!plain(obj)) fail(label + ' must be an object.');
    const unknown = Object.keys(obj).find((k) => !allowed.includes(k));
    if (unknown !== undefined) fail(label + ' has an unknown field “' + unknown.slice(0, 60) + '”.');
}
function cleanTree(value, depth = 0) {
    if (depth > 32) fail('Limit nesting to 32 levels.');
    if (
        typeof value === 'number' &&
        (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value)))
    )
        fail('Use a finite number or quote a large ID.');
    if (value && typeof value === 'object') {
        for (const [name, part] of Object.entries(value)) {
            if (['__proto__', 'constructor', 'prototype'].includes(name))
                fail('Reserved property in dataset.');
            cleanTree(part, depth + 1);
        }
    }
}
function string(v, label, max = 128) {
    if (typeof v !== 'string' || !v.trim() || v.length > max)
        fail(label + ' must be text of 1–' + max + ' characters.');
    return v;
}
function limit(n, label, min = 0, max = 1e9) {
    if (n === undefined) return null;
    if (!Number.isSafeInteger(n) || n < min || n > max)
        fail(label + ' must be an integer from ' + min + ' to ' + max + '.');
    return n;
}
function checks(c, label) {
    const rules = has(c, 'checks') ? c.checks : {};
    checkKeys(
        rules,
        ['mustVisit', 'mustAvoid', 'maxMs', 'maxTokens', 'document', 'topK', 'contains', 'field'],
        label + ' checks',
    );
    for (const k of ['mustVisit', 'mustAvoid', 'document', 'contains', 'field'])
        if (has(rules, k)) string(rules[k], label + ' ' + k, 512);
    if (rules.mustVisit && rules.mustVisit === rules.mustAvoid)
        fail(label + ' requires and forbids the same visit.');
    if (has(rules, 'topK') && !rules.document) fail(label + ' needs a document ID for topK.');
    if (has(rules, 'field') && !rules.contains) fail(label + ' needs contains for a text field.');
    return {
        must: rules.mustVisit || '',
        avoid: rules.mustAvoid || '',
        maxMs: limit(rules.maxMs, label + ' maxMs'),
        maxTokens: limit(rules.maxTokens, label + ' maxTokens'),
        document:
            rules.document && !/^(id|hash):/.test(rules.document)
                ? 'id:' + rules.document
                : rules.document || '',
        k: rules.document ? (limit(rules.topK, label + ' topK', 1, 1000) ?? 2) : null,
        contains: rules.contains || '',
        field: rules.field || '',
    };
}
function distinct(items, label) {
    if (!Array.isArray(items) || !items.length || items.length > MAX_CASES)
        fail(label + ' must have 1–' + MAX_CASES + ' rows.');
    const seen = new Set();
    items.forEach((v, i) => {
        const id = string(v?.id, label + ' row ' + (i + 1) + ' ID', 80);
        if (id !== id.trim() || seen.has(id))
            fail(label + ' row ' + (i + 1) + ' needs a unique ID without surrounding spaces.');
        seen.add(id);
    });
}
function readBaseline(b) {
    checkKeys(b, ['name', 'results'], 'Baseline');
    distinct(b.results, 'Baseline');
    for (const item of b.results) {
        checkKeys(item, ['id', 'status', 'ms', 'tokens', 'actual'], 'Result');
        if (!['Pass', 'Fail', 'Incomplete'].includes(item.status)) fail('Invalid baseline verdict.');
        for (const k of ['ms', 'tokens'])
            if (item[k] != null && (!Number.isFinite(item[k]) || item[k] < 0))
                fail('Invalid baseline measurement.');
    }
    return { name: string(b.name, 'Baseline name'), results: b.results };
}
function readDocument(text) {
    const doc = YAML.parseDocument(text, {
        schema: 'core',
        uniqueKeys: true,
        resolveKnownTags: false,
        prettyErrors: false,
        strict: true,
    });
    const issue = doc.errors[0] || doc.warnings[0];
    if (issue)
        fail(
            'Check YAML or JSON near line ' +
                text.slice(0, issue.pos?.[0] || 0).split('\n').length +
                '. Use unique keys, one document and plain values.',
        );
    YAML.visit(doc, (_, item, path) => {
        if (path.length > 70) fail('Limit nesting to 32 levels.');
        if (YAML.isAlias(item) || item?.anchor || item?.tag)
            fail('Aliases, anchors and explicit YAML tags are not supported.');
        if (YAML.isPair(item) && typeof item.key?.value !== 'string')
            fail('Use string keys. Quote numeric or boolean keys.');
    });
    return doc.toJS({ maxAliasCount: 0 });
}

// Each physical line contains a case. Optional file metadata lives on the first
// case so a streaming consumer never needs to skip a non-example header.
function readLines(text) {
    const data = { version: 1, name: 'Imported examples', cases: [] };
    for (const [i, line] of text.split(/\r?\n/).entries()) {
        if (!line.trim()) continue;
        if (data.cases.length >= MAX_CASES) fail('Use up to ' + MAX_CASES + ' data points.');
        let row;
        try {
            row = JSON.parse(line);
            if (!plain(row)) fail('An object is required.');
            readDocument(line); // Also catch duplicate mapping keys instead of silently keeping the last.
        } catch {
            fail('JSONL line ' + (i + 1) + ' needs one JSON object with unique keys.');
        }
        if (has(row, '_traceotter')) {
            if (data.cases.length) fail('JSONL metadata belongs on the first data point.');
            const meta = row._traceotter;
            checkKeys(meta, ['name', 'version', 'baseline'], 'JSONL metadata');
            Object.assign(data, meta);
            delete row._traceotter;
        }
        if (has(row, 'output')) {
            if (has(row, 'expected')) fail('JSONL line ' + (i + 1) + ' specifies both expected and output.');
            row.expected = row.output;
            delete row.output;
        }
        if (!has(row, 'input')) fail('JSONL line ' + (i + 1) + ' needs input.');
        if (!has(row, 'id')) row.id = 'case-' + (data.cases.length + 1);
        data.cases.push(row);
    }
    return data;
}
function detectFormat(text) {
    const first = text.trimStart().split(/\r?\n/, 1)[0];
    if (first?.startsWith('{')) {
        try {
            const row = JSON.parse(first);
            if (plain(row) && has(row, 'input') && !has(row, 'cases')) return 'jsonl';
        } catch {
            /* Multi-line document. */
        }
    }
    return 'yaml';
}
function parseDataset(text, target, format) {
    if (typeof text !== 'string' || new TextEncoder().encode(text).length > MAX_BYTES)
        fail('Use a dataset of at most 2 MiB.');
    const data = (format || detectFormat(text)) === 'jsonl' ? readLines(text) : readDocument(text);
    cleanTree(data);
    checkKeys(data, ['version', 'name', 'cases', 'baseline'], 'Dataset');
    if (data.version !== 1) fail('Use dataset version 1.');
    distinct(data.cases, 'Cases');
    const cases = data.cases.map((c, i) => {
        const label = 'Case ' + (i + 1);
        checkKeys(c, ['id', 'name', 'input', 'expected', 'match', 'checks', 'notes'], label);
        if (!has(c, 'input')) fail(label + ' needs input.');
        if (has(c, 'match') && (!has(c, 'expected') || !['exact', 'subset'].includes(c.match)))
            fail(label + ' needs expected and match exact or subset.');
        if (c.match === 'subset' && (!plain(c.expected) || Object.keys(c.expected).length === 0))
            fail(label + ' needs a nonempty object for a subset.');
        return {
            target,
            id: c.id,
            name: has(c, 'name') ? string(c.name, label + ' name') : c.id,
            notes: has(c, 'notes') ? string(c.notes, label + ' notes', 2000) : '',
            input: c.input,
            config: {},
            expectation: has(c, 'expected') ? { value: c.expected, subset: c.match === 'subset' } : null,
            ...checks(c, label),
        };
    });
    return {
        name: string(data.name, 'Dataset name'),
        cases,
        baseline: has(data, 'baseline') ? readBaseline(data.baseline) : null,
    };
}
function encodeCase(c) {
    const row = { id: c.id, name: c.name, input: c.input };
    if (c.notes) row.notes = c.notes;
    if (c.expectation) {
        row.expected = c.expectation.value;
        row.match = c.expectation.subset ? 'subset' : 'exact';
    }
    const rules = {};
    if (c.must) rules.mustVisit = c.must;
    if (c.avoid) rules.mustAvoid = c.avoid;
    if (c.maxMs != null) rules.maxMs = c.maxMs;
    if (c.maxTokens != null) rules.maxTokens = c.maxTokens;
    if (c.document) {
        rules.document = c.document;
        rules.topK = c.k;
    }
    if (c.contains) {
        rules.contains = c.contains;
        if (c.field) rules.field = c.field;
    }
    if (Object.keys(rules).length) row.checks = rules;
    return row;
}
function encodeDataset(name, cases, baseline, format = 'yaml') {
    const doc = { version: 1, name, cases: cases.map(encodeCase) };
    if (baseline) doc.baseline = baseline;
    if (format === 'jsonl') {
        const { cases, ...meta } = doc;
        return (
            cases
                .map((row, index) => JSON.stringify(index === 0 ? { ...row, _traceotter: meta } : row))
                .join('\n') + '\n'
        );
    }
    return format === 'json'
        ? JSON.stringify(doc, null, 2) + '\n'
        : YAML.stringify(doc, { aliasDuplicateObjects: false, lineWidth: 0 });
}
function captureSuite(name, cases) {
    if (!cases.length || !cases.every((c) => ['Pass', 'Fail', 'Incomplete'].includes(c.result?.status)))
        return null;
    return {
        name,
        results: cases.map(({ id, result: r }) => ({
            id,
            status: r.status,
            ms: r.ms,
            tokens: r.tokens,
            actual: r.actual,
        })),
    };
}
function summarize(run) {
    const total = run.results.length;
    const passed = run.results.filter((r) => r.status === 'Pass').length;
    const ms = run.results.filter((r) => Number.isFinite(r.ms)).map((r) => r.ms);
    return {
        name: run.name,
        total,
        passed,
        rate: Math.round((100 * passed) / total),
        ms: ms.length ? ms.reduce((a, b) => a + b, 0) / ms.length : null,
    };
}
function compareSuite(base, current) {
    if (!base || !current) return null;
    const old = new Map(base.results.map((r) => [r.id, r]));
    const rows = current.results.map((r) => {
        const previous = old.get(r.id);
        old.delete(r.id);
        const status = !previous
            ? 'New'
            : previous.status === r.status
              ? 'Stable'
              : r.status === 'Incomplete' || previous.status === 'Incomplete'
                ? 'Uncertain'
                : r.status === 'Pass'
                  ? 'Fixed'
                  : 'Regressed';
        const diff =
            previous && has(previous, 'actual') && has(r, 'actual')
                ? compareValues(r.actual, previous.actual)
                : null;
        return { id: r.id, status, previous, current: r, diff };
    });
    return {
        rows,
        removed: [...old.keys()],
        regressions: rows.filter((r) => r.status === 'Regressed').length,
        fixes: rows.filter((r) => r.status === 'Fixed').length,
        changed: rows.filter((r) => r.diff?.total).length,
    };
}
module.exports = {
    MAX_CASES,
    detectFormat,
    parseDataset,
    encodeDataset,
    compareSuite,
    captureSuite,
    summarize,
    encodeCase,
};
