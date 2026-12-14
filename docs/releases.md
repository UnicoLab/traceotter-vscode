# Releases and updates

Each successful push to `main` publishes an installable VSIX and checksum on [GitHub Releases](https://github.com/UnicoLab/traceotter-vscode/releases). The [workflow](https://github.com/UnicoLab/traceotter-vscode/actions/workflows/release.yml) deploys this documentation and publishes the same tested file to the [Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=UnicoLab.agent-graph-studio) using Trusted Publishing.

## Install or verify a release

Download **traceotter.vsix** and **SHA256SUMS** from the same release. Open a terminal in the download directory and check the digest before installing.

**macOS**

```sh
shasum -a 256 -c SHA256SUMS
```

**Linux**

```sh
sha256sum --check SHA256SUMS
```

**Windows PowerShell**

```powershell
(Get-FileHash .\traceotter.vsix -Algorithm SHA256).Hash -eq ((Get-Content .\SHA256SUMS) -split '\s+')[0]
```

Expect `OK` or `True`. Install with **Extensions → … → Install from VSIX…** or `code --install-extension traceotter.vsix`. To update a manually installed build, repeat with the new file. Use the same ID, `UnicoLab.agent-graph-studio`, to preserve existing settings.

## How a push becomes a release

All changes to `main` arrive by pull request. Required checks cover the three compatibility lanes, documentation and the packaged VS Code host. An administrator reviews and merges through the PR. Direct pushes, branch deletion and force pushes are blocked. [Contribute a change](contribute.md).

1. Pull requests and pushes to `main` run the JavaScript and Python suites, isolated compatibility environments and a strict documentation build.
2. CI stamps a build version, packages the extension and checks both manifests, the exact file list, license notices, screenshot links and the packaged Marketplace icon. The transparent 512 × 512 PNG must fit the 1,024 KiB upload limit. A clean VS Code profile runs the packaged extension with the offline agents.
3. On `main`, after those jobs pass, the release job verifies the checksum and prepares a draft with both assets. It publishes only after the upload finishes. Only this job needs repository contents write access.
4. The Pages job deploys the tested site. An enabled Marketplace job downloads and verifies the public VSIX before publishing. These jobs run independently after the GitHub release.

Manual **Run workflow** on `main` creates another build. Select another branch to run checks alone. Release jobs are restricted to the upstream repository. Pull requests cannot enter them.

### Versioning

The checked-in `package.json` version selects the major and minor line, for example `0.2.0`. The patch is the GitHub Actions workflow run number. Run 37 on that line builds `0.2.37` and tag `v0.2.37`. Other CI runs can leave gaps. Rerunning the same run keeps its version and reuses an existing published release for the same commit.

Change the line with `npm version 0.3.0 --no-git-tag-version` and commit both package files. Keep the workflow filename stable because its counter is part of the version. The build never writes a version commit back to `main`.

## Configure GitHub Pages

In **Settings → Pages**, choose **GitHub Actions** as the source. The workflow uploads `site/` and deploys through the `github-pages` environment. The project URL is [unicolab.github.io/traceotter-vscode](https://unicolab.github.io/traceotter-vscode/).

## Configure Marketplace publishing

The preferred path is [Microsoft Trusted Publishing](https://code.visualstudio.com/api/working-with-extensions/publishing-extension#publish-with-github-actions-and-trusted-publishing). It exchanges a short-lived GitHub identity token without storing a long-lived publisher token.

1. In [Manage publishers](https://marketplace.visualstudio.com/manage), select **UnicoLab → Trusted Publishing → Create**.
2. Enter the policy fields below. The Marketplace job uses no GitHub environment.
3. In the GitHub repository, open **Settings → Secrets and variables → Actions → Variables**. Set `MARKETPLACE_AUTH` to `oidc`.
4. Run the workflow on `main` and verify the version under the publisher’s extensions. Check the listing after Microsoft completes validation.

| Field | Value |
| --- | --- |
| Policy name | TraceOtter releases |
| Repository owner | `UnicoLab` |
| Repository | `traceotter-vscode` |
| Workflow | `release.yml` |
| Environment | Leave empty |

Removing the variable disables the Marketplace job while keeping GitHub releases and Pages active. Prefer [Trusted Publishing](https://code.visualstudio.com/api/working-with-extensions/publishing-extension#publish-with-github-actions-and-trusted-publishing) for all new connections. The workflow never needs a developer’s personal token in the repository.

## Recover from a failed job

- **Checks failed** — inspect the first failing step and reproduce it with the [local commands](development.md). Fix the underlying issue and push.
- **Upload interrupted** — rerun the failed job. It can finish its own draft and refuses to replace a published tag pointing to a different commit.
- **Marketplace rejected the package** — check publisher ownership, policy fields and validation feedback. After correcting authorization, rerun the failed job to use the same release. A package change needs a new build.
- **Regression in a published version** — revert the change in source and push the fix to `main` for a higher version. Users can also install an earlier known-good VSIX from GitHub Releases.
