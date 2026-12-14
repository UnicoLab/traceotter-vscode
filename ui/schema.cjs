'use strict';

const kind = (value) => (value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value);
const record = (value) => (kind(value) === 'object' ? value : {});
const pathOf = (parent, name) =>
    typeof name === 'number'
        ? parent + '[' + name + ']'
        : /^[a-zA-Z_]\w*$/.test(name)
          ? parent + '.' + name
          : parent + '[' + JSON.stringify(name) + ']';

// Handle the common Pydantic nullable and single-reference wrappers. Arbitrary
// unions, unknown types and data that disagrees with a hint stay editable as JSON.
function field(schema, value) {
    let hint = record(schema);
    if (hint.allOf?.length === 1) hint = { ...hint, ...record(hint.allOf[0]) };
    let variants = hint.anyOf || hint.oneOf;
    if (Array.isArray(hint.type)) variants = hint.type.map((type) => ({ type }));
    let nullable = false;
    if (Array.isArray(variants)) {
        const choices = variants.filter((x) => x?.type !== 'null');
        nullable = choices.length !== variants.length;
        if (choices.length === 1) hint = { ...hint, ...record(choices[0]) };
        else hint = { title: hint.title, description: hint.description };
    }
    let options = Object.hasOwn(hint, 'const')
        ? [hint.const]
        : Array.isArray(hint.enum) && hint.enum.length
          ? hint.enum
          : null;
    let type = hint.type || (hint.properties ? 'object' : options ? kind(options[0]) : '');
    if (options?.includes(null)) nullable = true;
    else if (options && nullable) options = [...options, null];
    if (!type && value !== undefined) type = kind(value);
    if (
        value !== undefined &&
        !(nullable && value === null) &&
        ((options && !options.includes(value)) ||
            (type !== kind(value) && !(type === 'integer' && typeof value === 'number')))
    )
        return { type: 'json' };
    return { ...hint, type: type || 'json', options, nullable };
}

function seed(schema) {
    const hint = field(schema);
    if (hint.default !== undefined) return hint.default;
    if (hint.options) return hint.options[0];
    switch (hint.type) {
        case 'string':
            return '';
        case 'object':
            return {};
        case 'array':
            return [];
        case 'boolean':
            return false;
        case 'null':
            return null;
        default:
            return undefined;
    }
}
function check(value, hint, path) {
    const fail = (why) => {
        throw Error(path + ' ' + why + '.');
    };
    if (typeof value === 'number') {
        if (!Number.isFinite(value)) fail('needs a finite number');
        if (hint.type === 'integer' && !Number.isSafeInteger(value)) fail('needs a safe integer');
        if (value < hint.minimum) fail('must be at least ' + hint.minimum);
        if (value > hint.maximum) fail('must be at most ' + hint.maximum);
        if (value <= hint.exclusiveMinimum) fail('must exceed ' + hint.exclusiveMinimum);
        if (value >= hint.exclusiveMaximum) fail('must be below ' + hint.exclusiveMaximum);
    }
    if (typeof value === 'string') {
        const length = [...value].length;
        if (length < hint.minLength) fail('needs at least ' + hint.minLength + ' characters');
        if (length > hint.maxLength) fail('allows at most ' + hint.maxLength + ' characters');
    }
    if (Array.isArray(value)) {
        if (value.length < hint.minItems) fail('needs at least ' + hint.minItems + ' items');
        if (value.length > hint.maxItems) fail('allows at most ' + hint.maxItems + ' items');
    }
    return value;
}

// Subset mode ignores extra object keys, including inside arrays. Arrays always
// compare by length and index, so a change in rank cannot pass unnoticed.
function compareValues(actual, expected, subset = false) {
    const changes = [];
    let total = 0;
    function compare(a, b, path, depth) {
        if (a === b) return;
        const type = kind(b);
        if (depth < 40 && type === kind(a) && (type === 'array' || type === 'object')) {
            const keys = new Set(Object.keys(b));
            if (!subset || type === 'array') for (const k of Object.keys(a)) keys.add(k);
            for (const k of keys)
                compare(
                    Object.hasOwn(a, k) ? a[k] : undefined,
                    Object.hasOwn(b, k) ? b[k] : undefined,
                    pathOf(path, type === 'array' ? Number(k) : k),
                    depth + 1,
                );
            return;
        }
        total++;
        if (changes.length < 50) changes.push({ path, actual: a, expected: b });
    }
    compare(actual, expected, '$', 0);
    return { changes, total };
}
module.exports = { kind, record, pathOf, field, seed, check, compareValues };
