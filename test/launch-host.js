/* Adapted from the FlowyML Studio test launcher (Apache-2.0) for TraceOtter. */
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const net = require('node:net');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const {
    downloadAndUnzipVSCode,
    resolveCliArgsFromVSCodeExecutablePath,
    runTests,
} = require('@vscode/test-electron');

async function availablePort() {
    const server = net.createServer();
    await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    await new Promise((resolve) => server.close(resolve));
    return port;
}

async function main() {
    const binary = process.env.VSCODE_EXECUTABLE_PATH || (await downloadAndUnzipVSCode('stable'));
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-graph-vscode-'));
    const workspace = path.join(root, 'Project with spaces'),
        profile = path.join(root, 'profile'),
        extensions = path.join(root, 'extensions');
    fs.mkdirSync(path.join(workspace, '.vscode'), { recursive: true });
    fs.mkdirSync(extensions);
    fs.mkdirSync(path.join(profile, 'User'), { recursive: true });
    fs.writeFileSync(
        path.join(profile, 'User', 'settings.json'),
        JSON.stringify({
            'python-envs.terminal.autoActivationType': 'off',
            'extensions.autoUpdate': false,
            'telemetry.telemetryLevel': 'off',
        }),
    );
    const python = require('./python-path');
    fs.writeFileSync(
        path.join(workspace, '.vscode', 'settings.json'),
        JSON.stringify({
            'agentGraph.pythonPath': python,
            'python.defaultInterpreterPath': python,
            'workbench.startupEditor': 'none',
            'task.allowAutomaticTasks': 'off',
            'debug.toolBarLocation': 'hidden',
        }),
    );

    for (const name of [
        'chain.py',
        'trails.py',
        'support.py',
        'tool_agent.py',
        'research.py',
        'approval.py',
        'deep_agent.py',
        'swarm.py',
        'supervisor.py',
        'langgraph.json',
    ]) {
        fs.copyFileSync(path.resolve(__dirname, '../examples', name), path.join(workspace, name));
    }
    fs.appendFileSync(
        path.join(workspace, 'support.py'),
        "\nfrom pathlib import Path\nPath('imported').touch()\n",
    );
    const [cli] = resolveCliArgsFromVSCodeExecutablePath(binary, { reuseMachineInstall: true });
    const args = ['--user-data-dir=' + profile, '--extensions-dir=' + extensions];
    const env = { ...process.env };
    delete env.VSCODE_IPC_HOOK_CLI;
    const runCli = (...flags) =>
        execFileSync(cli, [...args, ...flags], {
            env,
            stdio: 'inherit',
            shell: process.platform === 'win32',
        });
    const vsix = path.resolve(__dirname, '../dist/agent-graph-studio.vsix');
    runCli('--install-extension', vsix);
    const developmentPaths = [path.join(__dirname, 'driver')];
    if (process.env.AGENT_GRAPH_TEST_DEBUG === '1') {
        const local = process.env.AGENT_GRAPH_TEST_PYTHON_EXTENSIONS;
        if (local) {
            for (const name of ['debugpy', 'python', 'vscode-python-envs']) {
                const dir = fs
                    .readdirSync(local)
                    .filter(
                        (d) =>
                            d.startsWith('ms-python.' + name + '-') &&
                            !d.startsWith('ms-python.python-envs-'),
                    )
                    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
                    .at(-1);
                if (dir) developmentPaths.push(path.join(local, dir));
            }
        } else runCli('--install-extension', 'ms-python.debugpy');
    }
    const port = await availablePort();
    try {
        await runTests({
            vscodeExecutablePath: binary,
            extensionDevelopmentPath: developmentPaths,
            extensionTestsPath: path.join(__dirname, 'host.js'),
            launchArgs: [
                workspace,
                ...args,
                '--remote-debugging-address=127.0.0.1',
                '--remote-debugging-port=' + port,
            ],
            extensionTestsEnv: { AGENT_GRAPH_TEST_ROOT: workspace, AGENT_GRAPH_TEST_CDP_PORT: String(port) },
            reuseMachineInstall: true,
        });
    } finally {
        if (process.env.AGENT_GRAPH_KEEP_TEST_PROFILE) console.log('Test profile: ' + root);
        else fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
    }
}
main().catch((e) => {
    console.error(e);
    process.exitCode = 1;
});
