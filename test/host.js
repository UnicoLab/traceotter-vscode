'use strict';
const vscode = require('vscode');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright-core');

async function until(fn, label, timeout = 20000) {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
        const result = await fn();
        if (result) return result;
        await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw Error('Timed out waiting for ' + label);
}

async function checkBreakpoint(frame, doc) {
    const line = doc
        .getText()
        .split('\n')
        .findIndex((line) => line.includes('"topic": "returns"'));
    const bp = new vscode.SourceBreakpoint(new vscode.Location(doc.uri, new vscode.Position(line, 0)));
    vscode.debug.addBreakpoints([bp]);
    let value,
        ended = false;
    const tracker = vscode.debug.registerDebugAdapterTrackerFactory('debugpy', {
        createDebugAdapterTracker: (session) => ({
            async onDidSendMessage(event) {
                if (event.type === 'event' && event.event === 'stopped') {
                    const threadId = event.body.threadId;
                    const { stackFrames } = await session.customRequest('stackTrace', { threadId });
                    value = (
                        await session.customRequest('evaluate', {
                            expression: 'question',
                            frameId: stackFrames[0].id,
                        })
                    ).result;
                    await session.customRequest('continue', { threadId });
                }
            },
        }),
    });
    const termination = vscode.debug.onDidTerminateDebugSession((s) => {
        if (s.name === 'TraceOtter · agent') ended = true;
    });
    try {
        await frame.locator('#debug').click();
        await frame.locator('#confirm').click();
        await until(() => ended, 'Python Debugger completion', 60000);
        assert.match(value, /Can I return my order/);
        console.log('Verified a breakpoint, live Python value and debugger completion.');
    } finally {
        termination.dispose();
        tracker.dispose();
        vscode.debug.removeBreakpoints([bp]);
    }
}

