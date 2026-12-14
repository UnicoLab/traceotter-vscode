"""Check the package identity, contents and Marketplace links before release."""

import json
from pathlib import Path
import struct
import sys
import xml.etree.ElementTree as ET
import zipfile


def verify_icon(icon):
    if len(icon) > 1024 * 1024:
        raise ValueError("Marketplace icon exceeds 1024 KiB")
    if len(icon) < 33 or not icon.startswith(b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR"):
        raise ValueError("Expected a PNG icon")
    width, height = struct.unpack(">II", icon[16:24])
    if width != height or width < 128:
        raise ValueError("Use a square Marketplace icon of at least 128 px")
    print(f"Marketplace icon {width} × {height}, {len(icon):,} bytes")


def verify(version):
    path = Path("dist/traceotter.vsix")
    with zipfile.ZipFile(path) as vsix:
        if broken := vsix.testzip():
            raise ValueError(f"Corrupt file in VSIX: {broken}")
        manifest = json.loads(vsix.read("extension/package.json"))
        identity = ET.fromstring(vsix.read("extension.vsixmanifest")).find(
            ".//{*}Identity"
        )
        expected = {
            "Id": "agent-graph-studio",
            "Publisher": "UnicoLab",
            "Version": version,
        }
        for field, key in [
            ("Id", "name"),
            ("Publisher", "publisher"),
            ("Version", "version"),
        ]:
            if (
                manifest[key] != expected[field]
                or identity.get(field) != expected[field]
            ):
                raise ValueError(f"Incorrect package {key}")
        files = {
            "LICENSE.txt",
            "NOTICE",
            "THIRD_PARTY_NOTICES",
            "readme.md",
            "package.json",
            "media/app.js",
            "media/icon.png",
            "media/icons.html",
            "media/studio.css",
            "media/studio.html",
            "examples/langgraph.json",
            "examples/references.json",
            "examples/support.traceotter.yaml",
            "examples/support.traceotter.jsonl",
        }
        for directory, extension, names in [
            (
                "python",
                "py",
                "call_graph class_graphs class_runtime deployment input_schema observations preview project_index resources runtime teams templates",
            ),
            (
                "examples",
                "py",
                "approval chain deep_agent research supervisor support swarm tool_agent trails",
            ),
            (
                "src",
                "js",
                "architecture datasets debug discovery extension python runtime webview",
            ),
        ]:
            files.update(f"{directory}/{name}.{extension}" for name in names.split())
        allowed = {"extension.vsixmanifest", "[Content_Types].xml"} | {
            "extension/" + name for name in files
        }
        if set(vsix.namelist()) != allowed or len(vsix.namelist()) != len(allowed):
            # Unexpected paths can themselves contain customer names. Keep them out of CI logs.
            raise ValueError("VSIX file list differs from the release allowlist")
        for file in files:
            if not vsix.getinfo("extension/" + file).file_size:
                raise ValueError(f"Empty file in VSIX: {file}")
        if (
            manifest.get("icon") != "media/icon.png"
            or manifest["license"] != "Apache-2.0"
        ):
            raise ValueError("Check the Marketplace icon path and license")
        for filename in ("LICENSE", "NOTICE", "THIRD_PARTY_NOTICES", "media/icon.png"):
            packaged = "LICENSE.txt" if filename == "LICENSE" else filename
            if vsix.read("extension/" + packaged) != Path(filename).read_bytes():
                raise ValueError(f"Unexpected packaged contents for {filename}")
        verify_icon(vsix.read("extension/media/icon.png"))
        readme = vsix.read("extension/readme.md").decode()
        if (
            "/raw/main/docs/rag.png" not in readme
            or "/blob/main/docs/start.md" not in readme
        ):
            raise ValueError("Missing Marketplace screenshot or installation guide")
    print(
        f"Verified UnicoLab.agent-graph-studio {version} ({path.stat().st_size:,} bytes)"
    )


if __name__ == "__main__":
    verify(
        sys.argv[1]
        if len(sys.argv) > 1
        else json.loads(Path("package.json").read_text())["version"]
    )
