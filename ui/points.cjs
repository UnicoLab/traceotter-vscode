'use strict';
const { field, kind, check, pathOf } = require('./schema.cjs');
const { encodeCase } = require('./dataset.cjs');

function slug(text, fallback = 'examples') {
    return (
        text
            .toLowerCase()
            .normalize('NFKD')
            .replace(/[\u0300-\u036f]/g, '')
            .replace(/[^a-z0-9]+/g, '-')
            .slice(0, 56)
            .replace(/^-|-$/g, '') || fallback
    );
}
function nextId(name, rows) {
    const base = slug(name, 'case');
    let id = base;
    for (let i = 2; rows.some((c) => c.id === id); i++) id = base + '-' + i;
    return id;
}
function signature(value) {
    return JSON.stringify(value, (_, v) =>
        v && typeof v === 'object' && !Array.isArray(v)
            ? Object.fromEntries(
                  Object.keys(v)
                      .sort()
                      .map((k) => [k, v[k]]),
              )
            : v,
    );
}
function inputIssue(value, schema, path = '$', partial = false) {
    // Use known schema hints. Inferred source keys may be incomplete.
    if (!schema || schema.inferred) return '';
    const hint = field(schema);
    if (value === null && hint.nullable) return '';
    if (
        hint.type !== 'json' &&
        hint.type !== kind(value) &&
        !(hint.type === 'integer' && typeof value === 'number')
    )
        return path + ' expects ' + hint.type + '.';
    if (hint.options && !hint.options.includes(value)) return path + ' needs one of the listed choices.';
    try {
        check(value, hint, path);
    } catch (err) {
        return err.message;
    }
    if (hint.type === 'object') {
        if (!partial && Array.isArray(hint.required)) {
            const missing = hint.required.find((k) => !Object.hasOwn(value, k));
            if (missing !== undefined) return pathOf(path, missing) + ' is required.';
        }
        for (const [k, v] of Object.entries(value)) {
            const shape = hint.properties && Object.hasOwn(hint.properties, k) ? hint.properties[k] : null;
            const issue = inputIssue(v, shape, pathOf(path, k), partial);
            if (issue) return issue;
        }
    }
    if (hint.type === 'array') {
        for (const [i, v] of value.entries()) {
            const issue = inputIssue(v, hint.items, pathOf(path, i), partial);
            if (issue) return issue;
        }
    }
    return '';
}
function duplicateInput(c, cases) {
    const key = signature(c.input);
    return cases.find((x) => x.id !== c.id && signature(x.input) === key);
}
function definition(c) {
    const { input, expected, match, checks } = encodeCase(c);
    return signature({ input, expected, match, checks });
}
function audit(cases, schema) {
    const seen = new Map(),
        notes = [];
    for (const c of cases) {
        const issue = inputIssue(c.input, schema);
        if (issue) notes.push({ id: c.id, reason: issue });
        const key = signature(c.input);
        const first = seen.get(key);
        if (first)
            notes.push({
                id: c.id,
                reason:
                    (definition(c) === definition(first)
                        ? 'Duplicate of '
                        : 'Same input with different checks as ') + first.id,
            });
        else seen.set(key, c);
        const row = encodeCase(c);
        if (!c.expectation && !row.checks)
            notes.push({ id: c.id, reason: 'Completion only. Add an answer or a behavior check.' });
    }
    return notes;
}
function additions(current, rows) {
    const byId = new Map(current.map((c) => [c.id, c]));
    const extra = [];
    for (const row of rows) {
        const previous = byId.get(row.id);
        if (!previous) extra.push(row);
        else if (signature(encodeCase(previous)) !== signature(encodeCase(row)))
            throw Error(
                'Case ID “' + row.id + '” already exists with different content. Rename it before adding.',
            );
    }
    return extra;
}
module.exports = { slug, nextId, duplicateInput, inputIssue, audit, additions };
