#!/usr/bin/env python3
"""Check shipped HTML and local asset references without making network requests."""

import json
import re
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import unquote, urljoin, urlsplit

ROOT = Path(__file__).resolve().parent.parent
ORIGIN = "https://argus.rohi-lab.org"
RUNTIME_ASSETS = {"/_vercel/insights/script.js"}
CSS_URL = re.compile(r"""url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*?))\s*\)""", re.I)
CSS_COMMENT = re.compile(r"/\*.*?\*/", re.S)


class Page(HTMLParser):
    def __init__(self, source):
        super().__init__(convert_charrefs=True)
        self.source = source
        self.ids = set()
        self.references = []
        self.errors = []
        self.feed(source.read_text(encoding="utf-8"))
        self.close()

    def handle_starttag(self, tag, pairs):
        attrs = dict(pairs)
        line = self.getpos()[0]
        if node_id := attrs.get("id"):
            if node_id in self.ids:
                self.errors.append(f"{self.source.name}:{line}: duplicate id {node_id!r}")
            self.ids.add(node_id)
        if tag == "a" and attrs.get("name"):
            self.ids.add(attrs["name"])
        for attribute in ("href", "src", "poster"):
            if href := attrs.get(attribute):
                self.references.append((line, href))
        if tag == "object" and attrs.get("data"):
            self.references.append((line, attrs["data"]))
        if tag == "meta" and (attrs.get("property") or attrs.get("name")) in {
            "og:image", "og:url", "twitter:image",
        } and attrs.get("content"):
            self.references.append((line, attrs["content"]))
        for attribute in ("aria-labelledby", "aria-describedby", "aria-controls"):
            for target in (attrs.get(attribute) or "").split():
                self.references.append((line, "#" + target))


def local_reference(source, ref, pages, clean_urls):
    """Return an error for an invalid same-origin target, otherwise None."""
    base = ORIGIN + "/" + source.relative_to(ROOT).as_posix()
    link = urlsplit(urljoin(base, ref.strip()))
    if link.scheme not in {"https", "http"} or link.hostname != urlsplit(ORIGIN).hostname:
        return None

    path = unquote(link.path or "/")
    if path in RUNTIME_ASSETS:
        return None
    target = (ROOT / path.lstrip("/")).resolve()
    if not target.is_relative_to(ROOT):
        return f"local reference escapes site: {ref!r}"
    if target.is_dir():
        target = target / "index.html"
    elif clean_urls and not target.suffix and not target.is_file():
        target = target.with_suffix(".html")
    if not target.is_file():
        return f"missing local target {ref!r}"

    fragment = unquote(link.fragment).partition(":~:text=")[0]
    if fragment and target.suffix == ".html":
        if target not in pages:
            pages[target] = Page(target)
        if fragment not in pages[target].ids:
            return f"missing local anchor {fragment!r} in {target.relative_to(ROOT)}"
    return None


def main():
    config = json.loads((ROOT / "vercel.json").read_text(encoding="utf-8"))
    pages = {source: Page(source) for source in sorted(ROOT.glob("*.html"))}
    if ROOT / "index.html" not in pages:
        raise SystemExit("Missing homepage: index.html")
    errors = [error for page in pages.values() for error in page.errors]
    references = [(source, line, ref)
                  for source, page in pages.items() for line, ref in page.references]
    styles = sorted((ROOT / "css").rglob("*.css"))
    for style in styles:
        css = style.read_text(encoding="utf-8")
        css = CSS_COMMENT.sub(lambda m: "\n" * m[0].count("\n"), css)
        for m in CSS_URL.finditer(css):
            ref = next(part for part in m.groups() if part is not None)
            references.append((style, css.count("\n", 0, m.start()) + 1, ref))

    for source, line, ref in references:
        if error := local_reference(source, ref, pages, config.get("cleanUrls") is True):
            errors.append(f"{source.relative_to(ROOT)}:{line}: {error}")
    if errors:
        raise SystemExit("\n".join(errors))
    print(f"Checked {len(pages)} HTML pages, {len(styles)} stylesheets and {len(references)} references.")


if __name__ == "__main__":
    main()
