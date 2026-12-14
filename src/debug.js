'use strict';
const vscode = require('vscode');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

async function debug(folder, cwd, python, program, request, ctx) {
    if (!vscode.extensions.getExtension('ms-python.debugpy')) {
        throw Error(
            'Install the Microsoft Python Debugger extension (ms-python.debugpy) to use breakpoints.',
        );
    }
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-graph-'));
    const file = path.join(dir, 'request.json');
    // Keep inputs out of launch arguments and settings. The helper also unlinks on read.
    const cleanup = () => fs.rmSync(dir, { recursive: true, force: true });
    const listener = vscode.debug.onDidTerminateDebugSession((s) => {
        if (s.configuration.args?.[0] === file) {
            cleanup();
            listener.dispose();
        }
    });
    ctx.subscriptions.push(listener, new vscode.Disposable(cleanup));
    try {
        fs.writeFileSync(file, JSON.stringify(request), { mode: 0o600 });
        const ok = await vscode.debug.startDebugging(folder, {
            name: 'Agent Graph · ' + request.symbol,
            type: 'debugpy',
            request: 'launch',
            program,
            python,
            cwd,
            args: [file],
            justMyCode: true,
            console: 'internalConsole',
            redirectOutput: true,
            env: { PYTHONDONTWRITEBYTECODE: '1', LANGSMITH_TRACING: 'false', LANGCHAIN_TRACING_V2: 'false' },
        });
        if (!ok) throw Error('The debugger did not start.');
    } catch (e) {
        cleanup();
        listener.dispose();
        throw e;
    }
}
module.exports = { debug };
