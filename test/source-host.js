'use strict';
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

// All files and services below are synthetic and live in the disposable test workspace.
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
    const service = path.join(root, 'services', 'tickets');
    fs.writeFileSync(
        path.join(service, 'pyproject.toml'),
        '[project]\nname = "desk"\n[build-system]\nbuild-backend="setuptools.build_meta"\n',
    );
    fs.writeFileSync(
        path.join(service, 'Dockerfile'),
        `FROM python AS build
COPY pyproject.toml uv.lock ./
COPY src/ src/
RUN uv sync --frozen --no-editable
FROM python AS runtime
COPY --from=build /workspace/.venv /app/.venv
COPY settings.yaml ./
EXPOSE 8080
CMD ["uvicorn", "desk.service:app", "--port", "8080"]
`,
    );
    fs.writeFileSync(
        path.join(service, 'settings.yaml'),
        `oidc:
  issuer: issuer.invalid
proxy_media:
  base_url: media.invalid
proxy_queue:
  base_url: issuer.invalid
support:
  prompts:
    reply_system: |
      Answer {{ ticket }} using only the supplied policy.
`,
    );
    fs.writeFileSync(
        path.join(app, 'service.py'),
        `from desk.agent import DeskAgent
settings = load_settings()
client = ModelAuthManager(settings)
model = ChatOpenAI(auth=client)
agent = DeskAgent(model)
tokens = IdentityTokenCreator(settings.oidc)
registry = RegistryClient(tokens)
auth = Authentication(registry, TokenInspector())
queue = EventQueue(timeout=settings.proxy_queue.timeout)
handler = RequestHandler(auth=auth, agent=agent, queue=queue, state=RedisClient())
app = FastAPI()
app.include_router(build_routes(handler))
`,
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

    await hosted.locator('#find').clear();
    await hosted.locator('[data-tab=prompts]').click();
    assert.match(await hosted.locator('#details').innerText(), /supplied policy/);
    await hosted.locator('[data-tab=architecture]').click();
    await hosted.locator('.deploy-entry').click({ timeout: 30000 });
    await hosted.locator('.component-select').waitFor();
    assert.match(await hosted.locator('#details').innerText(), /uv.lock/);
    await hosted.locator('[data-id=launch]').click();
    assert.match(await hosted.locator('#details').innerText(), /desk.service:app/);
    const capture = async (name) => {
        if (!previews) return;
        await hosted.evaluate(() =>
            Promise.all(
                document
                    .getAnimations()
                    .filter((a) => a.effect.getTiming().iterations === 1)
                    .map((a) => a.finished.catch(() => {})),
            ),
        );
        await hosted.locator('body').screenshot({ scale: 'css', path: path.join(previews, name + '.png') });
    };
    await capture('deployment');
    await hosted.locator('.evidence-card .evidence').first().click();
    await until(
        () =>
            vscode.window.activeTextEditor?.document.fileName.endsWith('Dockerfile') &&
            vscode.window.activeTextEditor.selection.start.line === 8,
        'container launch source',
    );
    await hosted.locator('[data-lane=Request]').click();
    await hosted.locator('[data-id=handler]').click();
    assert.match(await hosted.locator('#details').innerText(), /Request auth/);
    await capture('request');
    await hosted.locator('[data-lane=Access]').click();
    await hosted.locator('[data-id=proxy]').click();
    assert.match(await hosted.locator('#details').innerText(), /Only timeout reads/);
    assert.doesNotMatch(await hosted.locator('#details').innerText(), /issuer.invalid|media.invalid/);
    await capture('access');
    await hosted.locator('[data-lane=Services]').click();
    assert.ok(await hosted.locator('[data-id=modelAuth]').isVisible());
    console.log(
        'Verified package checks, launch navigation, service wiring, proxy evidence and settings prompts.',
    );
}
module.exports = sourceHost;
