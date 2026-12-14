# Contributing to TraceOtter 🦦

You can help with a three-line reproduction, a clearer screenshot, a new agent pattern or a fix. We welcome first pull requests and work from teams using TraceOtter commercially.

## Pick a starting point

- [Report a bug or suggest a feature](https://github.com/UnicoLab/traceotter-vscode/issues/new/choose). For a display bug, describe which node or edge you expected to see.
- [Find a first issue](https://github.com/UnicoLab/traceotter-vscode/labels/good%20first%20issue) or choose a section of the [documentation](https://unicolab.github.io/traceotter-vscode/) you could make easier to follow.
- Have an agent pattern we miss? A tiny Python example with a fake model makes a useful test. See [the offline examples](examples/).
- For a potential vulnerability, use [private reporting](SECURITY.md).

## Keep examples public-safe

Build a new example with invented names, synthetic documents and local responses. Remove identities, tokens, hostnames, file paths, customer information and private prompts from issues, screenshots, samples and commit messages. Review every screenshot and changed file before publishing. Avoid pasting a raw trace. The **Test Lab → Report** preview can help when sharing a timing issue.

## Make a change

1. Fork the repository, clone your fork and create a topic branch with `git switch -c improve-example`.
2. Install Node.js 24 and [uv](https://docs.astral.sh/uv/). From the repository root, run the commands below.

```sh
uv venv --python 3.12
uv pip install -r requirements-dev.txt
npm ci
npm test
```

3. Press **F5** to launch the extension host. Use **TraceOtter: Create Offline Example** to exercise your change. For a bug fix, include a test that would have caught the original problem.
4. Match your checks to the change.

| If you changed | Useful checks |
| --- | --- |
| Guides or screenshots | `npm run docs:dev` and `npm run docs:build` |
| Python discovery, execution or callbacks | `npm test` and `npm run test:compat` |
| Webview, commands or packaging | `npm run package`, `npm run verify:vsix` and `npm run test:host` |

The [development guide](docs/development.md) covers the isolated VS Code profile, current and legacy frameworks, team examples and headless Linux. The extension ships an explicit set of files. If you add runtime code, review `scripts/verify_vsix.py` as well.

## Open the pull request

Push your branch and [open a PR against main](https://github.com/UnicoLab/traceotter-vscode/compare). Explain which developer task improves, how to reproduce it and which checks you ran. A draft is fine while you work.

GitHub requests review from the [code owner](.github/CODEOWNERS). The current, legacy and team agent checks, the VS Code package check and the documentation build must pass. Resolve discussions and update the branch if needed. The administrator reviews and merges through the PR. A merged change starts the [release pipeline](docs/releases.md). Leave releases and version stamping to the maintainer.

Please follow our [community guidelines](CODE_OF_CONDUCT.md). By submitting a contribution for inclusion you agree to license it under [Apache 2.0](LICENSE), in line with section 5. Only submit material you have the right to contribute. Thanks for making agent debugging easier for everyone.
