'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const version = require('../scripts/build-version');

test('release versions advance with the workflow number and are stable on retries', () => {
    assert.equal(version('0.2.0', '1'), '0.2.1');
    assert.equal(version('1.10.0', '42'), '1.10.42');
    assert.equal(version('1.10.0', '42'), version('1.10.0', '42'));
    for (const bad of [undefined, '0', '-1', '03', '1.2', '1\n2']) {
        assert.throws(() => version('0.2.0', bad));
    }
    assert.throws(() => version('0.2.5', '12'));
});
