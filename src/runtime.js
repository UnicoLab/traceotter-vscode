'use strict';
const { spawn } = require('node:child_process');
const readline = require('node:readline');

function validateRequest(message, file) {
    const { action, target, input, config } = message;
    if (!['load', 'run', 'debug'].includes(action)) throw Error('Unknown action.');
    const match = /^([_\p{ID_Start}][_\p{ID_Continue}]*)(\(\))?$/u.exec(String(target).trim());
    if (!match || match[1].startsWith('__'))
        throw Error('Enter a Python variable or a factory such as build().');
    if (!config || Array.isArray(config) || typeof config !== 'object' || 'callbacks' in config)
        throw Error('Config must be a JSON object without callbacks.');
    const request = {
        path: file,
        action,
        symbol: match[1],
        factory: !!match[2],
        input,
        config,
        profile: message.profile === true,
        interactive: action === 'run' && message.interactive === true,
    };
    if (Buffer.byteLength(JSON.stringify(request)) > 2 * 1024 * 1024)
        throw Error('Input and config must fit in 2 MB.');
    return request;
}

// Run out of process. Each invocation has its own Python globals and uses no shell.
function invoke(python, script, request, { cwd, seconds, signal, onEvent }) {
    return new Promise((resolve, reject) => {
        signal.throwIfAborted();
        const child = spawn(python, ['-B', '-u', script, ...(request.interactive ? ['--interactive'] : [])], {
            cwd,
            env: {
                ...process.env,
                PYTHONIOENCODING: 'utf-8',
                LANGSMITH_TRACING: 'false',
                LANGCHAIN_TRACING_V2: 'false',
            },
            windowsHide: true,
            detached: process.platform !== 'win32',
        });
        let killed,
            failure,
            done = false,
            size = 0,
            killTimer,
            stderr = '';
        function stop(reason) {
            if (killed) return;
            killed = reason;
            function kill(how) {
                try {
                    if (process.platform === 'win32') child.kill(how);
                    else if (child.pid) process.kill(-child.pid, how);
                } catch {
                    /* Already exited. */
                }
            }
            kill('SIGTERM');
            killTimer = setTimeout(() => kill('SIGKILL'), 1500);
        }
        const cancel = () => stop('Stopped by user.');
        signal.addEventListener('abort', cancel, { once: true });
        const timer = setTimeout(
            () => stop('Time limit reached. Adjust agentGraph.timeoutSeconds to allow a longer run.'),
            seconds * 1000,
        );
        child.once('error', (e) => {
            failure = e;
        });
        child.stdout.on('data', (chunk) => {
            size += chunk.length;
            if (size > 24 * 1024 * 1024)
                stop('Trace exceeded 24 MB. Try a smaller input or reduce the recursion limit.');
        });
        const lines = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
        lines.on('line', (line) => {
            if (killed) return;
            try {
                const event = JSON.parse(line);
                if (event.type === 'error')
                    failure = Object.assign(new Error(event.message + '\n' + event.traceback), {
                        fault: event.fault,
                    });
                else {
                    if (event.type === 'result' || (request.action === 'load' && event.type === 'graph'))
                        done = true;
                    if (event.type === 'interrupt' && request.interactive) {
                        let pending = true;
                        onEvent(event, (value) => {
                            if (!pending || killed || !child.stdin.writable) return;
                            const line = JSON.stringify({ resume: value });
                            if (Buffer.byteLength(line) > 2 * 1024 * 1024)
                                throw Error('Resume input exceeds 2 MB.');
                            pending = false;
                            child.stdin.write(line + '\n');
                        });
                    } else onEvent(event);
                }
            } catch {
                stop('Invalid output from the Python bridge.');
            }
        });
        child.stderr.setEncoding('utf8').on('data', (s) => {
            stderr = (stderr + s).slice(-6000);
        });
        child.once('close', (code) => {
            clearTimeout(timer);
            clearTimeout(killTimer);
            signal.removeEventListener('abort', cancel);
            if (killed) reject(Error(killed));
            else if (failure) reject(failure);
            else if (code !== 0 || !done)
                reject(Error(stderr.trim() || 'The Python process exited before returning a result.'));
            else resolve();
        });
        child.stdin.on('error', () => {});
        if (request.interactive) child.stdin.write(JSON.stringify(request) + '\n');
        else child.stdin.end(JSON.stringify(request));
    });
}
module.exports = { invoke, validateRequest };
