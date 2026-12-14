"""Verify the README and finished site under the GitHub project URL prefix."""

from html.parser import HTMLParser
from pathlib import Path
import re
from urllib.parse import unquote, urljoin, urlsplit

ROOT = Path("site")
BASE = "https://unicolab.github.io/traceotter-vscode/"


class Page(HTMLParser):
    def __init__(self, path):
        super().__init__()
        self.ids = set()
        self.urls = []
        self.feed(path.read_text(encoding="utf-8"))

    def handle_starttag(self, tag, attrs):
        values = dict(attrs)
        if "id" in values:
            self.ids.add(values["id"])
        for attr in ("href", "src", "poster"):
            if values.get(attr):
                self.urls.append(values[attr])


def check():
    pages = {file: Page(file) for file in ROOT.rglob("*.html")}
    failures = []
    for source in Path("docs").rglob("*.md"):
        rel = source.relative_to("docs")
        html = (
            rel.with_suffix(".html")
            if source.stem == "index"
            else rel.with_suffix("") / "index.html"
        )
        if ROOT / html not in pages:
            failures.append(f"Missing generated page for {source}")
    for path, page in pages.items():
        if path.name == "404.html":
            continue
        for href in page.urls:
            url = urljoin(BASE + path.relative_to(ROOT).as_posix(), href)
            if not url.startswith(BASE):
                if urlsplit(url).netloc == urlsplit(BASE).netloc:
                    failures.append(f"{path}: link outside project {href}")
                continue
            target = urlsplit(url[len(BASE) :])
            dest = ROOT / unquote(target.path)
            if dest.is_dir():
                dest /= "index.html"
            if not dest.is_file():
                failures.append(f"{path}: missing {href}")
            elif (
                target.fragment
                and dest in pages
                and unquote(target.fragment) not in pages[dest].ids
            ):
                failures.append(f"{path}: unknown anchor {href}")
    readme = Path("README.md").read_text(encoding="utf-8")
    for href in re.findall(r'(?:\]\(|(?:href|src)=")([^"\s)]+)', readme):
        if not urlsplit(href).scheme and not Path(urlsplit(href).path).exists():
            failures.append(f"README: missing {href}")
        if href.startswith(BASE) and urlsplit(href).fragment:
            if urlsplit(href).fragment not in pages[ROOT / "index.html"].ids:
                failures.append(f"README: unknown anchor {href}")
    if failures:
        raise SystemExit("\n".join(sorted(set(failures))))
    print(f"Checked README and {len(pages)} HTML pages under {BASE}")


if __name__ == "__main__":
    check()
