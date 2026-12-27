#!/usr/bin/env python3
"""Compare our flowing EPUB with Calibre on a set of real documents. One command per set:

    python3 -I tools/epub/bench.py SET_DIR [--only id,id] [--converters ours,calibre] [--again ours] [--check]
                                         [--label NAME] [--json FILE] [--details]

SET_DIR comes from corpus.py. EPUBs are kept in SET_DIR/<id>/epub/ and made only when missing; --again makes them anew.
--label keeps our EPUBs under a name of their own when several people measure at once. --check runs EPUBCheck, which is
slow; it needs EPUBCHECK_JAR.
See README.md in this folder for what each number means and for the rules that decide a win.
"""
import argparse, concurrent.futures, json, os, re, statistics, subprocess, sys, time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

from measure import Document  # noqa: E402
from sources import outline, pdf_images, read_epub, read_html, read_pdf, second_reading  # noqa: E402

CALIBRE = {
    "calibre": [],
    "calibre-heur": ["--enable-heuristics"],
    "calibre-uf25": ["--unwrap-factor", "0.25"],
    "calibre-uf25h": ["--unwrap-factor", "0.25", "--enable-heuristics"],
}
LIMIT = 1500


def convert(folder, name, again, label=""):
    """Runs one converter; returns {seconds, size, check} or {error}."""
    target = os.path.join(folder, "epub", name + label + ".epub")
    note = target[:-5] + ".json"
    if not again and os.path.exists(note):
        with open(note, encoding="utf-8") as handle:
            return json.load(handle)
    os.makedirs(os.path.dirname(target), exist_ok=True)
    made, target = target, f"{target[:-5]}.{os.getpid()}.epub"      # nobody sees a half-written file
    source = os.path.join(folder, "doc.pdf")
    environment = dict(os.environ, QTWEBENGINE_DISABLE_SANDBOX="1", QT_QPA_PLATFORM="offscreen")
    if name in CALIBRE:
        command = ["ebook-convert", source, target, *CALIBRE[name]]
    elif name in ("ours", "ours-fixed"):
        command = ["node", "--max-old-space-size=4096", os.path.join(HERE, "ours.mjs"), source, target,
                   "fixed" if name.endswith("fixed") else "flow"]
    else:
        return {"error": "no such EPUB"}
    begin = time.time()
    try:
        run = subprocess.run(command, capture_output=True, timeout=LIMIT, env=environment)
        problem = None if os.path.exists(target) else (run.stderr or run.stdout).decode("utf-8", "replace")[-1500:]
    except subprocess.TimeoutExpired:
        problem = f"stopped after {LIMIT} s"
    result = {"seconds": round(time.time() - begin, 1)}
    if problem is not None:
        result["error"] = problem
    else:
        result["size"] = os.path.getsize(target)
        os.replace(target, made)
        report = target[:-5] + ".report.json"
        if os.path.exists(report):
            os.replace(report, made[:-5] + ".report.json")
    with open(note, "w", encoding="utf-8") as handle:
        json.dump(result, handle)
    return result


def epubcheck(path):
    """The verdict is kept beside the EPUB, because the check takes longer than everything else."""
    note, jar = path + ".check.json", os.environ.get("EPUBCHECK_JAR")
    if os.path.exists(note) and os.path.getmtime(note) >= os.path.getmtime(path):
        with open(note, encoding="utf-8") as handle:
            return json.load(handle)
    if not jar:
        return None
    run = subprocess.run(["java", "-XX:+UseSerialGC", "-XX:TieredStopAtLevel=1", "-jar", jar, path], capture_output=True, timeout=600)
    text = (run.stdout + run.stderr).decode("utf-8", "replace")
    found = re.search(r"(\d+) fatals? / (\d+) errors? / (\d+) warnings?", text)
    codes = sorted(set(re.findall(r"^(?:ERROR|FATAL)\(([A-Z]+-\w+)\)", text, re.M)))
    if not found:
        return {"text": text[-300:]}
    verdict = {"fatal": int(found[1]), "errors": int(found[2]), "warnings": int(found[3]), "codes": codes}
    with open(note, "w", encoding="utf-8") as handle:
        json.dump(verdict, handle)
    return verdict


