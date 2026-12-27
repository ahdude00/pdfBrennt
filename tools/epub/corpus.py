#!/usr/bin/env python3
"""Fetch the real documents a set is made of and lay them out for bench.py.

    python3 -I tools/epub/corpus.py tools/epub/dev.json OUT_DIR

The documents belong to their authors and are never committed: the list names Ubuntu packages, this script
downloads them with apt-get, unpacks them without installing anything, and copies out the PDF and, where the
package ships the same manual as HTML, the HTML files in reading order.
"""
import glob, gzip, json, os, re, shutil, subprocess, sys
from urllib.parse import unquote


def unpack(package, cache):
    folder = os.path.join(cache, "x", package)
    if os.path.isdir(folder):
        return folder
    debs = os.path.join(cache, "debs")
    os.makedirs(debs, exist_ok=True)
    if not glob.glob(os.path.join(debs, package + "_*.deb")):
        subprocess.run(["apt-get", "-qq", "download", package], cwd=debs, check=True, stderr=subprocess.DEVNULL)
    os.makedirs(folder)
    subprocess.run(["dpkg-deb", "-x", glob.glob(os.path.join(debs, package + "_*.deb"))[0], folder], check=True,
                   stderr=subprocess.DEVNULL)
    return folder


def locate(spec, cache):
    package, path = spec.split(":", 1)
    path = os.path.join(unpack(package, cache), path)
    return path if os.path.exists(path) or not os.path.exists(path + ".gz") else path + ".gz"


def copy(source, target):
    os.makedirs(os.path.dirname(target), exist_ok=True)
    if source.endswith(".gz"):
        with gzip.open(source) as packed, open(target, "wb") as out:
            shutil.copyfileobj(packed, out)
    else:
        shutil.copyfile(source, target)


def html_files(doc, cache):
    """The HTML pages in reading order: a list of (wildcard) paths in number order, the chain of "next"
    links, or the order in which an index page links to them."""
    files = []
    for spec in doc.get("html", []):
        found = glob.glob(locate(spec, cache))
        files += sorted(found, key=lambda path: [int(part) if part.isdigit() else part for part in re.split(r"(\d+)", path)])
    if doc.get("follow") == "next":       # every page names its successor
        while True:
            with open(files[-1], "rb") as handle:
                text = handle.read().decode("utf-8", "replace")
            link = re.search(r'<link\b[^>]*\brel="next"[^>]*>', text)
            link = link and re.search(r'\bhref="([^"#]+)', link[0])
            path = os.path.normpath(os.path.join(os.path.dirname(files[-1]), unquote(link[1]))) if link else None
            if not path or path in files or not os.path.isfile(path):
                return files
            files.append(path)
    if not doc.get("follow"):
        return files
    index = files[0]
    with open(index, "rb") as handle:
        text = handle.read().decode("utf-8", "replace")
    order = [] if doc.get("skipIndex") else [index]
    for link in re.findall(r'<a\b[^>]*?\bhref\s*=\s*["\']?([^"\'>\s]+)', text, re.I):
        path = os.path.normpath(os.path.join(os.path.dirname(index), unquote(link.split("#")[0])))
        if re.match(r"[a-z]+:", link) or not re.search(r"\.x?html?$", path) or path in order or path == index:
            continue
        if any(re.search(rule, os.path.basename(path)) for rule in doc.get("skipFiles", [])):
            continue
        if os.path.isfile(path):
            order.append(path)
    return order


def main():
    with open(sys.argv[1], encoding="utf-8") as handle:
        listing = json.load(handle)
    out = os.path.abspath(sys.argv[2])
    cache = os.path.abspath(sys.argv[3]) if len(sys.argv) > 3 else os.path.join(out, "cache")
    for doc in listing["docs"]:
        folder = os.path.join(out, doc["id"])
        copy(locate(doc["pdf"], cache), os.path.join(folder, "doc.pdf"))
        if doc.get("html"):     # a truth written by hand stays where it is
            shutil.rmtree(os.path.join(folder, "html"), ignore_errors=True)
        for number, path in enumerate(html_files(doc, cache)):
            copy(path, os.path.join(folder, "html", f"{number:03d}.html"))
        with open(os.path.join(folder, "doc.json"), "w", encoding="utf-8") as handle:
            json.dump(doc, handle, ensure_ascii=False, indent=1)
        print(f"{doc['id']}: {len(glob.glob(os.path.join(folder, 'html', '*')))} HTML files")


main()
