"""Original 16:9 line illustrations for the field-to-laboratory story."""

from artwork import INK, GOLD, RUST, PAPER, face


def icon(d, kind, x, y, r):
    def xy(a, b):
        return round(x + a * r / 100), round(y + b * r / 100)

    def line(*points, w=5, c=INK):
        d.line([xy(*p) for p in points], fill=c, width=max(2, round(w * r / 100)), joint="curve")

    def rect(a, b, c, e, fill=PAPER, w=5):
        d.rounded_rectangle(
            (*xy(a, b), *xy(c, e)), round(r * 0.06), fill=fill, outline=INK, width=round(w * r / 100)
        )

    if kind == "bag":
        rect(-64, -84, 64, 86, "#EEE1CF")
        d.polygon([xy(-60, 19), xy(-42, 14), xy(7, 25), xy(61, 14), xy(61, 81), xy(-60, 81)], fill=RUST)
        line((-61, -69), (61, -69))
        rect(-46, -39, 46, 43, "white", 3)
        for j in range(19):
            u = -36 + j * 4
            line((u, -23), (u, 6), w=[1, 3, 2, 1, 1, 2, 2][j % 7])
        d.text(xy(0, 24), "FIELD-2026-017", font=face(round(r * 0.095)), anchor="mm", fill=INK)
        for a, b in [(-50, 44), (40, 53), (-20, 74), (-22, 62), (4, 53), (41, 69), (21, 70), (-39, 66)]:
            d.ellipse((*xy(a, b), *xy(a + 4, b + 3)), fill=GOLD)
    elif kind == "field":
        line((-65, 37), (-4, 7), (64, 37), (3, 72), (-65, 37))
        for i in [0, 14, 28, 42]:
            line((-49 + i, 43 + i * 0.46), (11 + i, 15 + i * 0.45), w=3)
        d.ellipse((*xy(-36, -76), *xy(36, -4)), fill=INK)
        d.polygon([xy(-31, -22), xy(0, 21), xy(31, -22)], fill=INK)
        d.ellipse((*xy(-16, -56), *xy(16, -24)), fill=PAPER)
    elif kind == "flask":
        d.polygon([xy(-48, 59), xy(-23, 9), xy(22, 9), xy(48, 59)], fill=RUST)
        line((-30, -65), (30, -65))
        line((-20, -63), (-20, -15), (-61, 60), (-53, 69), (53, 69), (61, 60), (20, -15), (20, -63))
        for j in range(3):
            line((-18, j * 14 - 50), (-8, j * 14 - 50), w=3)
        for a, b in [(-19, 32), (2, 19), (11, 44)]:
            d.ellipse((*xy(a, b), *xy(a + 9, b + 9)), fill=PAPER)
    elif kind == "pass":
        d.ellipse((*xy(-62, -62), *xy(62, 62)), fill=PAPER, outline=INK, width=6)
        line((-35, -4), (-7, 24), (36, -23), w=11, c=RUST)
    elif kind == "bars":
        for j in range(3):
            rect(-56 + 41 * j, 19 - 32 * j, -31 + 41 * j, 61, [PAPER, RUST, INK][j])
        line((-62, -10), (16, -73), (37, -67), w=4)
    elif kind == "sieve":
        rect(-71, -16, 71, 26)
        for j in range(12):
            line((-60 + j * 10, -10), (-60 + j * 10, 19), w=2)
        line((-66, 5), (66, 5), w=2)
        for j in range(23):
            a, b = j * 37 % 98 - 51, (-60 + j % 6 * 6) if j % 3 else (38 + j % 9 * 4)
            d.ellipse((*xy(a, b), *xy(a + 7, b + 7)), fill=RUST)
    else:
        rect(-51, -68, 51, 68)
        for j in range(4):
            line((-34, -44 + j * 19), (31, -44 + j * 19), w=4)
        if kind == "grid":
            for j in range(3):
                line((-30 + 26 * j, -43), (-30 + 26 * j, 36), w=3)
        if kind == "report":
            d.ellipse((*xy(2, 9), *xy(57, 64)), fill=RUST)
            line((13, 37), (25, 48), (45, 25), c=PAPER, w=5)
