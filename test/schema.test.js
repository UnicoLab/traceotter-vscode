'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { field, seed, check, compareValues } = require('../ui/schema.cjs');
const { sample } = require('../ui/model.cjs');

test('forms preserve primitive values, nullable hints and unknown unions', () => {
    assert.equal(seed({ default: false }), false);
    assert.deepEqual(field({ anyOf: [{ enum: ['one', 'two'] }, { type: 'null' }] }, null).options, [
        'one',
        'two',
        null,
    ]);
    assert.equal(seed({ enum: [0, 1] }), 0);
    assert.equal(field({ anyOf: [{ type: 'integer' }, { type: 'null' }] }, null).nullable, true);
    assert.equal(field({ anyOf: [{ type: 'integer' }, { type: 'string' }] }).type, 'json');
    assert.equal(field({ type: 'integer' }, '123').type, 'json');
    assert.equal(field({ enum: ['yes', 'no'] }, 'other').type, 'json');
    assert.equal(field({ type: 'string' }, '').type, 'string');
    assert.equal(field({ type: 'array' }, {}).type, 'json');
    assert.deepEqual(seed({ properties: {} }), {});
    assert.deepEqual(
        JSON.parse(
            sample({
                inputs: { type: 'object', properties: { x: { type: 'integer' } } },
                fields: [{ name: 'question' }],
            }),
        ),
        {},
    );
});
test('field errors give an actionable path and respect inclusive and exclusive bounds', () => {
    assert.throws(() => check(0, { minimum: 1 }, '$.nested.age'), /nested.age.*at least 1/);
    assert.throws(() => check(2.5, { type: 'integer' }, '$.age'), /integer/);
    assert.throws(() => check(8, { exclusiveMaximum: 8 }, '$.hours'), /below 8/);
    assert.throws(() => check('a', { minLength: 2 }, '$.query'), /2 characters/);
    assert.equal(check(5, { maximum: 5 }, '$'), 5);
    assert.equal(check('🦦', { maxLength: 1 }, '$'), '🦦');
});
test('output checks preserve order in arrays and distinguish missing, null, false and zero', () => {
    assert.equal(compareValues({ b: false, a: 0 }, { a: 0, b: false }).total, 0);
    const received = { items: [{ id: 'one', score: 0.8 }, { id: 'two' }], count: 2 };
    assert.equal(compareValues(received, { items: [{ id: 'one' }, { id: 'two' }] }, true).total, 0);
    assert.equal(compareValues(received, { items: [{ id: 'two' }, { id: 'one' }] }, true).total, 2);
    assert.equal(compareValues(received, { items: [{ id: 'one' }] }, true).total, 1);
    assert.deepEqual(
        compareValues({}, { 'a.b': null, empty: false, x: 0 }).changes.map((x) => x.path),
        ['$["a.b"]', '$.empty', '$.x'],
    );
    assert.equal(compareValues(false, 0).total, 1);
    assert.equal(compareValues('test', { value: 'test' }).total, 1);
    assert.equal(compareValues({}, JSON.parse('{"__proto__":1,"constructor":null}')).total, 2);
    const changes = compareValues([], Array(100).fill(null));
    assert.equal(changes.total, 100);
    assert.equal(changes.changes.length, 50);
});
