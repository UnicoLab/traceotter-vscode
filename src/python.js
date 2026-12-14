/* Adapted from FlowyML Studio (Apache-2.0) for TraceOtter. */
'use strict';
const vscode = require('vscode');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

function trusted() {
    if (!vscode.workspace.isTrusted) throw new Error('Trust this workspace to use its Python environment.');
}

async function interpreter(uri) {
    trusted();
    const folder =
        vscode.workspace.getWorkspaceFolder(uri) ||
        (uri.scheme === 'untitled' ? vscode.workspace.workspaceFolders?.[0] : undefined);
    const resource = uri.scheme === 'untitled' && folder ? folder.uri : uri;
    const setting = vscode.workspace.getConfiguration('agentGraph', resource).get('pythonPath', '').trim();
    if (setting)
        return setting.replaceAll('${workspaceFolder}', folder?.uri.fsPath || path.dirname(uri.fsPath));
    const root = folder?.uri.fsPath || path.dirname(uri.fsPath);
    const venv = (base) =>
        path.join(
            base,
            '.venv',
            ...(process.platform === 'win32' ? ['Scripts', 'python.exe'] : ['bin', 'python']),
        );
    // A monorepo can contain several agents with incompatible SDKs. Never climb above the workspace.
    let directory = path.dirname(uri.fsPath);
    while (directory !== root && directory.startsWith(root + path.sep)) {
        const nested = venv(directory);
        if (fs.existsSync(nested)) return nested;
        directory = path.dirname(directory);
    }
    const python = vscode.extensions.getExtension('ms-python.python');
    if (python) {
        let timer;
        try {
            const selected = async () => {
                const api = (await python.activate()).environments;
                const active = api.getActiveEnvironmentPath(resource);
                return (await api.resolveEnvironment(active))?.executable?.uri?.fsPath;
            };
            const executable = await Promise.race([
                selected(),
                new Promise((resolve) => {
                    timer = setTimeout(resolve, 1500);
                }),
            ]);
            if (executable) return executable;
        } catch {
            // Python extension unavailable. Continue with workspace and system interpreters.
        } finally {
            clearTimeout(timer);
        }
    }
    if (fs.existsSync(venv(root))) return venv(root);
    return process.platform === 'win32' ? 'python' : 'python3';
}

function environment() {
    return { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUNBUFFERED: '1' };
}

function collect(executable, args, { cwd, input = '', signal, log, timeout = 10000 }) {
    return new Promise((resolve, reject) => {
        signal?.throwIfAborted();
        const child = spawn(executable, args, { cwd, env: environment(), signal, windowsHide: true });
        const timer = setTimeout(() => {
            child.kill('SIGKILL');
            reject(
                new Error(
                    'Analysis timed out after ' +
                        timeout / 1000 +
                        ' seconds. Check the interpreter or open a smaller folder.',
                ),
            );
        }, timeout);
        const chunks = [];
        let size = 0,
            errors = '';
        child.stdout.on('data', (chunk) => {
            size += chunk.length;
            if (size > 32 * 1024 * 1024) {
                child.kill();
                return;
            }
            chunks.push(chunk);
        });
        child.stderr.setEncoding('utf8').on('data', (s) => {
            errors = (errors + s).slice(-6000);
            log?.append(s);
        });
        child.on('error', reject);
        child.stdin.on('error', () => {});
        child.on('close', (code) => {
            clearTimeout(timer);
            if (size > 32 * 1024 * 1024)
                return reject(new Error('The result exceeds 32 MB. Open a smaller workspace folder.'));
            if (code !== 0)
                return reject(
                    new Error(errors.trim().split('\n').at(-1) || 'Python exited with code ' + code),
                );
            try {
                resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
            } catch (e) {
                reject(new Error('Python returned an unreadable result: ' + e.message));
            }
        });
        child.stdin.end(input);
    });
}
module.exports = { trusted, interpreter, environment, collect };
