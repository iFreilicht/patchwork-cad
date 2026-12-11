"""Draws the icons SolidCraft has none for, with its authoring helpers and in its style (solidcraft/STYLE_GUIDE.md), into src/assets/icons/drawn. Run: python3 src/cad/icons/draw.py"""
import math
import re
import pathlib
import sys

# No __pycache__ beside the vendored helpers.
sys.dont_write_bytecode = True
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent / "solidcraft"))
from lib import Icon, Iso, cylinder, ell, poly, arcpts, arc_samples, f, INK, GAP, GUIDE, P1, P3, A1, A2, A3, OW, AW  # noqa: E402
from bases import GREY, arrow, grey_cube  # noqa: E402

BLUE = (A1, A2, A3)
OUT = pathlib.Path(__file__).resolve().parents[1] / "src" / "assets" / "icons" / "drawn"


def extent(icon):
    """The larger side of the box round everything an icon draws, strokes included."""
    xs, ys = [], []
    for e in icon.els:
        w = re.search(r'stroke-width="([\d.]+)"', e)
        hw = float(w.group(1)) / 2 if w else 0
        d = re.search(r' d="([^"]+)"', e)
        if d:
            nums = [float(v) for v in re.findall(r"-?[\d.]+", re.sub(r"A[^MLCQAZ]*", "", d.group(1)))]
            points = list(zip(nums[0::2], nums[1::2])) + arc_samples(d.group(1))
            xs += [x + s * hw for x, _ in points for s in (-1, 1)]
            ys += [y + s * hw for _, y in points for s in (-1, 1)]
        c = re.search(r'cx="([-\d.]+)" cy="([-\d.]+)" r="([\d.]+)"', e)
        if c:
            x, y, r = map(float, c.groups())
            xs += [x - r, x + r]
            ys += [y - r, y + r]
    return max(max(xs) - min(xs), max(ys) - min(ys))


def fitted(draw, size=56):
    """Draws at the scale that makes the icon `size` units at its largest, as SolidCraft's are, centred."""
    k = 1.0
    for _ in range(3):
        k *= size / extent(draw(k))
    return draw(k).recenter()