def load(folder):
    """The truth for one document; kept in a cache file because reading a long PDF twice is a waste."""
    with open(os.path.join(folder, "doc.json"), encoding="utf-8") as handle:
        info = json.load(handle)
    pages_dir = os.path.join(folder, "html")
    html = None
    if os.path.isdir(pages_dir) and os.listdir(pages_dir):
        html = read_html([os.path.join(pages_dir, name) for name in sorted(os.listdir(pages_dir))], info.get("skip", ()), info.get("main"))
    known = {word for unit in html.units for word in unit.tokens} if html else set()
    source = os.path.join(folder, "doc.pdf")
    pages, lines = read_pdf(source, info.get("heads"), known)
    return Document(info, pages, lines, second_reading(source), html, outline(source), pdf_images(source))


def one(job):
    folder, name, again, label, check = job
    label = label if name.startswith("ours") else ""
    made = convert(folder, name, again, label)
    if "error" in made:
        return folder, name, made
    truth = load(folder)
    path = os.path.join(folder, "epub", name + label + ".epub")
    result = truth.measure(read_epub(path))
    result.update(made)
    result["check"] = epubcheck(path) if check else None
    result["pages"], result["headingSource"], result["droppedBlocks"] = truth.pages, truth.heading_source, truth.dropped
    return folder, name, result


# ---------------------------------------------------------------- the table

def paragraph_f1(result):
    """Against the HTML where there is one, otherwise by the rule on the printed lines."""
    source = result["paragraphs"] or result["rule"]
    return source["f1"]


METRICS = {   # name: (value of one result, larger is better, band inside which two results count as equal)
    "word recall": (lambda r: r["words"]["recall"], True, 0.005),
    "word precision": (lambda r: r["words"]["precision"], True, 0.005),
    "word order": (lambda r: r["words"]["order"], True, 0.005),
    "paragraph F1": (paragraph_f1, True, 0.01),
    "whole paragraphs": (lambda r: r["paragraphs"]["whole"] if r["paragraphs"] else None, True, 0.01),
    "heading F1": (lambda r: r["headings"]["f1"] if r["headings"]["truth"] else None, True, 0.01),
    "heads left": (lambda r: r["heads"]["left"] / r["heads"]["printed"] if r["heads"]["printed"] else None, False, 0.005),
    "body lines lost": (lambda r: r["lines"]["lost"] / max(1, r["lines"]["printed"]), False, 0.005),
}


def percent(value, digits=1):
    return "–" if value is None else f"{100 * value:.{digits}f}"


def cells(r):
    p, u, h, w = r["paragraphs"], r["rule"], r["headings"], r["words"]
    check = r.get("check") or {}
    return [percent(w["recall"]), percent(w["precision"]), percent(w["order"]),
            percent(p["f1"]) if p else "–", f"{percent(p['precision'], 0)}/{percent(p['recall'], 0)}" if p else "–",
            f"{p['splits']}/{p['joins']}/{p['lost']}" if p else "–", percent(p["whole"], 0) if p else "–",
            percent(u["f1"]), f"{u['split']}/{u['same']} {u['joined']}/{u['apart']}",
            percent(h["f1"]) if h["truth"] else "–", f"{h['right']}/{h['truth']} +{h['wrong']}", percent(h["levels"], 0),
            f"{r['heads']['left']}/{r['heads']['printed']}", f"{r['lines']['lost']} ({r['lines']['edge']})",
            f"{r['tables'].get('found', '?')}/{r['tables']['truth']} m{r['tables']['made']}",
            f"{r['lists']['right']}/{r['lists']['truth']}" if r["lists"] else "–",
            f"{r['pictures']['files']}/{r['pictures']['different']}", str(r["pictures"]["drawings"]),
            f"{check.get('fatal', 0) + check['errors']}" if "errors" in check else "–", f"{r['seconds']:.0f}", f"{r['size'] // 1024}"]


HEADER = ["document", "converter", "word R", "word P", "order", "par F1", "P/R", "split/join/lost", "whole", "rule F1", "split joined",
          "head F1", "right/true +wrong", "level", "heads left", "lines lost", "tables", "lists", "pict.", "draw.", "check", "s", "KB"]


def table(rows):
    widths = [max(len(str(row[at])) for row in rows) for at in range(len(rows[0]))]
    return "\n".join("  ".join(str(cell).ljust(width) for cell, width in zip(row, widths)).rstrip() for row in rows)


