"""Check the package identity, contents and Marketplace links before release."""

import json
from pathlib import Path
import sys
import xml.etree.ElementTree as ET
import zipfile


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
        required = ["LICENSE.txt", "NOTICE", "THIRD_PARTY_NOTICES", "readme.md"]
        for directory in ("examples", "media", "src", "python"):
            required.extend(
                item.as_posix()
                for item in Path(directory).iterdir()
                if item.is_file()
                and item.suffix in {".js", ".css", ".png", ".html", ".json", ".py"}
            )
        required.append("media/app.js")
        for file in required:
            if not vsix.getinfo("extension/" + file).file_size:
                raise ValueError(f"Empty file in VSIX: {file}")
        for filename in vsix.namelist():
            if filename.startswith("extension/") and filename.split("/")[1] not in {
                "src",
                "python",
                "examples",
                "media",
                "LICENSE.txt",
                "THIRD_PARTY_NOTICES",
                "package.json",
                "NOTICE",
                "readme.md",
            }:
                raise ValueError(f"Unexpected file in VSIX: {filename}")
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