def write(icon):
    body = "\n".join("  " + e for e in icon.els)
    (OUT / f"{icon.name}.svg").write_text(f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">\n  <title>{icon.title}</title>\n{body}\n</svg>\n')


def ellipse_arrow(ic, cx, cy, rx, ry, t0, t1, colour=A3, w=AW, head=9, width=9, gap=0):
    """An action arrow along a screen-aligned ellipse from angle t0 to t1 (degrees; 0 right, 90 down), its head at t1, pointing along the curve's last chord."""
    def at(t):
        a = math.radians(t)
        return (cx + rx * math.cos(a), cy + ry * math.sin(a))
    tip = at(t1)
    step = 0.25 if t1 > t0 else -0.25
    tb = t1
    while math.dist(at(tb), tip) < head:
        tb -= step
    base = at(tb)
    dx, dy = tip[0] - base[0], tip[1] - base[1]
    d = math.hypot(dx, dy)
    dx, dy = dx / d, dy / d
    head_d = poly([tip, (base[0] - dy * width / 2, base[1] + dx * width / 2), (base[0] + dy * width / 2, base[1] - dx * width / 2)])
    # The shaft runs a little into the head, so they meet without a gap.
    shaft = arcpts(cx, cy, rx, ry, t0, tb + 4 * step)
    if gap:
        ic.stroke(shaft, GAP, w + 2 * gap)
        ic.stroke(head_d, GAP, 2 * gap, fill=GAP)
    ic.stroke(shaft, colour, w)
    ic.fill(head_d, colour)


def double_arrow(ic, a, b, colour=A3, length=8, width=8.5):
    """A straight arrow with a head at both ends."""
    dx, dy = b[0] - a[0], b[1] - a[1]
    d = math.hypot(dx, dy)
    dx, dy = dx / d, dy / d
    def head(tip, sx, sy):
        base = (tip[0] - sx * length, tip[1] - sy * length)
        return poly([tip, (base[0] - sy * width / 2, base[1] + sx * width / 2), (base[0] + sy * width / 2, base[1] - sx * width / 2)])
    shaft = poly([(a[0] + dx * (length - 1), a[1] + dy * (length - 1)), (b[0] - dx * (length - 1), b[1] - dy * (length - 1))], False)
    ic.stroke(shaft, colour, AW)
    ic.fill(head(b, dx, dy), colour)
    ic.fill(head(a, -dx, -dy), colour)


def slab(ic, iso, half=16, z=5):
    """The base a joint's moving part sits on."""
    iso.box(ic, -half, -half, 0, half, half, z, GREY)


def pin(ic, iso, r, z0, z1, x=0, y=0, cols=BLUE):
    """A vertical cylinder from z0 to z1, its axis through (x, y)."""
    rx, ry = iso.ellipse_r(r)
    X, Y = iso.p(x, y, z1)
    cylinder(ic, X, Y, rx, (z1 - z0) * iso.k, cols, ry=ry)


def around(ic, iso, r, z, x=0, y=0, t0=165, t1=15):
    """A rotation arrow round a vertical axis through (x, y), in front of what is on it."""
    rx, ry = iso.ellipse_r(r)
    cx, cy = iso.p(x, y, z)
    ellipse_arrow(ic, cx, cy, rx, ry, t0, t1, gap=1.2)


def rotate(k):
    ic = Icon("rotate", "Rotate")
    iso = grey_cube(ic, 40 * k)
    around(ic, iso, 21, 15)
    return ic


def revolute(k):
    ic = Icon("revolute", "Revolute joint")
    iso = Iso(k)
    slab(ic, iso, half=12)
    pin(ic, iso, 5, 5, 27)
    around(ic, iso, 11, 17)
    return ic


def cylindrical(k):
    ic = Icon("cylindrical", "Cylindrical joint")
    iso = Iso(k)
    slab(ic, iso, half=12)
    pin(ic, iso, 5, 5, 22)
    around(ic, iso, 11, 13)
    arrow(ic, iso.p(0, 0, 23), iso.p(0, 0, 39))
    return ic


def slider(k):
    ic = Icon("slider", "Slider joint")
    iso = Iso(k)
    iso.box(ic, -18, -5, 0, 18, 5, 5, GREY)
    iso.box(ic, -6, -8, 5, 6, 8, 14, BLUE)
    double_arrow(ic, iso.p(-17, 0, 24), iso.p(17, 0, 24))
    return ic


def pin_slot(k):
    ic = Icon("pin_slot", "Pin-slot joint")
    iso = Iso(k)
    slab(ic, iso)
    # The slot: a stadium along x in the slab's top, its floor in shadow.
    r, x0, x1 = 4.5, -9, 9
    ring = [(x1 + r * math.cos(a), r * math.sin(a)) for a in (math.radians(-90 + 180 * i / 24) for i in range(25))]
    ring += [(x0 + r * math.cos(a), r * math.sin(a)) for a in (math.radians(90 + 180 * i / 24) for i in range(25))]
    top = poly([iso.p(x, y, 5) for x, y in ring])
    ic.fill(top, P3)
    ic.stroke(top, INK, OW)
    pin(ic, iso, 3.5, 5, 20, x=x0)
    arrow(ic, iso.p(-2, 0, 5), iso.p(14, 0, 5), gap=1.2)
    return ic


def planar(k):
    ic = Icon("planar", "Planar joint")
    iso = Iso(k)
    slab(ic, iso, half=17)
    # A plate in the slab's back corner, free to slide along both of its directions.
    iso.box(ic, -15, -15, 5, -3, -3, 10, BLUE)
    arrow(ic, iso.p(-2, -9, 5), iso.p(15, -9, 5), gap=1.2)
    arrow(ic, iso.p(-9, -2, 5), iso.p(-9, 15, 5), gap=1.2)
    return ic


def ball(k):
    ic = Icon("ball", "Ball joint")
    # A ball resting on a base, and a turn over it.
    iso = Iso(k)
    slab(ic, iso, half=13)
    r = 13 * k
    cx, cy = iso.p(0, 0, 5 + 11)
    ic.fill(ell(cx, cy, r), A1)
    ic.fill(f"M{f(cx + r * 0.7)} {f(cy - r * 0.71)}A{f(r)} {f(r)} 0 0 1 {f(cx - r * 0.71)} {f(cy + r * 0.7)}A{f(r * 1.3)} {f(r * 1.3)} 0 0 0 {f(cx + r * 0.7)} {f(cy - r * 0.71)}Z", A2)
    ic.stroke(ell(cx, cy, r), INK, OW)
    ic.stroke(f"M{f(cx + r - 0.2)} {f(cy + 1)}A{f(r)} {f(r * 0.3)} 0 0 1 {f(cx - r + 0.2)} {f(cy + 1)}", INK, OW)
    ellipse_arrow(ic, cx, cy, r + 7, r + 7, 200, 335, gap=1.2)
    return ic


def delay():
    ic = Icon("delay", "Delay")
    glass = "M20 10L44 10C44 23 35 27 35 32C35 37 44 41 44 54L20 54C20 41 29 37 29 32C29 27 20 23 20 10Z"
    ic.fill(glass, P1)
    ic.fill("M23.5 51L40.5 51C39.5 45 34 41.5 32 41.5C30 41.5 24.5 45 23.5 51Z", A2)
    ic.fill("M25 19L39 19C37.5 24 33.5 26.5 32 28C30.5 26.5 26.5 24 25 19Z", A1)
    ic.stroke("M32 29L32 41", A3, 2.55)
    ic.stroke(glass, INK, OW)
    ic.stroke("M15 8L49 8", INK, AW)
    ic.stroke("M15 56L49 56", INK, AW)
    return ic.recenter()


def code():
    ic = Icon("code", "Code")
    page = "M14 6L38 6L52 20L52 58L14 58Z"
    ic.fill(page, P1)
    ic.stroke(page, INK, OW)
    ic.stroke("M38 6L38 20L52 20", INK, OW)
    ic.stroke("M28.5 27C25 27 25 29.5 25 32.5L25 35.5C25 38.5 24 40 21 40C24 40 25 41.5 25 44.5L25 47.5C25 50.5 25 53 28.5 53", A3, 3.4)
    ic.stroke("M37.5 27C41 27 41 29.5 41 32.5L41 35.5C41 38.5 42 40 45 40C42 40 41 41.5 41 44.5L41 47.5C41 50.5 41 53 37.5 53", A3, 3.4)
    return ic


def annotation():
    ic = Icon("annotation", "Annotation")
    # A document shown at a point of the model: a leader from a point on a slab to a page.
    iso = Iso(0.8, 22, 44)
    iso.box(ic, -14, -14, 0, 14, 14, 4, GREY)
    dot = iso.p(0, 0, 4)
    page = "M34 6L49 6L57 14L57 36L34 36Z"
    ic.stroke(poly([dot, (38, 36)], False), GAP, 3 + 2.4)
    ic.stroke(poly([dot, (38, 36)], False), A3, 3)
    ic.fill(page, P1)
    ic.stroke(page, INK, OW)
    ic.stroke("M49 6L49 14L57 14", INK, OW)
    for y in (20, 25, 30):
        ic.stroke(f"M39 {y}L{52 if y < 30 else 46} {y}", GUIDE, 2.55)
    ic.dot(dot[0], dot[1], 4.2, A3)
    return ic.recenter()


def c_midpoint():
    ic = Icon("c_midpoint", "Midpoint")
    # SolidCraft's constraint icons: the line in the foreground colour, the constraint's mark in the accent. The mark is the triangle the view's glyph for it is (sketchGeometry.ts, SYMBOLS), standing on the line's middle.
    ic.stroke("M8 43L56 43", "currentColor", AW)
    tri = poly([(32, 24), (43, 43), (21, 43)])
    ic.stroke(tri, GAP, AW + 2 * 1.2, fill=GAP)
    ic.stroke(tri, A3, AW, fill=A1)
    return ic.recenter()


if __name__ == "__main__":
    OUT.mkdir(parents=True, exist_ok=True)
    for draw in (rotate, revolute, cylindrical, slider, pin_slot, planar, ball):
        write(fitted(draw))
    for draw in (delay, code, annotation, c_midpoint):
        write(draw())
