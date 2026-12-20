"""Profiles: drawn cross-sections (outline + holes, optional corner radius per point).

Same rules as the app (web/js/profile.js). Points are (a, b) or (a, b, r) in nm in the part's
cross-section plane, centred on the part centre: for a part along x, a is y and b is z.
"""
import math

EPS = 1e-9


def _area(loop):
    s = 0.0
    for i, p in enumerate(loop):
        q = loop[(i + 1) % len(loop)]
        s += p[0] * q[1] - q[0] * p[1]
    return s / 2


def _cross(o, p, q):
    return (p[0] - o[0]) * (q[1] - o[1]) - (p[1] - o[1]) * (q[0] - o[0])


def _segments_cross(p1, p2, q1, q2):
    d1, d2 = _cross(p1, p2, q1), _cross(p1, p2, q2)
    d3, d4 = _cross(q1, q2, p1), _cross(q1, q2, p2)
    return (((d1 > EPS and d2 < -EPS) or (d1 < -EPS and d2 > EPS))
            and ((d3 > EPS and d4 < -EPS) or (d3 < -EPS and d4 > EPS)))


def _self_intersects(loop):
    n = len(loop)
    for i in range(n):
        for j in range(i + 1, n):
            if abs(i - j) <= 1 or (i == 0 and j == n - 1):
                continue
            if _segments_cross(loop[i], loop[(i + 1) % n], loop[j], loop[(j + 1) % n]):
                return True
    return False


def _loops_cross(a, b):
    return any(_segments_cross(a[i], a[(i + 1) % len(a)], b[j], b[(j + 1) % len(b)])
               for i in range(len(a)) for j in range(len(b)))


def point_in_polygon(x, y, poly):
    c = False
    j = len(poly) - 1
    for i in range(len(poly)):
        xi, yi = poly[i][0], poly[i][1]
        xj, yj = poly[j][0], poly[j][1]
        if (yi > y) != (yj > y) and x < (xj - xi) * (y - yi) / (yj - yi) + xi:
            c = not c
        j = i
    return c


def _check_loop(loop, what):
    if not isinstance(loop, (list, tuple)) or len(loop) < 3:
        return f"{what} needs at least 3 points"
    for v in loop:
        if not isinstance(v, (list, tuple)) or len(v) < 2 or not all(isinstance(x, (int, float)) and math.isfinite(x) for x in v[:2]):
            return f"{what}: every point needs two numbers"
        if len(v) > 2 and not (isinstance(v[2], (int, float)) and v[2] >= 0):
            return f"{what}: corner radii must be zero or positive"
    for i in range(len(loop)):
        a, b = loop[i], loop[(i + 1) % len(loop)]
        if math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-6:
            return f"{what} has two points at the same place"
    if _self_intersects(loop):
        return f"{what} crosses itself"
    seen = set()
    for v in loop:
        k = (round(v[0] * 1e6), round(v[1] * 1e6))
        if k in seen:
            return f"{what} touches itself at ({round(v[0], 4):g}, {round(v[1], 4):g})"
        seen.add(k)
    if abs(_area(loop)) < 1e-6:
        return f"{what} has no area"
    return None


def validate_profile(outer, holes=()):
    """Error message, or None if the profile can be built."""
    err = _check_loop(outer, "The outline")
    if err:
        return err
    holes = list(holes or [])
    for k, h in enumerate(holes, 1):
        err = _check_loop(h, f"Hole {k}")
        if err:
            return err
        if _loops_cross(outer, h) or not all(point_in_polygon(v[0], v[1], outer) for v in h):
            return f"Hole {k} must lie inside the outline"
        for j in range(k - 1):
            g = holes[j]
            if _loops_cross(g, h) or point_in_polygon(h[0][0], h[0][1], g) or point_in_polygon(g[0][0], g[0][1], h):
                return f"Holes {j + 1} and {k} overlap"
    return None


def _tidy(loop):
    out = []
    for v in loop:
        a, b = round(float(v[0]), 4), round(float(v[1]), 4)
        r = float(v[2]) if len(v) > 2 else 0.0
        out.append([_int(a), _int(b), _int(round(r, 4))] if r > 0 else [_int(a), _int(b)])
    return out


def _int(x):
    return int(x) if x == int(x) else x


def recenter(outer, holes=()):
    """Shift so the outline's bounding box is centred on (0, 0). Returns (outer, holes, (da, db))."""
    xs = [v[0] for v in outer]
    ys = [v[1] for v in outer]
    da, db = (min(xs) + max(xs)) / 2, (min(ys) + max(ys)) / 2

    def move(loop):
        return _tidy([(v[0] - da, v[1] - db, v[2] if len(v) > 2 else 0) for v in loop])
    return move(outer), [move(h) for h in holes or []], (da, db)


def half_size(outer):
    """Half sizes (a, b) of the outline's bounding box around the origin."""
    return (max(abs(v[0]) for v in outer), max(abs(v[1]) for v in outer))
