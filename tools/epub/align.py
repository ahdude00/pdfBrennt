"""Word alignment between two texts, moved pieces included."""
import bisect, difflib


def grams(words, start, end, size):
    """n-grams that occur exactly once in the range -> position"""
    seen = {}
    for at in range(start, end - size + 1):
        key = tuple(words[at:at + size]) if size > 1 else words[at]
        seen[key] = -1 if key in seen else at
    return seen


def rising(pairs):
    """Longest run of pairs that rises on both sides."""
    tails, links, back = [], [], []
    for index, (_, b) in enumerate(pairs):
        at = bisect.bisect_left(tails, b)
        if at == len(tails):
            tails.append(b)
            links.append(index)
        else:
            tails[at] = b
            links[at] = index
        back.append(links[at - 1] if at else -1)
    chain, index = [], links[-1] if links else -1
    while index >= 0:
        chain.append(pairs[index])
        index = back[index]
    return chain[::-1]


def in_order(a, b, out, a0, a1, b0, b1, sizes=(8, 4, 2, 1)):
    stack = [(a0, a1, b0, b1)]
    while stack:
        a0, a1, b0, b1 = stack.pop()
        while a0 < a1 and b0 < b1 and a[a0] == b[b0]:
            out[a0] = b0
            a0 += 1
            b0 += 1
        while a0 < a1 and b0 < b1 and a[a1 - 1] == b[b1 - 1]:
            a1 -= 1
            b1 -= 1
            out[a1] = b1
        if a0 >= a1 or b0 >= b1:
            continue
        chain = []
        for size in sizes:
            left, right = grams(a, a0, a1, size), grams(b, b0, b1, size)
            pairs = sorted((at, right[key]) for key, at in left.items() if at >= 0 and right.get(key, -1) >= 0)
            chain = rising(pairs)
            if chain:
                break
        if chain:
            at_a, at_b = a0, b0
            for x, y in chain:
                if x < at_a or y < at_b:
                    continue
                stack.append((at_a, x, at_b, y))
                while x < a1 and y < b1 and a[x] == b[y]:
                    out[x] = y
                    x += 1
                    y += 1
                at_a, at_b = x, y
            stack.append((at_a, a1, at_b, b1))
        elif (a1 - a0) * (b1 - b0) <= 4_000_000:
            for x, y, size in difflib.SequenceMatcher(None, a[a0:a1], b[b0:b1], autojunk=False).get_matching_blocks():
                for step in range(size):
                    out[a0 + x + step] = b0 + y + step


def drop_strays(out):
    """A single common word matched in the middle of unrelated text says nothing: forget it."""
    size = len(out)
    lone = []
    for at, value in enumerate(out):
        if value < 0:
            continue
        near = False
        for step in range(1, 5):
            for other in (at - step, at + step):
                if 0 <= other < size and out[other] >= 0 and abs((out[other] - value) - (other - at)) <= 3:
                    near = True
        if not near:
            lone.append(at)
    for at in lone:
        out[at] = -1


def moved(a, b, out, used):
    """Match what is left over anywhere in the other text, longest pieces first."""
    for size in (8, 5, 3, 2):
        left, right = {}, {}
        for words, busy, seen in ((a, [v >= 0 for v in out], left), (b, used, right)):
            run = 0
            for at in range(len(words)):
                run = 0 if busy[at] else run + 1
                if run >= size:
                    key = tuple(words[at - size + 1:at + 1])
                    seen[key] = -1 if key in seen else at - size + 1
        for key, x in sorted(left.items(), key=lambda item: item[1]):
            y = right.get(key, -1)
            if x < 0 or y < 0 or out[x] >= 0 or used[y]:
                continue
            while x > 0 and y > 0 and out[x - 1] < 0 and not used[y - 1] and a[x - 1] == b[y - 1]:
                x -= 1
                y -= 1
            while x < len(a) and y < len(b) and out[x] < 0 and not used[y] and a[x] == b[y]:
                out[x] = y
                used[y] = True
                x += 1
                y += 1


def align(a, b, units=()):
    """For every word of a the place of the same word in b, or -1. `units` are (start, end) ranges of a that may be
    found as a whole somewhere else even when they are too short or too common for an n-gram."""
    out = [-1] * len(a)
    in_order(a, b, out, 0, len(a), 0, len(b))
    drop_strays(out)
    used = [False] * len(b)
    for value in out:
        if value >= 0:
            used[value] = True
    moved(a, b, out, used)
    grow(a, b, out)
    for value in out:
        if value >= 0:
            used[value] = True
    places = {}
    for at, word in enumerate(b):
        if not used[at]:
            places.setdefault(word, []).append(at)
    expected = 0
    for start, end in units:
        found = [value for value in out[start:end] if value >= 0]
        if found:
            expected = found[-1]
            continue
        if not 0 < end - start <= 12:
            continue
        spots = [at for at in places.get(a[start], []) if b[at:at + end - start] == a[start:end]
                 and not any(used[at:at + end - start])]
        if spots:
            at = min(spots, key=lambda spot: abs(spot - expected))
            for step in range(end - start):
                out[start + step] = at + step
                used[at + step] = True
            expected = at
    return out


def grow(a, b, out, take=()):
    """Words left over beside a match: when the next word on both sides is the same, it belongs to the match. For
    the places in `take` this also holds when the word was matched elsewhere before."""
    used = {value for value in out if value >= 0}
    for step, places in ((1, range(len(a) - 1)), (-1, range(len(a) - 1, 0, -1))):
        for at in places:
            if out[at] >= 0 and (out[at + step] < 0 or out[at] + step in take) and 0 <= out[at] + step < len(b):
                spot = out[at] + step
                if spot not in used and a[at + step] == b[spot]:
                    used.discard(out[at + step])
                    out[at + step] = spot
                    used.add(spot)


def order_share(out):
    """Share of the matched words that also come in the right order."""
    pairs = [(at, value) for at, value in enumerate(out) if value >= 0]
    return len(rising(pairs)) / len(pairs) if pairs else 0.0
