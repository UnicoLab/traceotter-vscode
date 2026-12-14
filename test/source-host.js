'use strict';
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

// Run in the disposable VS Code workspace. An optional set of user packages is
// copied only for isolated source analysis, never imported or included in screenshots.
async function sourceHost({ vscode, root, page, until, execute, previews }) {
    const dir = path.join(root, 'packages', 'routing');
    fs.mkdirSync(dir, { recursive: true });
    const write = (name, source) => fs.writeFileSync(path.join(dir, name), source);
    write('__init__.py', '');
    write('contracts.py', 'from typing import TypedDict\nclass State(TypedDict):\n    text: str\n');
    write('helpers.py', 'from langchain_core.prompts import ChatPromptTemplate\n');
    write(
        'agent.py',
        `from langgraph.graph import StateGraph, START, END
from .contracts import State
class RoutingAgent:
    def normalize(self, state: State):
        return {"text": state["text"].strip().upper()}
    def build_graph(self):
        plan = StateGraph(State)
        plan.add_node("normalize", self.normalize)
        plan.add_edge(START, "normalize")
        plan.add_edge("normalize", END)
        return plan
`,
    );
    write(
        'prompts.json',
        JSON.stringify({
            v1: { system: 'Route {text} to the right team.', user_template: 'Ticket {{ text }}' },
        }),
    );
    const pipeline = path.join(root, 'pipelines');
    fs.mkdirSync(pipeline, { recursive: true });
    fs.writeFileSync(
        path.join(pipeline, 'routing.yaml'),
        'steps:\n  - name: normalize\n    agent: routing\n',
    );
    await execute('workbench.action.closeAllEditors');
    async function openAuto(file, title, empty = false) {
        const document = await vscode.workspace.openTextDocument(vscode.Uri.file(file));
        await vscode.window.showTextDocument(document, vscode.ViewColumn.One);
        return until(async () => {
            for (const f of page.frames()) {
                try {
                    if (
                        (await f.locator('#file').count()) &&
                        (await f.locator('#file').textContent()) === title &&
                        (await f.locator('#file').getAttribute('title')) ===
                            vscode.workspace.asRelativePath(document.uri) &&
                        (empty
                            ? await f.locator('#empty').isVisible()
                            : (await f.locator('.node').count()) >= 3)
                    )
                        return f;
                } catch {
                    /* Replaced auto-preview */
                }
            }
        }, 'automatic source preview');
    }
    const frame = await openAuto(path.join(dir, 'agent.py'), 'routing/agent.py');
    assert.match(await frame.locator('#details').innerText(), /normalize\(self, state: State\)/);
    assert.equal(await frame.locator('.edge').count(), 2);
    await frame.getByRole('button', { name: 'Add breakpoint', exact: true }).click();
    const added = await until(
        () =>
            vscode.debug.breakpoints.find(
                (b) =>
                    b.location?.uri.fsPath === path.join(dir, 'agent.py') &&
                    b.location.range.start.line === 4,
            ),
        'class node breakpoint on first statement',
    );
    vscode.debug.removeBreakpoints([added]);
    await frame.locator('[data-tab=prompts]').click();
    assert.match(await frame.locator('#details').innerText(), /Route .* to the right team/);
    await frame.locator('.template-link').first().click();
    await until(
        () => vscode.window.activeTextEditor?.document.fileName.endsWith('prompts.json'),
        'prompt source navigation',
    );
    await frame.locator('[data-tab=architecture]').click();
    await frame.locator('.repo-filter').waitFor({ timeout: 30000 });
    assert.ok(await frame.locator('.repo-overview').isVisible());
    await frame.evaluate(() =>
        Promise.all(
            document
                .getAnimations()
                .filter((a) => a.effect.getTiming().iterations === 1)
                .map((a) => a.finished.catch(() => {})),
        ),
    );
    if (previews)
        await frame.locator('body').screenshot({ scale: 'css', path: path.join(previews, 'overview.png') });
    await frame.getByRole('button', { name: 'Explore this file' }).click();
    assert.match(await frame.locator('#details').innerText(), /contracts.py/);
    assert.match(await frame.locator('#details').innerText(), /routing.yaml/);
    if (previews)
        await frame
            .locator('body')
            .screenshot({ scale: 'css', path: path.join(previews, 'architecture.png') });
    await frame.locator('.repo-filter').fill('contracts.py');
    await frame.locator('.repo-item:visible').first().click();
    assert.match(await frame.locator('.repo-current:visible').innerText(), /contracts.py/);
    await frame.getByRole('button', { name: 'Open source', exact: true }).click();
    await until(
        () => vscode.window.activeTextEditor?.document.fileName.endsWith('contracts.py'),
        'project file navigation',
    );
    await frame.locator('[data-tab=node]').click();
    await frame.locator('#run').click();
    assert.equal(await frame.locator('#target').inputValue(), 'RoutingAgent()');
    await frame.locator('#input-json').click();
    await frame.locator('#input').fill('{"text":"  welcome  "}');
    await frame.locator('#confirm').click();
    await until(
        async () => (await frame.locator('#details').innerText()).includes('WELCOME'),
        'class graph run',
    );
    const helper = await openAuto(path.join(dir, 'helpers.py'), 'helpers.py', true);
    assert.match(await helper.locator('#empty-title').textContent(), /langchain_core/);
    assert.ok(await helper.locator('#neighbor').isVisible());
    console.log('Verified automatic class and import previews, dependency navigation and a class run.');

    const app = path.join(root, 'services', 'tickets', 'src', 'desk');
    fs.mkdirSync(path.join(app, 'domain'), { recursive: true });
    fs.writeFileSync(
        path.join(app, 'domain', 'routing.py'),
        `async def route(ticket):
    if not ticket:
        return ask()
    return await assign(ticket)
def ask():
    return "Which order?"
async def assign(ticket):
    return await summarize(ticket)
async def summarize(ticket):
    return ticket
`,
    );
    fs.writeFileSync(
        path.join(app, 'agent.py'),
        `from desk.domain.routing import route
from my_host import RequestContext, HostedAgent
def read_ticket(ctx):
    return ctx.request
class DeskAgent(HostedAgent):
    def __init__(self, service):
        self.service = service
    async def execute(self, ctx: RequestContext) -> str:
        """Route the incoming support request."""
        ticket = read_ticket(ctx)
        return await route(ticket)
`,
    );
    fs.writeFileSync(
        path.join(app, 'app.py'),
        'from desk.agent import DeskAgent\nagent = DeskAgent(service)\n',
    );
    const hosted = await openAuto(path.join(app, 'app.py'), 'app.py');
    await hosted.locator('[data-id=route]').click();
    assert.match(await hosted.locator('#details').innerText(), /assign/);
    if (previews)
        await hosted.locator('body').screenshot({ scale: 'css', path: path.join(previews, 'calls.png') });
    await hosted.locator('#find').fill('summarize');
    await hosted.locator('#find').press('Enter');
    await until(
        async () => (await hosted.locator('#details').innerText()).includes('summarize(ticket)'),
        'call search beyond the visible neighborhood',
    );
    await hosted.getByRole('button', { name: 'Add breakpoint', exact: true }).click();
    await until(
        () =>
            vscode.debug.breakpoints.some(
                (b) =>
                    b.location?.uri.fsPath.endsWith('routing.py') &&
                    b.location.range.start.line ===
                        fs
                            .readFileSync(path.join(app, 'domain', 'routing.py'), 'utf8')
                            .split('\n')
                            .findIndex((line) => line.trim() === 'return ticket'),
            ),
        'breakpoint in imported function',
    );
    await hosted.getByRole('button', { name: 'Back to entry', exact: true }).click();
    assert.match(await hosted.locator('#details').innerText(), /RequestContext/);
    console.log('Verified hosted agent call graph, cross-module search and breakpoint placement.');

    const configured = process.env.AGENT_GRAPH_TEST_SOURCES;
    if (!configured) return;
    const folders = JSON.parse(configured);
    let count = 0;
    for (const [i, folder] of folders.entries()) {
        for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
            if (!entry.isDirectory()) continue;
            const source = path.join(folder, entry.name);
            if (!fs.existsSync(path.join(source, 'agent.py'))) continue;
            const destination = path.join(root, 'local-' + i, 'agents', entry.name);
            fs.mkdirSync(destination, { recursive: true });
            for (const file of fs.readdirSync(source, { withFileTypes: true })) {
                if (file.isFile() && (file.name.endsWith('.py') || file.name === 'pyproject.toml'))
                    fs.copyFileSync(path.join(source, file.name), path.join(destination, file.name));
            }
            const agent = await openAuto(path.join(destination, 'agent.py'), entry.name + '/agent.py');
            assert.ok((await agent.locator('.edge').count()) >= 2);
            assert.ok((await agent.locator('#details .link').count()) >= 1);
            assert.equal(await agent.locator('#empty').isVisible(), false);
            count++;
        }
    }
    const extra = process.env.AGENT_GRAPH_TEST_HOST_PACKAGE;
    if (extra) {
        const { src, entries } = JSON.parse(extra);
        const dst = path.join(root, 'local-host', 'src');
        fs.cpSync(src, dst, {
            recursive: true,
            filter: (f) =>
                fs.lstatSync(f).isDirectory() || (!fs.lstatSync(f).isSymbolicLink() && f.endsWith('.py')),
        });
        for (const relative of entries) {
            const file = path.join(dst, relative);
            const title =
                path.basename(file) === 'agent.py'
                    ? path.basename(path.dirname(file)) + '/agent.py'
                    : path.basename(file);
            const view = await openAuto(file, title);
            assert.match(await view.locator('#subtitle').innerText(), /Python calls/);
            const total = Number((await view.locator('#counts').innerText()).split(' of ')[1]?.split(' ')[0]);
            assert.ok(total > 5);
            await view.locator('[data-tab=architecture]').click();
            await view.locator('.repo-filter').waitFor({ timeout: 30000 });
            await view.getByRole('button', { name: 'Explore this file' }).click();
            assert.ok((await view.locator('.repo-context .repo-item').count()) > 0);
            console.log('Verified ' + total + ' navigable functions in a supplied host entry point.');
        }
    }
    console.log(
        'Verified automatic source previews, edges and source links across ' +
            count +
            ' supplied agent modules.',
    );
}
module.exports = sourceHost;
