'use strict';
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

module.exports = async function guided({ frame, root, click, labButton, labField, shot, until }) {
    const confirm = (name) => labButton(name, '#lab-dialog');
    const flow = frame.locator('#lab-dialog');
    const folder = path.join(root, 'datasets');
    const disk = path.join(folder, 'support-contract.traceotter.jsonl');
    const input = frame.locator('#point-input-fields').getByLabel('$.question', { exact: true });
    const expected = frame.locator('#point-expected-fields');
    await click('[data-tab=tests]');
    await labButton('Dataset');
    await labButton('Create data point');
    assert.equal(fs.existsSync(folder), false);
    await labField('Data point name').fill('Review returns');
    await input.fill('Can I return an unused item?');
    await shot('point-input');
    await confirm('Next · Expected output');
    await expected.getByLabel('Add field to $', { exact: true }).selectOption('topic');
    await expected.getByLabel('$.topic', { exact: true }).fill('returns');
    await click('.point-rules summary');
    await labField('Must visit').selectOption('review');
    await labField('Max duration · ms').fill('10000');
    await labField('Reviewer notes').fill('Check the policy before answering.');
    await shot('point-expected');
    await confirm('Next · Storage');
    await labField('Dataset name').fill('Support contract');
    await labField('Storage format').selectOption('yaml');
    assert.match(await flow.innerText(), /support-contract\.traceotter\.yaml/);
    await labField('Storage format').selectOption('jsonl');
    assert.match(await flow.innerText(), /support-contract\.traceotter\.jsonl/);
    await labField('Add another after saving').check();
    await shot('point-save');
    await confirm('Save data point');
    await until(() => fs.existsSync(disk), 'new project dataset');
    await labField('Data point name').fill('Delivery handoff');
    await input.fill('Is my parcel delayed?');
    await confirm('Next · Expected output');
    await labField('Success criterion').selectOption('phrase');
    await labField('Answer contains').fill('specialist');
    await labField('Output field').fill('reply');
    await confirm('Next · Storage');
    await confirm('Save data point');
    await flow.waitFor({ state: 'hidden' });
    const rows = fs
        .readFileSync(disk, 'utf8')
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l));
    assert.equal(rows.length, 2);
    assert.deepEqual(rows[0].expected, { topic: 'returns' });
    assert.equal(rows[1].checks.contains, 'specialist');
    assert.equal(rows[1].id, 'delivery-handoff');
    assert.equal(await frame.locator('#playback').isVisible(), false);
    await frame.locator('.lab-case').last().getByRole('button', { name: 'Duplicate' }).click();
    await confirm('Next · Expected output');
    await confirm('Next · Storage');
    assert.match(await flow.innerText(), /also used by delivery-handoff/);
    await confirm('Cancel');
    await labButton('Clear lab');
    await confirm('Clear lab');
    await labButton('Browse project');
    await confirm('Review file');
    await confirm('Apply to panel');
    assert.equal(await frame.locator('.lab-case').count(), 2);
    await labButton('Run suite');
    await confirm('Start suite');
    await until(
        async () => (await frame.locator('.lab-status.Pass').count()) === 2,
        'created data points passing',
        40000,
    );
    await click('[data-tab=trace]');
    await labButton('Create from trace');
    assert.match(await input.inputValue(), /delayed/);
    await confirm('Cancel');
    await click('[data-tab=tests]');
    await labButton('Dataset');
    await labButton('Paste more');
    await labField('Dataset contents').fill(
        '{"id":"packing","input":{"question":"Help with packaging"},"output":{"topic":"other"},"match":"subset"}',
    );
    assert.equal(await labField('Dataset format').inputValue(), 'jsonl');
    await confirm('Apply to panel');
    assert.equal(await frame.locator('.lab-case').count(), 3);
    await frame.getByLabel('Search data points').fill('packaging');
    assert.equal(await frame.locator('.lab-case:visible').count(), 1);
    assert.equal(fs.readFileSync(disk, 'utf8').trim().split('\n').length, 2);
    await labButton('Save dataset');
    await confirm('Save dataset');
    await flow.waitFor({ state: 'hidden' });
    assert.equal(fs.readFileSync(disk, 'utf8').trim().split('\n').length, 3);
    console.log(
        'Verified guided creation without running, project JSONL, duplicate warning, reload, suite and trace import.',
    );
};
