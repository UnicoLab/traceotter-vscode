'use strict';
const vscode = require('vscode');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// Debugpy owns stdout. Read only the helper's bounded JSON lines from this
// private session, never parse the user's console or inspect local variables.
function follow(file, onEvent) {
    const buffer = Buffer.alloc(128 * 1024);
    let offset = 0,
        pending = '',
        fd,
        failure,
        result = false;
    function drain(final = false) {
        if (failure || result) return;
        try {
            if (fd === undefined) {
                if (!fs.existsSync(file)) return;
                fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
                if (!fs.fstatSync(fd).isFile()) throw Error('Invalid debug trace.');
            }
            do {
                const n = fs.readSync(fd, buffer, 0, buffer.length, offset);
                if (!n) break;
                offset += n;
                if (offset > 26 * 1024 * 1024) throw Error('Debug trace exceeded the size limit.');
                const lines = (pending + buffer.toString('ascii', 0, n)).split('\n');
                pending = lines.pop();
                for (const line of lines) {
                    const event = JSON.parse(line);
                    onEvent(event);
                    if (event.type === 'result') result = true;
                }
            } while (final);
        } catch (e) {
            failure = e;
        }
    }
    const timer = setInterval(drain, 80);
    return {
        flush: () => drain(true),
        finish() {
            drain(true);
            if (failure) throw failure;
            if (!result) throw Error('Debug session ended without a result. See the Debug Console.');
        },
        dispose() {
            clearInterval(timer);
            if (fd !== undefined) fs.closeSync(fd);
        },
    };
}

async function debug(folder, cwd, python, program, request, ctx, onEvent) {
    if (!vscode.extensions.getExtension('ms-python.debugpy')) {
        throw Error(
            'Install the Microsoft Python Debugger extension (ms-python.debugpy) to use breakpoints.',
        );
    }
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-graph-'));
    const file = path.join(dir, 'request.json');
    const trace = follow(path.join(dir, 'events.jsonl'), onEvent);
    const matches = (session) => session.configuration.args?.[0] === file;
    let listener;
    const finished = new Promise((resolve) => {
        listener = vscode.debug.onDidTerminateDebugSession((s) => {
            if (matches(s)) resolve();
        });
    });
    const tracker = vscode.debug.registerDebugAdapterTrackerFactory('debugpy', {
        createDebugAdapterTracker(session) {
            if (!matches(session)) return;
            let stopped = false;
            return {
                onDidSendMessage(event) {
                    if (event.type === 'event' && event.event === 'continued') {
                        stopped = false;
                        onEvent({ type: 'continued' });
                    }
                    if (event.type === 'event' && event.event === 'stopped') stopped = true;
                    if (!stopped || event.type !== 'response' || event.command !== 'stackTrace') return;
                    const frame = event.body?.stackFrames?.find((f) => f.source?.path && f.line > 0);
                    if (frame) {
                        stopped = false;
                        trace.flush();
                        onEvent({ type: 'paused', file: frame.source.path, line: frame.line - 1 });
                    }
                },
            };
        },
    });
    const dispose = new vscode.Disposable(() => {
        tracker.dispose();
        listener.dispose();
        trace.dispose();
        fs.rmSync(dir, { recursive: true, force: true });
    });
    ctx.subscriptions.push(dispose);
    try {
        fs.writeFileSync(file, JSON.stringify({ ...request, streamEvents: true }), { mode: 0o600 });
        const ok = await vscode.debug.startDebugging(folder, {
            name: 'TraceOtter · ' + request.symbol,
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
        await finished;
        trace.finish();
    } finally {
        dispose.dispose();
        const index = ctx.subscriptions.indexOf(dispose);
        if (index >= 0) ctx.subscriptions.splice(index, 1);
    }
}
module.exports = { debug };
