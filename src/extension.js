'use strict';
const vscode = require('vscode');
const path = require('node:path');
const { collect, interpreter, trusted } = require('./python');
const { page } = require('./webview');
const { invoke, validateRequest } = require('./runtime');
const { debug } = require('./debug');
const { entries } = require('./discovery');
const { window, workspace, commands } = vscode;

const isSource = (doc) => doc?.uri.scheme === 'file' && doc.languageId === 'python';
const candidate = (source) =>
    /\b(?:StateGraph|MessageGraph|create_agent|create_react_agent|RunnableSequence|entrypoint)\s*\(|(?:from|import)\s+lang(?:graph|chain\w*)\b[\s\S]*\|/.test(
        source,
    );
const label = (g) => g.symbol + (g.factory ? '()' : '');
const folderOf = (uri) => workspace.getWorkspaceFolder(uri);
const cwdOf = (uri) => folderOf(uri)?.uri.fsPath || path.dirname(uri.fsPath);
const config = (uri) => workspace.getConfiguration('agentGraph', uri);
const report = (e) => window.showErrorMessage('Agent Graph Studio · ' + e.message);

class Studio {
    constructor(ctx, doc, closed, automatic, action, preferred) {
        this.ctx = ctx;
        this.uri = doc.uri;
        this.action = action;
        this.preferred = preferred;
        this.generation = 0;
        this.watched = new Set([this.uri.fsPath]);
        this.diagnostics = vscode.languages.createDiagnosticCollection();
        this.origin = window.activeTextEditor?.viewColumn || vscode.ViewColumn.One;
        this.panel = window.createWebviewPanel(
            'agentGraph.studio',
            path.basename(this.uri.fsPath) + ' · Graph',
            { viewColumn: vscode.ViewColumn.Beside, preserveFocus: automatic },
            {
                enableScripts: true,
                retainContextWhenHidden: true,
                localResourceRoots: [vscode.Uri.joinPath(ctx.extensionUri, 'media')],
            },
        );
        this.panel.onDidDispose(() => {
            this.closed = true;
            this.read?.abort();
            this.job?.abort();
            clearTimeout(this.timer);
            this.diagnostics.dispose();
            closed();
        });
        this.panel.webview.onDidReceiveMessage((m) =>
            this.receive(m).catch((e) => this.send({ type: 'error', message: e.message })),
        );
        this.panel.webview.html = page(ctx, this.panel.webview);
    }

    send(m) {
        if (!this.closed) void this.panel.webview.postMessage(m);
    }

    show(action, preferred) {
        this.panel.reveal(this.panel.viewColumn);
        if (preferred) {
            this.preferred = preferred;
            this.action = action;
            return this.refresh();
        }
        if (!action) return;
        if (!this.result) this.action = action;
        else this.send({ type: 'configure', action });
    }

    select(editor) {
        if (!this.result || !editor || !this.watched.has(editor.document.uri.fsPath)) return;
        this.send({ type: 'cursor', file: editor.document.uri.fsPath, line: editor.selection.active.line });
    }

    changed() {
        this.stale = true;
        this.read?.abort();
        this.generation++;
        clearTimeout(this.timer);
        if (this.job)
            this.send({
                type: 'warning',
                message: 'Source changed. The trace refers to the saved version. Refresh after this run.',
            });
        else this.timer = setTimeout(() => this.refresh(), 320);
    }

    async refresh() {
        if (this.job || this.closed) return;
        clearTimeout(this.timer);
        this.read?.abort();
        const abort = (this.read = new AbortController());
        const gen = ++this.generation;
        this.stale = true;
        try {
            const doc = await workspace.openTextDocument(this.uri);
            const python = await interpreter(this.uri);
            if (abort.signal.aborted) return;
            const cwd = cwdOf(this.uri);
            const buffers = {};
            for (const file of workspace.textDocuments) {
                if (
                    isSource(file) &&
                    file.isDirty &&
                    file !== doc &&
                    file.getText().length < 600000 &&
                    folderOf(file.uri) === folderOf(doc.uri)
                )
                    buffers[file.uri.fsPath] = file.getText();
            }
            const result = await collect(python, ['-I', '-S', this.ctx.asAbsolutePath('python/preview.py')], {
                cwd,
                input: JSON.stringify({ path: this.uri.fsPath, root: cwd, source: doc.getText(), buffers }),
                signal: abort.signal,
            });
            if (gen !== this.generation || this.closed) return;
            this.result = result;
            this.runtime = undefined;
            this.stale = false;
            this.watched = new Set([this.uri.fsPath, ...(result.watched || [])]);
            const issues = result.graphs.flatMap((g) => g.issues);
            if (result.error) issues.push({ message: result.error, line: result.line, level: 'error' });
            this.diagnostics.set(
                this.uri,
                issues.map((i) => {
                    const severity = {
                        error: vscode.DiagnosticSeverity.Error,
                        warning: vscode.DiagnosticSeverity.Warning,
                        information: vscode.DiagnosticSeverity.Information,
                    }[i.level];
                    const diagnostic = new vscode.Diagnostic(
                        doc.lineAt(Math.min(i.line, doc.lineCount - 1)).range,
                        i.message,
                        severity,
                    );
                    diagnostic.source = 'Agent Graph';
                    return diagnostic;
                }),
            );
            this.send({
                type: 'preview',
                file: path.basename(this.uri.fsPath),
                python,
                ...result,
                action: this.action,
                preferred: this.preferred,
            });
            this.action = this.preferred = undefined;
            this.select(window.activeTextEditor);
        } catch (e) {
            if (!abort.signal.aborted && gen === this.generation)
                this.send({
                    type: 'error',
                    message: 'Unable to read Python source. Check agentGraph.pythonPath. ' + e.message,
                });
        }
    }

    async receive(m) {
        switch (m.type) {
            case 'ready':
            case 'refresh':
                return this.refresh();
            case 'stop':
                this.job?.abort();
                return;
            case 'source': {
                const graph = this.result?.graphs.find((g) => label(g) === m.target);
                const runtime = this.runtime && label(this.runtime) === m.target ? this.runtime : undefined;
                const point =
                    m.edge !== undefined
                        ? graph?.edges[m.edge]
                        : graph?.nodes.find((n) => n.id === m.id && Number.isInteger(n.line)) ||
                          runtime?.nodes.find((n) => n.id === m.id);
                if (!Number.isInteger(point?.line)) return;
                const file = point.file || this.uri.fsPath;
                const relative = path.relative(cwdOf(this.uri), file);
                const local =
                    relative.endsWith('.py') &&
                    !path.isAbsolute(relative) &&
                    !relative.startsWith('..' + path.sep);
                if (!this.watched.has(file) && !local) return;
                const doc = await workspace.openTextDocument(vscode.Uri.file(file));
                const start = doc.lineAt(Math.min(point.line, doc.lineCount - 1)).range.start;
                await window.showTextDocument(doc, {
                    viewColumn: this.origin,
                    selection: new vscode.Range(start, start),
                    preview: false,
                });
                return;
            }
            case 'execute':
                return this.execute(m);
        }
    }

    async execute(m) {
        trusted();
        if (this.job) return;
        const request = validateRequest(m, this.uri.fsPath);
        const blockUnsaved = () => {
            if (this.stale || !this.result) throw Error('Wait for a fresh source preview or choose Refresh.');
            if (workspace.textDocuments.some((doc) => doc.isDirty && this.watched.has(doc.uri.fsPath)))
                throw Error('Save the agent and its imported files before loading, running or debugging.');
        };
        blockUnsaved();
        const abort = (this.job = new AbortController());
        this.send({ type: 'busy', action: m.action, target: m.target });
        try {
            const python = await interpreter(this.uri);
            if (abort.signal.aborted) return;
            blockUnsaved();
            const script = this.ctx.asAbsolutePath('python/runtime.py');
            const cwd = cwdOf(this.uri);
            if (m.action === 'debug') {
                await debug(folderOf(this.uri), cwd, python, script, request, this.ctx);
                this.send({
                    type: 'warning',
                    message: 'Debugger started. Inspect breakpoints and output in VS Code.',
                });
            } else {
                await invoke(python, script, request, {
                    cwd,
                    seconds: config(this.uri).get('timeoutSeconds', 180),
                    signal: abort.signal,
                    onEvent: (event) => {
                        if (event.type === 'graph') this.runtime = event.graph;
                        this.send(event);
                    },
                });
            }
        } catch (e) {
            this.send({ type: 'error', message: e.message });
        } finally {
            this.job = undefined;
            this.send({ type: 'done' });
        }
    }
}

function activate(ctx) {
    const panels = new Map(),
        dismissed = new Set();
    function listen(item) {
        ctx.subscriptions.push(item);
    }
    function command(name, fn) {
        listen(
            commands.registerCommand('agentGraph.' + name, (...args) =>
                Promise.resolve()
                    .then(() => fn(...args))
                    .catch(report),
            ),
        );
    }
    async function open(uri, action, automatic = false, preferred) {
        trusted();
        if (!uri) {
            const active = [...panels.values()].find((s) => s.panel.active);
            if (active) return active.show(action);
            uri = window.activeTextEditor?.document.uri;
        }
        if (!uri || uri.scheme !== 'file' || !uri.fsPath.endsWith('.py')) return pick(action);
        const doc = await workspace.openTextDocument(uri);
        const key = uri.toString();
        if (automatic && (dismissed.has(key) || panels.has(key) || window.activeTextEditor?.document !== doc))
            return;
        if (panels.has(key)) return panels.get(key).show(action, preferred);
        dismissed.delete(key);
        const studio = new Studio(
            ctx,
            doc,
            () => {
                panels.delete(key);
                dismissed.add(key);
            },
            automatic,
            action,
            preferred,
        );
        panels.set(key, studio);
    }
    async function pick(action) {
        trusted();
        if (!workspace.workspaceFolders?.length) {
            const choice = await window.showOpenDialog({ canSelectMany: false, filters: { Python: ['py'] } });
            if (choice?.[0]) return open(choice[0], action);
            return;
        }
        const exclude = '**/{.*,*venv*,env,node_modules,site-packages,build,dist,__pycache__}/**';
        const [uris, configs] = await Promise.all([
            workspace.findFiles('**/*.py', exclude, 3000),
            workspace.findFiles('**/langgraph.json', exclude, 40),
        ]);
        const files = new Map(uris.map((uri) => [uri.fsPath, uri]));
        const configured = await Promise.all(
            configs.map(async (config) => {
                try {
                    if ((await workspace.fs.stat(config)).size > 500000) return [];
                    const text = Buffer.from(await workspace.fs.readFile(config)).toString('utf8');
                    return entries(text, config.fsPath, files).map(({ name, symbol, file }) => ({
                        label: '$(type-hierarchy) ' + name,
                        description: workspace.asRelativePath(files.get(file)) + ':' + symbol,
                        uri: files.get(file),
                        symbol,
                    }));
                } catch {
                    return [];
                } // A malformed config should not hide Python files.
            }),
        );
        const items = [
            ...configured.flat(),
            ...uris.map((uri) => ({
                label: path.basename(uri.fsPath),
                description: workspace.asRelativePath(uri),
                uri,
            })),
        ];
        const choice = await window.showQuickPick(items, {
            matchOnDescription: true,
            placeHolder: 'Choose a Python entry point to inspect',
        });
        if (choice) return open(choice.uri, action, false, choice.symbol);
    }
    command('open', (uri) => open(uri));
    command('pick', () => pick());
    for (const action of ['load', 'run', 'debug']) command(action, (uri) => open(uri, action));
    command('example', async () => {
        trusted();
        const chosen = await window.showQuickPick(
            [
                {
                    label: 'Support workflow',
                    description: 'Conditional routes and a retry loop',
                    name: 'support.py',
                },
                {
                    label: 'Tool agent',
                    description: 'Scripted chat model with a local tool',
                    name: 'tool_agent.py',
                },
                {
                    label: 'Prompt chain',
                    description: 'Prompt, chat model and output parser',
                    name: 'chain.py',
                },
            ],
            { placeHolder: 'Create a key-free example in your project' },
        );
        if (!chosen) return;
        const folder = workspace.workspaceFolders?.[0]?.uri;
        const file = await window.showSaveDialog({
            defaultUri: folder && vscode.Uri.joinPath(folder, chosen.name),
            filters: { Python: ['py'] },
        });
        if (!file) return;
        await workspace.fs.copy(vscode.Uri.joinPath(ctx.extensionUri, 'examples', chosen.name), file, {
            overwrite: true,
        });
        await window.showTextDocument(await workspace.openTextDocument(file));
        await open(file);
    });
    function active(editor) {
        const doc = editor?.document;
        const detected = isSource(doc) && candidate(doc.getText());
        void commands.executeCommand('setContext', 'agentGraph.detected', !!detected);
        if (detected && config(doc.uri).get('autoShowGraph', false))
            open(doc.uri, undefined, true).catch(report);
    }
    listen(window.onDidChangeActiveTextEditor(active));
    listen(
        window.onDidChangeTextEditorSelection((e) => {
            for (const panel of panels.values()) panel.select(e.textEditor);
        }),
    );
    listen(
        workspace.onDidChangeTextDocument((e) => {
            if (!e.contentChanges.length || !isSource(e.document)) return;
            for (const panel of panels.values())
                if (panel.watched.has(e.document.uri.fsPath)) panel.changed();
        }),
    );
    listen(
        workspace.onDidChangeConfiguration((e) => {
            if (e.affectsConfiguration('agentGraph.pythonPath'))
                for (const panel of panels.values()) panel.changed();
        }),
    );
    listen(
        vscode.languages.registerCodeLensProvider(
            { language: 'python', scheme: 'file' },
            {
                provideCodeLenses(doc) {
                    const source = doc.getText();
                    if (!candidate(source)) return [];
                    const pos = doc.positionAt(
                        Math.max(
                            0,
                            source.search(
                                /^(?!\s*(from|import)\b).*\b(StateGraph|MessageGraph|create_agent|create_react_agent|RunnableSequence|entrypoint)\s*\(|^.*\s\|\s/m,
                            ),
                        ),
                    );
                    return [
                        new vscode.CodeLens(new vscode.Range(pos, pos), {
                            title: '$(type-hierarchy)  Show agent graph',
                            command: 'agentGraph.open',
                            arguments: [doc.uri],
                        }),
                    ];
                },
            },
        ),
    );
    listen(
        new vscode.Disposable(() => {
            for (const panel of panels.values()) panel.panel.dispose();
        }),
    );
    active(window.activeTextEditor);
}
module.exports = { activate };