async function run() {
    const root = process.env.AGENT_GRAPH_TEST_ROOT;
    const previews = process.env.AGENT_GRAPH_TEST_PREVIEWS;
    const extension = vscode.extensions.getExtension('UnicoLab.agent-graph-studio');
    assert.ok(extension);
    assert.ok(extension.extensionPath.includes('extensions'));
    await extension.activate();
    const execute = (cmd, ...args) => vscode.commands.executeCommand(cmd, ...args);
    await execute('workbench.action.closeSidebar');
    await execute('workbench.action.closeAuxiliaryBar');
    const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(path.join(root, 'support.py')));
    const browser = await chromium.connectOverCDP(
        'http://127.0.0.1:' + process.env.AGENT_GRAPH_TEST_CDP_PORT,
    );
    // Attach before activation creates the webview, so Playwright can observe its navigation.
    await vscode.window.showTextDocument(doc);
    let frame = await until(async () => {
        for (const page of browser.contexts()[0].pages()) {
            for (const f of page.frames()) {
                try {
                    if (await f.locator('#stage').count()) return f;
                } catch {
                    /* navigating */
                }
            }
        }
    }, 'Agent Graph webview');
    const page = frame.page();
    page.setDefaultTimeout(4500);
    const shot = async (name, selector = 'body') => {
        if (!previews) return;
        await frame.locator(selector).screenshot({ scale: 'css', path: path.join(previews, name + '.png') });
    };
    const click = (sel) => frame.locator(sel).click({ timeout: 6000 });
    const details = () => frame.locator('#details').innerText();
    try {
        await until(async () => (await frame.locator('.node').count()) === 7, 'seven visible nodes');
        assert.equal(await frame.locator('.edge').count(), 9);
        assert.equal(await frame.locator('.edge.conditional').count(), 5);
        assert.ok(!fs.existsSync(path.join(root, 'imported')));
        await page.setViewportSize({ width: 1420, height: 1010 });
        await click('[data-id=draft_reply]');
        assert.match(await details(), /Use only this policy/);
        await click('#fit');
        await shot('narrow');
        await click('#details .link');
        await until(
            () =>
                vscode.window.activeTextEditor?.document === doc &&
                doc
                    .lineAt(vscode.window.activeTextEditor.selection.active.line)
                    .text.includes('def draft_reply'),
            'go to source',
        );
        const edit = new vscode.WorkspaceEdit();
        const pos = doc.positionAt(doc.getText().indexOf('"lookup_policy", "draft_reply"'));
        edit.replace(doc.uri, new vscode.Range(pos, pos.translate(0, 15)), '"missing_step"');
        await vscode.workspace.applyEdit(edit);
        await until(
            () => vscode.languages.getDiagnostics(doc.uri).some((d) => d.message.includes('missing_step')),
            'live unsaved diagnostics',
        );
        await click('#load');
        await click('#confirm');
        await until(
            async () => (await frame.locator('#message').innerText()).includes('Save the agent'),
            'dirty document guard',
        );
        await execute('workbench.action.files.revert', { resource: doc.uri });
        if (doc.isDirty) {
            const restore = new vscode.WorkspaceEdit();
            restore.replace(
                doc.uri,
                new vscode.Range(doc.positionAt(0), doc.positionAt(doc.getText().length)),
                fs.readFileSync(doc.uri.fsPath, 'utf8'),
            );
            await vscode.workspace.applyEdit(restore);
            await doc.save();
        }
        await until(
            () => !vscode.languages.getDiagnostics(doc.uri).some((d) => d.source === 'Agent Graph'),
            'source recovery',
        );
        assert.ok(!fs.existsSync(path.join(root, 'imported')));
        await click('[data-tab=state]');
        await frame
            .getByRole('button', { name: /policy str/ })
            .first()
            .click({ timeout: 5000 });
        assert.equal(await frame.locator('.node:not(.faded)').count(), 2);
        await click('[data-tab=node]');
        await click('#load');
        await click('#confirm');
        await until(
            async () => (await frame.locator('#subtitle').innerText()).includes('Runtime'),
            'runtime graph',
        );
        assert.ok(fs.existsSync(path.join(root, 'imported')));
        console.log(
            'Verified source, navigation, diagnostics, state lineage, import boundary and runtime inspection.',
        );
        await click('#run');
        await frame.locator('#input').fill('{');
        await click('#confirm');
        assert.ok(await frame.locator('#invalid').isVisible());
        await frame.locator('#input').fill('{"question":"Can I return my order?"}');
        await click('#confirm');
        await until(async () => (await details()).includes('Run complete'), 'completed trace');
        assert.match(await details(), /30 days/);
        assert.match(await frame.locator('[data-id=draft_reply]').innerText(), /2 visits/i);
        await frame.getByLabel('Filter recorded calls').selectOption('model');
        assert.equal(await frame.locator('.call').count(), 2);
        await click('[data-tab=prompts]');
        assert.match(await details(), /Can I return my order/);
        await click('#back');
        assert.match(await details(), /next_step/);
        await click('#back');
        assert.match(await details(), /State updates/i);
        await page.setViewportSize({ width: 2020, height: 1010 });
        await click('[data-id=draft_reply]');
        await click('#fit');
        await shot('studio');
        await click('[data-tab=prompts]');
        await shot('prompts');
        await click('[data-id=draft_reply]');
        await frame.locator('#details .chip').nth(1).click();
        await shot('trace');
        assert.equal(await frame.locator('#details .node').count(), 0);
        assert.match(await details(), /attempts/);
        await click('#result');
        await frame.getByLabel('Filter recorded calls').selectOption('node');
        assert.equal(await frame.locator('.call').count(), 6);
        await shot('timeline');
        await click('[data-id=review]');
        const workbench = vscode.workspace.getConfiguration('workbench');
        await workbench.update('colorTheme', 'Default Light Modern', vscode.ConfigurationTarget.Global);
        await until(
            () => frame.locator('body').evaluate((b) => b.classList.contains('vscode-light')),
            'light theme',
        );
        await shot('light');
        await workbench.update('colorTheme', undefined, vscode.ConfigurationTarget.Global);
        await frame.locator('#find').fill('policy');
        assert.ok((await frame.locator('.node.no-match').count()) > 0);
        await frame.locator('#find').clear();
        console.log('Verified model messages, repeated node visits, state updates and final output.');
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await click('[data-id=draft_reply]');
        assert.equal(
            await frame
                .locator('[data-id=draft_reply]')
                .evaluate((el) => el.getAnimations().filter((a) => a.id === 'focus').length),
            0,
        );
        await page.emulateMedia({ reducedMotion: 'no-preference' });
        await click('[data-tab=routes]');
        assert.match(await details(), /retry/);
        assert.match(await details(), /Returned/i);
        await shot('routes');
        await click('#replay');
        await until(async () => (await frame.locator('.node.playing').count()) === 1, 'replay focus');
        await click('#replay');
        if (process.env.AGENT_GRAPH_TEST_DEBUG === '1') await checkBreakpoint(frame, doc);
        async function openExample(name) {
            await execute('workbench.action.closeAllEditors');
            await execute('workbench.action.closePanel');
            await execute('workbench.action.closeSidebar');
            await execute('workbench.action.closeAuxiliaryBar');
            const uri = vscode.Uri.file(path.join(root, name + '.py'));
            await vscode.window.showTextDocument(
                await vscode.workspace.openTextDocument(uri),
                vscode.ViewColumn.One,
            );
            await execute('agentGraph.open', uri);
            frame = await until(async () => {
                for (const f of page.frames()) {
                    try {
                        if (
                            (await f.locator('#file').count()) &&
                            (await f.locator('#file').textContent()) === name + '.py' &&
                            (await f.locator('.node').count())
                        )
                            return f;
                    } catch {
                        /* disposed frame */
                    }
                }
            }, 'webview for ' + name);
            await until(
                () => frame.locator('.otter').evaluate((img) => img.naturalWidth > 0),
                'TraceOtter icon',
            );
        }
        await openExample('research');
        await click('#run');
        await frame.locator('#profile').check();
        await click('#confirm');
        await until(async () => (await details()).includes('Run complete'), 'retrieval run');
        await click('[data-tab=rag]');
        assert.equal(await frame.locator('.document-card').count(), 2);
        await frame.getByText('Add references', { exact: true }).click();
        await frame
            .locator('#rows')
            .fill(fs.readFileSync(path.resolve(__dirname, '../examples/references.json'), 'utf8'));
        await frame.getByText('Apply references', { exact: true }).click();
        assert.match(await details(), /50% → 100%/);
        await frame.locator('.document-card summary').nth(1).click();
        await shot('rag');
        assert.equal(
            await frame.locator('#details').evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
            true,
        );
        if (process.env.TRACEOTTER_TOUR) await require('./tour')(frame, process.env.TRACEOTTER_TOUR);
        await frame.getByText('Open source chunk 1', { exact: true }).click();
        assert.equal(await frame.locator('.document-card').count(), 6);
        await shot('chunks');
        await frame.getByLabel('Document stage').selectOption('1');
        assert.equal(await frame.locator('.document-card').count(), 4);
        await frame.getByLabel('Ranking cutoff').selectOption('1');
        assert.match(await frame.locator('#quality').innerText(), /50%/);
        await click('[data-tab=resources]');
        assert.match(await details(), /SQLite · opened/);
        assert.match(await details(), /PolicyRetriever/);
        await shot('resources');
        await click('[data-tab=performance]');
        assert.match(await details(), /Traced Python heap/);
        assert.ok((await frame.locator('.allocation').count()) > 0);
        await shot('performance');
        await frame.locator('.allocation').first().click();
        await until(
            () => vscode.window.activeTextEditor?.document.fileName.endsWith('research.py'),
            'allocation source',
        );
        await click('#run');
        await frame.locator('#input').fill('{"question":"unicorns"}');
        await click('#confirm');
        await until(
            async () =>
                (await details()).includes('Run complete') &&
                (await details()).includes('No matching policy'),
            'empty result run',
        );
        await click('#alerts');
        assert.match(await details(), /returned no documents/);
        console.log(
            'Verified retrieval metrics, reranking, chunks, database events, allocation links and an empty-result warning.',
        );
        await openExample('approval');
        await click('#run');
        assert.ok(await frame.locator('#interactive').isChecked());
        await click('#confirm');
        await frame.locator('#resume').waitFor();
        await shot('approval');
        await frame.locator('#resume-value').fill('true');
        await click('#resume-form .primary');
        await until(
            async () => (await details()).includes('Draft approved locally.'),
            'in-memory interrupt resume',
        );
        assert.ok(await frame.locator('#alerts').isHidden());
        console.log('Verified interrupt, resume and routing in a single Python process.');
        if (process.env.AGENT_GRAPH_TEST_TEAMS === '1') {
            for (const [name, target] of [
                ['deep_agent', 'policy-expert'],
                ['swarm', 'billing'],
                ['supervisor', 'reviewer'],
            ]) {
                await openExample(name);
                await click('#run');
                await click('#confirm');
                await until(async () => (await details()).includes('Run complete'), name + ' run');
                await click('[data-tab=routes]');
                assert.match(await details(), new RegExp(target));
                assert.equal(await frame.locator('.handoff').count(), 1);
                assert.ok(await frame.locator('#alerts').isHidden());
                await shot(name);
                await click('#team');
                assert.ok((await frame.locator('.node').count()) > 4);
                await click('#team');
                assert.equal(await frame.locator('.member').count(), 2);
            }
            console.log('Verified Deep Agents, swarm and supervisor handoffs in the installed extension.');
        }
        await require('./source-host')({ vscode, root, page, until, execute, previews });
    } catch (e) {
        if (process.env.AGENT_GRAPH_TEST_SOURCES || frame.isDetached()) throw e;
        console.log((await frame.locator('body').innerText()).slice(0, 1800));
        console.error(e);
        if (previews)
            await page.screenshot({ path: path.join(previews, 'failure.png'), scale: 'css' }).catch(() => {});
        throw e;
    }
}
module.exports = { run };
