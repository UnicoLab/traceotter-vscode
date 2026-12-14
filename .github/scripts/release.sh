#!/usr/bin/env bash
set -euo pipefail

tag="v${VERSION:?}"
(cd dist && sha256sum --check SHA256SUMS)
python3 scripts/verify_vsix.py "$VERSION"

# A retry can repack identical sources with different ZIP timestamps.
# Reuse a completed release. Never replace published assets or move its tag.
if gh release view "$tag" --json isDraft,targetCommitish > dist/existing.json; then
  if [[ $(jq -r .isDraft dist/existing.json) == false ]]; then
    [[ $(gh api "repos/$GITHUB_REPOSITORY/commits/$tag" --jq .sha) == "$GITHUB_SHA" ]]
    gh release download "$tag" --dir dist/previous --pattern traceotter.vsix --pattern SHA256SUMS
    (cd dist/previous && sha256sum --check SHA256SUMS)
    echo "Release $tag is already published at $GITHUB_SHA."
    exit 0
  fi
  [[ $(jq -r .targetCommitish dist/existing.json) == "$GITHUB_SHA" ]]
else
  # Reject a pre-existing, unrelated tag before creating a release.
  if ref=$(gh api "repos/$GITHUB_REPOSITORY/git/ref/tags/$tag" --jq .object.sha 2>/dev/null); then
    [[ "$ref" == "$GITHUB_SHA" ]]
  fi
  cat > dist/notes.md <<EOF
**[Download TraceOtter $VERSION](https://github.com/$GITHUB_REPOSITORY/releases/download/$tag/traceotter.vsix)** for desktop VS Code 1.90+.

1. Open **Extensions → … → Install from VSIX…** and select the downloaded file.
2. Open a trusted Python folder and choose **TraceOtter: Create Offline Example**.
3. Select **Support workflow** and follow the retry in **Routes**.

**New in Test Lab** · Choose **Create data point** before the first run. Fill typed inputs, set an expected answer and save JSONL, YAML or JSON in your project’s datasets folder. Duplicate a case, add a batch by ID, review duplicate inputs and rerun flagged cases.

[Install from Marketplace](https://marketplace.visualstudio.com/items?itemName=UnicoLab.agent-graph-studio) · [Download the JSONL starter](https://github.com/$GITHUB_REPOSITORY/blob/$tag/examples/support.traceotter.jsonl)

[Start a project dataset](https://unicolab.github.io/traceotter-vscode/datasets/) · [Get the offline YAML example](https://github.com/$GITHUB_REPOSITORY/blob/$tag/examples/support.traceotter.yaml)

**Test Lab** · Pin a baseline, change the request and compare the visits, retrieved documents and output fields. Save local regression cases, check latency and token budgets, and copy a metrics-only report.

[Try Test Lab](https://unicolab.github.io/traceotter-vscode/experiments/) · [Contribute](https://github.com/$GITHUB_REPOSITORY/blob/main/CONTRIBUTING.md) · [Follow a packaged agent](https://unicolab.github.io/traceotter-vscode/deployment/) · [Test a Pydantic request](https://unicolab.github.io/traceotter-vscode/testing/) · [Installation guide](https://unicolab.github.io/traceotter-vscode/start/) · [Video tour](https://unicolab.github.io/traceotter-vscode/#tour) · [Verification and updates](https://unicolab.github.io/traceotter-vscode/releases/)

Built from $GITHUB_SHA. The attached SHA256SUMS covers the VSIX tested in an isolated VS Code profile.
EOF
  gh release create "$tag" --draft --target "$GITHUB_SHA" --title "TraceOtter $VERSION" \
    --notes-file dist/notes.md
fi
gh release upload "$tag" dist/traceotter.vsix dist/SHA256SUMS --clobber
gh release edit "$tag" --draft=false --latest
echo "Published [TraceOtter $VERSION](https://github.com/$GITHUB_REPOSITORY/releases/tag/$tag)." >> "$GITHUB_STEP_SUMMARY"
