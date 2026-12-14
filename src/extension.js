'use strict';
const vscode = require('vscode');
const path = require('node:path');
const fs = require('node:fs');
const { collect, interpreter, trusted } = require('./python');
const { page } = require('./webview');
const { datasetFile } = require('./datasets');
const { invoke, validateRequest } = require('./runtime');
const { debug } = require('./debug');
const { architecture, deployment, destination, exclude } = require('./architecture');
const { entries, detect, rankFile } = require('./discovery');
const { window, workspace, commands } = vscode;

const isSource = (doc) => doc?.uri.scheme === 'file' && doc.languageId === 'python';
const displayFile = (file) =>
    path.basename(file) === 'agent.py'
        ? path.basename(path.dirname(file)) + '/agent.py'
        : path.basename(file);
const label = (g) => g.target || g.symbol + (g.factory ? '()' : '');
const folderOf = (uri) => workspace.getWorkspaceFolder(uri);
const cwdOf = (uri) => folderOf(uri)?.uri.fsPath || path.dirname(uri.fsPath);
const config = (uri) => workspace.getConfiguration('agentGraph', uri);
const report = (e) => window.showErrorMessage('TraceOtter · ' + e.message);

class Studio {
    constructor(ctx, doc, closed, automatic, action, preferred) {
        this.ctx = ctx;
        this.automatic = automatic;
        this.uri = doc.uri;
        this.action = action;
        this.preferred = preferred;
        this.generation = 0;
        this.watched = new Set([this.uri.fsPath]);
        this.diagnostics = vscode.languages.createDiagnosticCollection();
        this.origin = window.activeTextEditor?.viewColumn || vscode.ViewColumn.One;
        this.panel = window.createWebviewPanel(
            'agentGraph.studio',
            displayFile(this.uri.fsPath) + ' · Graph',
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
            this.scan?.abort();
            this.mapping?.abort();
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
        this.automatic = false;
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
                    (isSource(file) || this.watched.has(file.uri.fsPath)) &&
                    file.isDirty &&
                    file !== doc &&
                    file.getText().length < 600000 &&
                    folderOf(file.uri) === folderOf(doc.uri)
                )
                    buffers[file.uri.fsPath] = file.getText();
            }
            const source = doc.getText();
            const result = await collect(python, ['-I', '-S', this.ctx.asAbsolutePath('python/preview.py')], {
                cwd,
                input: JSON.stringify({ path: this.uri.fsPath, root: cwd, source, buffers }),
                signal: abort.signal,
            });
            if (gen !== this.generation || this.closed) return;
            this.result = result;
            this.runtime = undefined;
            this.stale = false;
            this.watched = new Set([this.uri.fsPath, ...(result.watched || [])]);
            this.neighbor = undefined;
            if (!result.graphs.length && !result.error) {
                for (const name of ['agent.py', 'graph.py', 'workflow.py', 'chain.py']) {
                    const file = path.join(path.dirname(this.uri.fsPath), name);
                    if (file !== this.uri.fsPath && fs.existsSync(file)) {
                        this.neighbor = vscode.Uri.file(file);
                        break;
                    }
                }
            }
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
                file: displayFile(this.uri.fsPath),
                relative: workspace.asRelativePath(this.uri),
                framework: detect(source)?.framework,
                neighbor: this.neighbor && displayFile(this.neighbor.fsPath),
                python,
                ...result,
                action: this.action,
                preferred: this.preferred,
                limits: {
                    slowMs: config(this.uri).get('slowCallMs', 2000),
                    heapMiB: config(this.uri).get('heapGrowthMiB', 16),
                },
            });
            this.action = this.preferred = undefined;
            this.select(window.activeTextEditor);
        } catch (e) {
            if (!abort.signal.aborted && gen === this.generation)
                this.send({
                    type: 'preview',
                    file: displayFile(this.uri.fsPath),
                    relative: workspace.asRelativePath(this.uri),
                    graphs: [],
                    failed: true,
                    error: 'Unable to read Python source. Check agentGraph.pythonPath. ' + e.message,
                });
        }
    }

    async receive(m) {
        switch (m.type) {
            case 'dataset': {
                const reply = (body) =>
                    this.send({ type: 'dataset', target: m.target, requestId: m.requestId, ...body });
                if (this.job || this.fileDialog)
                    return reply({
                        error: 'Finish the current operation before working with dataset files.',
                    });
                this.fileDialog = true;
                try {
                    trusted();
                    const folder = folderOf(this.uri)?.uri || vscode.Uri.file(path.dirname(this.uri.fsPath));
                    const response = await datasetFile(vscode, folder, m);
                    reply(response || { action: 'cancelled' });
                } catch (err) {
                    reply({ error: err.message });
                } finally {
                    this.fileDialog = false;
                }
                return;
            }
            case 'deployment': {
                if (!this.index) return;
                this.mapping?.abort();
                const scan = (this.mapping = new AbortController());
                try {
                    const result = await deployment(this.ctx, this.index, m.id, scan.signal);
                    if (scan.signal.aborted) return;
                    this.map = result;
                    this.send({ type: 'deployment', id: m.id, map: result });
                } catch (e) {
                    if (!scan.signal.aborted)
                        this.send({ type: 'deployment', id: m.id, map: { error: e.message } });
                }
                return;
            }
            case 'evidence': {
                if (!Number.isInteger(m.index)) return;
                const point = (m.edge ? this.map?.edges : this.map?.items)?.[m.index];
                if (!point || !Number.isInteger(point.line)) return;
                const file = await destination(this.index, point.file);
                if (!file) return;
                const doc = await workspace.openTextDocument(file.uri);
                const start = doc.lineAt(Math.max(0, Math.min(point.line, doc.lineCount - 1))).range.start;
                this.automatic = false;
                this.jumpingTo = file.uri.toString();
                try {
                    await window.showTextDocument(doc, {
                        viewColumn: this.origin,
                        selection: new vscode.Range(start, start),
                        preview: false,
                    });
                } finally {
                    this.jumpingTo = undefined;
                }
                return;
            }
            case 'architecture': {
                this.mapping?.abort();
                this.map = undefined;
                this.scan?.abort();
                const scan = (this.scan = new AbortController());
                try {
                    const index = await architecture(this.ctx, this.uri, scan.signal);
                    if (scan.signal.aborted) return;
                    this.index = index;
                    this.send({ type: 'architecture', project: index.data });
                } catch (e) {
                    if (!scan.signal.aborted)
                        this.send({
                            type: 'architecture',
                            project: { error: 'Unable to index this folder. ' + e.message },
                        });
                }
                return;
            }
            case 'openFile': {
                const file = await destination(this.index, m.id, m.target);
                if (!file) return;
                this.automatic = false;
                const point = new vscode.Position(file.line, 0);
                await window.showTextDocument(file.uri, {
                    viewColumn: this.origin,
                    selection: new vscode.Range(point, point),
                });
                if (m.graph && file.symbol) {
                    if (file.uri.toString() === this.uri.toString())
                        this.send({ type: 'focusTarget', symbol: file.symbol });
                    else await commands.executeCommand('agentGraph.open', file.uri, file.symbol);
                }
                return;
            }
            case 'neighbor':
                if (this.neighbor) {
                    const uri = this.neighbor;
                    await window.showTextDocument(uri, this.origin);
                    return commands.executeCommand('agentGraph.open', uri);
                }
                return;
            case 'pickAgent':
                return commands.executeCommand('agentGraph.pick');
            case 'ready':
            case 'refresh':
                return this.refresh();
            case 'resume':
                trusted();
                if (this.resume && this.job && !this.job.signal.aborted) {
                    this.resume(m.value);
                    this.resume = undefined;
                }
                return;
            case 'stop':
                this.job?.abort();
                return;
            case 'references': {
                const files = await window.showOpenDialog({
                    canSelectMany: false,
                    filters: { 'Reference data': ['json'] },
                    openLabel: 'Read reference data',
                });
                if (!files?.length) return;
                const file = files[0];
                if ((await workspace.fs.stat(file)).size > 1048576)
                    return this.send({ type: 'references', error: 'Use a JSON file smaller than 1 MiB.' });
                const text = Buffer.from(await workspace.fs.readFile(file)).toString('utf8');
                return this.send({ type: 'references', text });
            }
            case 'source': {
                const graph = this.result?.graphs.find((g) => label(g) === m.target);
                const runtime = this.runtime && label(this.runtime) === m.target ? this.runtime : undefined;
                let point;
                if (Number.isInteger(m.method)) {
                    const a = this.methods?.[m.method];
                    if (a) point = { ...a, file: path.resolve(cwdOf(this.uri), a.file) };
                } else if (Number.isInteger(m.allocation)) {
                    const a = this.allocations?.[m.allocation];
                    if (a) point = { ...a, file: path.resolve(cwdOf(this.uri), a.file) };
                } else if (Number.isInteger(m.template)) {
                    point = this.result?.templates?.[m.template];
                } else if (Number.isInteger(m.resource)) {
                    point = (graph?.resources || this.result?.resources)?.[m.resource];
                } else
                    point =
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
                const line = m.breakpoint && Number.isInteger(point.breakLine) ? point.breakLine : point.line;
                const start = doc.lineAt(Math.min(line, doc.lineCount - 1)).range.start;
                if (
                    m.breakpoint &&
                    (graph?.callGraph || Number.isInteger(point.breakLine)) &&
                    !vscode.debug.breakpoints.some(
                        (b) =>
                            b.location?.uri.toString() === doc.uri.toString() &&
                            b.location.range.start.line === start.line,
                    )
                ) {
                    vscode.debug.addBreakpoints([
                        new vscode.SourceBreakpoint(new vscode.Location(doc.uri, start)),
                    ]);
                }
                this.automatic = false;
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
        const source = this.result?.graphs.find((g) => label(g) === m.target);
        // Only a discovered source declaration may select a method. Never evaluate text.
        const request = validateRequest(
            source?.member ? { ...m, target: source.symbol + '()' } : m,
            this.uri.fsPath,
        );
        if (source?.member)
            Object.assign(request, { member: source.member, static: source.static, target: source.target });
        if (
            source?.provider &&
            path.basename(this.uri.fsPath) === 'agent.py' &&
            fs.existsSync(path.join(path.dirname(this.uri.fsPath), 'pyproject.toml'))
        )
            Object.assign(request, { adapter: 'package', provider: source.provider });
        this.automatic = false;
        request.envNames = [...new Set((this.result?.resources || []).flatMap((r) => r.env))];
        this.allocations = [];
        this.methods = [];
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
            const onEvent = (event, resume) => {
                if (event.type === 'paused' && !this.watched.has(event.file)) {
                    // Debugpy resolves symlinks, including /private/var on macOS.
                    const original = [...this.watched].find((f) => {
                        try {
                            return fs.realpathSync(f) === event.file;
                        } catch {
                            return false;
                        }
                    });
                    if (original) event.file = original;
                }
                if (event.type === 'interrupt') this.resume = resume;
                if (event.type === 'graph') this.runtime = event.graph;
                if (event.type === 'profile') {
                    this.allocations = event.allocations;
                    this.methods = event.methods;
                }
                this.send(event);
            };
            if (m.action === 'debug') {
                this.debugging = true;
                // Let the debugger reuse the source editor group when it opens a frame.
                await window.showTextDocument(this.uri, { viewColumn: this.origin, preview: false });
                if (abort.signal.aborted) return;
                await debug(folderOf(this.uri), cwd, python, script, request, this.ctx, onEvent);
            } else {
                await invoke(python, script, request, {
                    cwd,
                    seconds: config(this.uri).get('timeoutSeconds', 180),
                    signal: abort.signal,
                    onEvent,
                });
            }
        } catch (e) {
            this.send({ type: 'error', message: e.message, fault: e.fault });
        } finally {
            this.debugging = false;
            this.resume = undefined;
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
        if (
            automatic &&
            [...panels.values()].some((panel) => panel.debugging || panel.jumpingTo === uri?.toString())
        )
            return;
        if (!uri) {
            const active = [...panels.values()].find((s) => s.panel.active);
            if (active) return active.show(action);
            uri = window.activeTextEditor?.document.uri;
        }
        if (!uri || uri.scheme !== 'file' || !uri.fsPath.endsWith('.py')) return pick(action);
        const doc = await workspace.openTextDocument(uri);
        const key = uri.toString();
        if (
            automatic &&
            (dismissed.has(key) ||
                window.activeTextEditor?.document !== doc ||
                !config(uri).get('autoShowGraph', true))
        )
            return;
        const existing = panels.get(key);
        if (existing) {
            if (!automatic) return existing.show(action, preferred);
            if (!existing.panel.visible) existing.panel.reveal(existing.panel.viewColumn, true);
            return;
        }
        // Keep only one transient preview. A manually opened panel or a run is pinned.
        const previous = automatic ? [...panels.values()].find((panel) => panel.automatic) : undefined;
        dismissed.delete(key);
        const studio = new Studio(
            ctx,
            doc,
            () => {
                panels.delete(key);
                if (!studio.replaced) dismissed.add(key);
            },
            automatic,
            action,
            preferred,
        );
        panels.set(key, studio);
        if (previous) {
            previous.replaced = true;
            previous.panel.dispose();
        }
    }
    async function pick(action, directory) {
        trusted();
        if (!workspace.workspaceFolders?.length) {
            const choice = await window.showOpenDialog({ canSelectMany: false, filters: { Python: ['py'] } });
            if (choice?.[0]) return open(choice[0], action);
            return;
        }
        const pattern = (glob) => (directory ? new vscode.RelativePattern(directory, glob) : glob);
        const [priority, uris, configs] = await Promise.all([
            workspace.findFiles(pattern('**/{agent,graph,workflow,chain,builder}.py'), exclude, 1500),
            workspace.findFiles(pattern('**/*.py'), exclude, 3000),
            workspace.findFiles(pattern('**/langgraph.json'), exclude, 40),
        ]);
        const files = new Map([...priority, ...uris].map((uri) => [uri.fsPath, uri]));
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
            ...[...files.values()]
                .sort((a, b) => rankFile(a) - rankFile(b) || a.fsPath.localeCompare(b.fsPath))
                .map((uri) => ({
                    label: (rankFile(uri) === 0 ? '$(type-hierarchy) ' : '') + displayFile(uri.fsPath),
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
    command('open', (uri, symbol) =>
        open(uri, undefined, false, typeof symbol === 'string' ? symbol : undefined),
    );
    command('architecture', (uri) => open(uri, 'architecture'));
    command('pick', (directory) => pick(undefined, directory));
    command('toggleLive', async () => {
        trusted();
        const uri =
            window.activeTextEditor?.document.uri ||
            [...panels.values()].find((s) => s.panel.active)?.uri ||
            workspace.workspaceFolders?.[0]?.uri;
        const cfg = config(uri);
        const enable = !cfg.get('autoShowGraph', true);
        await cfg.update(
            'autoShowGraph',
            enable,
            uri && folderOf(uri)
                ? vscode.ConfigurationTarget.WorkspaceFolder
                : vscode.ConfigurationTarget.Global,
        );
        if (enable && isSource(window.activeTextEditor?.document)) {
            dismissed.delete(uri.toString());
            active(window.activeTextEditor);
        }
        window.setStatusBarMessage('TraceOtter · Automatic preview ' + (enable ? 'on' : 'off'), 3500);
    });
    for (const action of ['load', 'run', 'debug']) command(action, (uri) => open(uri, action));
    command('example', async () => {
        trusted();
        const chosen = await window.showQuickPick(
            [
                {
                    label: 'SQLite retrieval and reranking',
                    description: 'Chunk documents, search and compare rankings',
                    name: 'research.py',
                },
                {
                    label: 'Support workflow',
                    description: 'Conditional routes and a retry loop',
                    name: 'support.py',
                },
                {
                    label: 'Typed trail search',
                    description: 'Edit a nested Pydantic request and check the response',
                    name: 'trails.py',
                },
                {
                    label: 'Human approval',
                    description: 'Pause and resume an in-memory checkpoint',
                    name: 'approval.py',
                },
                {
                    label: 'Deep Agents',
                    description: 'Lead and policy expert · needs deepagents',
                    name: 'deep_agent.py',
                },
                {
                    label: 'Swarm',
                    description: 'Reception to billing · needs langgraph-swarm',
                    name: 'swarm.py',
                },
                {
                    label: 'Supervisor',
                    description: 'Delegate to a reviewer · needs langgraph-supervisor',
                    name: 'supervisor.py',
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
        const detected = isSource(doc) && detect(doc.getText());
        void commands.executeCommand('setContext', 'agentGraph.detected', !!detected);
        if (detected && workspace.isTrusted && config(doc.uri).get('autoShowGraph', true))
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
            if (!e.contentChanges.length) return;
            if (window.activeTextEditor?.document === e.document && !panels.has(e.document.uri.toString()))
                active(window.activeTextEditor);
            for (const panel of panels.values())
                if (panel.watched.has(e.document.uri.fsPath)) panel.changed();
        }),
    );
    listen(
        workspace.onDidChangeConfiguration((e) => {
            if (e.affectsConfiguration('agentGraph.autoShowGraph')) active(window.activeTextEditor);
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
                    const match = detect(source);
                    if (!match) return [];
                    const pos = doc.positionAt(match.offset);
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