def summary(results, ours="ours"):
    """Mean over the documents, and won/lost/tied against the best Calibre setting: over the whole set for the mean,
    and for each document separately for the count, which is the harder reading."""
    documents = sorted(results)
    rivals = [name for name in CALIBRE if all(name in results[d] for d in documents)]
    rows, verdict = [["metric", "ours", *rivals, "won", "lost", "tied", "best Calibre"]], {}
    for metric, (value, larger, band) in METRICS.items():
        def values(name):
            found = [value(results[d][name]) for d in documents if name in results[d] and "error" not in results[d][name]]
            return [item for item in found if item is not None]
        means = {name: statistics.mean(values(name)) if values(name) else None for name in [ours, *rivals]}
        best = (max if larger else min)((n for n in rivals if means[n] is not None), key=lambda n: means[n], default=None)
        won = lost = tied = 0
        for d in documents:
            mine = results[d].get(ours)
            if not mine:
                continue
            others = [value(results[d][n]) for n in rivals if n in results[d] and "error" not in results[d][n]]
            others = [item for item in others if item is not None]
            if not others:
                continue
            other = max(others) if larger else min(others)
            own = value(mine) if "error" not in mine else (0 if larger else 1)
            gap = (own - other) * (1 if larger else -1)
            if abs(gap) <= band:
                tied += 1
            elif gap > 0:
                won += 1
            else:
                lost += 1
        rows.append([metric, percent(means.get(ours), 2), *[percent(means[n], 2) for n in rivals], won, lost, tied, best or "–"])
        verdict[metric] = {"ours": means.get(ours), "calibre": means.get(best), "setting": best, "won": won, "lost": lost, "tied": tied}
    return rows, verdict


def released(verdict):
    """The condition agreed with the user, with the bands fixed before the first measurement of our converter."""
    def better(name):
        item, larger = verdict[name], METRICS[name][1]
        if item["ours"] is None or item["calibre"] is None:
            return False
        return (item["ours"] > item["calibre"] if larger else item["ours"] < item["calibre"]) and item["won"] > item["lost"]

    def level(name):
        item = verdict[name]
        return item["ours"] is not None and item["ours"] >= item["calibre"] - METRICS[name][2]
    return {"paragraphs": better("paragraph F1"), "headings": better("heading F1"), "running heads": better("heads left"),
            "words": level("word recall") and level("word precision")}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("folder")
    parser.add_argument("--only")
    parser.add_argument("--converters", default="ours," + ",".join(CALIBRE))
    parser.add_argument("--again", default="")
    parser.add_argument("--json")
    parser.add_argument("--check", action="store_true")
    parser.add_argument("--label", default="")
    parser.add_argument("--details", action="store_true")
    parser.add_argument("--jobs", type=int, default=2)
    options = parser.parse_args()
    folder = os.path.abspath(options.folder)
    ids = sorted(name for name in os.listdir(folder) if os.path.exists(os.path.join(folder, name, "doc.json")))
    if options.only:
        ids = [name for name in ids if name in options.only.split(",")]
    names, again = options.converters.split(","), options.again.split(",")
    label = "-" + options.label if options.label else ""
    jobs = [(os.path.join(folder, d), name, name in again, label, options.check) for d in ids for name in names]
    results = {d: {} for d in ids}
    with concurrent.futures.ProcessPoolExecutor(options.jobs) as pool:
        for path, name, result in pool.map(one, jobs):
            results[os.path.basename(path)][name] = result
    rows = [HEADER]
    for d in ids:
        for name in names:
            r = results[d][name]
            rows.append([d, name, "FAILED " + r["error"].strip().replace("\n", " ")[-90:]] + [""] * (len(HEADER) - 3) if "error" in r
                        else [d, name, *cells(r)])
    print(table(rows))
    if "ours" in names and any(name in CALIBRE for name in names):
        means, verdict = summary(results)
        print("\n" + table(means))
        print("\nrelease condition:", ", ".join(f"{key}: {'met' if ok else 'NOT met'}" for key, ok in released(verdict).items()))
    if options.details:
        for d in ids:
            for name in names:
                r = results[d][name]
                if "error" not in r:
                    print(f"\n{d} {name}: heads left {r['heads']['samples']}\n  lines lost {r['lines']['samples']}")
                    for part, samples in (("paragraphs", r["paragraphs"] and r["paragraphs"]["samples"]), ("headings", r["headings"]["samples"])):
                        for kind, found in (samples or {}).items():
                            print(f"  {part} {kind}:" + "".join(f"\n    {text}" for text in found[:12]))
    if options.json:
        with open(options.json, "w", encoding="utf-8") as handle:
            json.dump(results, handle, ensure_ascii=False, indent=1)


if __name__ == "__main__":
    main()
