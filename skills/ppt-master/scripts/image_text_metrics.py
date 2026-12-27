#!/usr/bin/env python3
"""
PPT Master - Image Text Metrics

Measure ink inside existing OCR lines and reconcile nearby body text sizes.
All geometry is in canvas pixels unless explicitly marked as image pixels.

Usage:
    from image_text_metrics import measure_line_ink_metrics

Examples:
    metrics = measure_line_ink_metrics(image, image.width / canvas_width, line)

Dependencies:
    Pillow and PPT Master sibling modules
"""

from __future__ import annotations

import math
import statistics
from collections.abc import Callable
from copy import copy
from dataclasses import dataclass
from typing import TYPE_CHECKING

from PIL import Image, ImageColor

from text_measure import is_cjk_char, measure_text

if TYPE_CHECKING:
    from image_ocr import Block

DEFAULT_FAMILY = "Microsoft YaHei"


@dataclass
class Line:
    text: str
    score: float
    x: float
    y: float
    w: float
    h: float

    @classmethod
    def from_dict(cls, row: dict) -> Line:
        """Read just the geometry and text fields, leaving review annotations intact."""
        return cls(row["text"], row.get("score", 1.0), row["x"], row["y"], row["w"], row["h"])


@dataclass
class InkMetrics:
    font_size: float = 0.0
    ink_height: float = 0.0
    ink_width: float = 0.0
    ink_top_canvas: float = 0.0
    ink_bottom_canvas: float = 0.0
    confidence: float = 0.0
    glyph_ratio: float = 0.0
    reliable: bool = False
    fallback_reason: str | None = None


@dataclass
class FontEstimate:
    font_size: float
    source: str
    confidence: float
    fallback_reason: str | None = None


def color_distance(first: str, second: str) -> float:
    """Return the Euclidean RGB distance between two ink colors."""
    return math.dist(ImageColor.getrgb(first)[:3], ImageColor.getrgb(second)[:3])


def _border_median(crop: Image.Image) -> tuple[float, ...]:
    """Use the same RGB background for color sampling and ink separation."""
    width, height = crop.size
    pixels = crop.load()
    border = [pixels[x, y] for x in range(width) for y in (0, height - 1)]
    border.extend(pixels[x, y] for y in range(height) for x in (0, width - 1))
    return tuple(statistics.median(channel) for channel in zip(*border))


def sample_ink_color(crop: Image.Image, background: tuple[float, ...] | None = None) -> str:
    """Sample pixels beyond 60% of the maximum RGB distance from the border."""
    background = background or _border_median(crop)
    pixels = crop.get_flattened_data() if hasattr(crop, "get_flattened_data") else crop.getdata()
    far = max(math.dist(pixel, background) for pixel in pixels)
    ink = [pixel for pixel in pixels if math.dist(pixel, background) > 0.6 * far]
    if not ink:
        return "#000000"
    return "#" + "".join(f"{round(statistics.fmean(channel)):02X}" for channel in zip(*ink))


def _glyph_ratio(text: str, ink_aspect: float) -> float:
    """Estimate the ink span as a fraction of the em, ignoring spaces and punctuation."""
    chars = [ch for ch in text if ch.isalnum()]
    if not chars:
        return 0.0
    latin = [ch for ch in chars if not is_cjk_char(ch)]
    if not latin and len(chars) == len(text):
        # Full-width letters occupy square advances. Blend the nominal face
        # height with the observed aspect per glyph, limiting side-bearing bias.
        observed = ink_aspect * len(chars)
        return min(0.98, max(0.88, (0.90 + observed) / 2))
    cap = any(ch.isupper() or ch.isdigit() for ch in latin)
    ascent = any(ch in "bdfhijklt" for ch in latin)
    descent = any(ch in "gjpqy" for ch in latin)
    if descent and (cap or ascent):
        ratio = 0.88
    elif ascent or descent:
        ratio = 0.75
    else:
        ratio = 0.72 if cap else 0.53
    if len(latin) == len(chars):
        return ratio
    # Projection measures the union of glyphs. Even a minority of full-height
    # characters contributes both extremes, so weight the tallest script most.
    if descent or "Q" in latin:
        return 0.98
    return 0.94 - 0.25 * (0.94 - ratio) * len(latin) / len(chars)


def _ink_response(crop: Image.Image, ink_hex: str | None) -> tuple[Image.Image, int]:
    """Map RGB distance to 0..255 and count pixels inconsistent with a single ink."""
    width, height = crop.size
    pixels = crop.load()
    background = _border_median(crop)
    # Uniform boxes in older scans could have an empty hex triplet.
    if not ink_hex or ink_hex == "#":
        ink_hex = sample_ink_color(crop, background)
    ink = ImageColor.getrgb(ink_hex)[:3]
    contrast = math.dist(background, ink)
    normalizer = math.sqrt(3)
    values = bytearray()
    outliers = 0
    for y in range(height):
        for x in range(width):
            pixel = pixels[x, y]
            distance = math.dist(pixel, background)
            if contrast:
                # An antialiased stroke can be darker than the sampled mean.
                # Penalize deviation from the ink direction, not its intensity.
                deviation = math.dist(pixel, ink) - abs(distance - contrast)
                outliers += deviation > 0.30 * contrast
                distance *= contrast / (contrast + deviation)
            values.append(round(distance / normalizer))
    return Image.frombytes("L", crop.size, bytes(values)), outliers


def _otsu(histogram: list[int]) -> tuple[int, float]:
    """Return the last background intensity and the fraction of variance explained."""
    count = sum(histogram)
    mean = sum(i * n for i, n in enumerate(histogram)) / count
    total = sum(n * (i - mean) ** 2 for i, n in enumerate(histogram))
    threshold = weight = moment = 0
    best = 0.0
    for i, n in enumerate(histogram):
        weight += n
        moment += i * n
        if not weight or weight == count:
            continue
        between = count * (moment - weight * mean) ** 2 / (weight * (count - weight))
        if between > best:
            best, threshold = between, i
    return threshold, min(1.0, best / total) if total else 0.0


def measure_line_ink_metrics(
    image: Image.Image, scale: float, line: Line | dict, *, ink_hex: str | None = None,
) -> InkMetrics:
    """Measure one OCR box at image pixels per canvas pixel. Bottom is exclusive."""
    if isinstance(line, dict):
        line = Line.from_dict(line)
    left, top = max(0, math.floor(line.x * scale)), max(0, math.floor(line.y * scale))
    right = min(image.width, math.ceil((line.x + line.w) * scale))
    bottom = min(image.height, math.ceil((line.y + line.h) * scale))
    width, height = right - left, bottom - top
    if min(width, height) < 3 or scale <= 0:
        return InkMetrics(fallback_reason="empty or unusable line")

    crop = image.crop((left, top, right, bottom)).convert("RGB")
    response, outliers = _ink_response(crop, ink_hex)
    histogram = response.histogram()
    threshold, separation = _otsu(histogram)
    foreground = sum(histogram[threshold + 1:])
    fraction = foreground / (width * height)
    if response.getextrema()[1] < 30 or not foreground:
        return InkMetrics(fallback_reason="low contrast")
    if not 0.008 <= fraction <= 0.75:
        return InkMetrics(fallback_reason="abnormal ink coverage")
    if outliers > 0.12 * foreground:
        return InkMetrics(fallback_reason="inconsistent ink colors")

    mean_ink = sum(i * histogram[i] for i in range(threshold + 1, 256)) / foreground
    mean_bg = sum(i * histogram[i] for i in range(threshold + 1)) / (width * height - foreground)
    confidence = separation * min(1.0, (mean_ink - mean_bg) / 60)
    if confidence < 0.70 or mean_bg > 0.25 * mean_ink:
        return InkMetrics(confidence=min(0.49, confidence), fallback_reason="poor separation")

    mask = response.point(lambda v: int(v > threshold))
    raw = mask.tobytes()
    # Isolated speckles end a run in both axes, even on a perfectly bimodal background.
    runs = raw.count(b"\x01\x00") + mask.transpose(Image.Transpose.TRANSPOSE).tobytes().count(b"\x01\x00")
    if runs > 1.35 * foreground:
        return InkMetrics(fallback_reason="fragmented ink")
    rows = [raw.count(b"\x01", y * width, (y + 1) * width) for y in range(height)]
    minimum = max(2, round(width * 0.008))
    active = [y for y, n in enumerate(rows) if n >= minimum]
    if not active or active[-1] - active[0] < 3:
        return InkMetrics(fallback_reason="sparse projection")
    start, end = active[0], active[-1] + 1

    # Keep a thin terminal attached to the first or last substantial row.
    def connected(y: int, adjacent: int) -> bool:
        return rows[y] > 0 and any(raw[y * width + x] and raw[adjacent * width + x] for x in range(width))

    if start > 0 and connected(start - 1, start):
        start -= 1
    if end < height and connected(end, end - 1):
        end += 1
    x1, _, x2, _ = mask.crop((0, start, width, end)).getbbox()
    density = sum(rows[start:end]) / ((end - start) * (x2 - x1))
    if density > 0.75 or max(rows[0], rows[-1]) > 0.65 * width:
        return InkMetrics(fallback_reason="solid region or border")
    if min(rows[0], rows[-1]) > 0.28 * width:
        return InkMetrics(fallback_reason="contaminated edges")

    ratio = _glyph_ratio(line.text, (end - start) / (x2 - x1))
    if not ratio:
        return InkMetrics(fallback_reason="no measurable letters or digits")
    ink_height = (end - start) / scale
    return InkMetrics(
        font_size=round(2 * ink_height / ratio) / 2, ink_height=ink_height, ink_width=(x2 - x1) / scale,
        ink_top_canvas=(top + start) / scale, ink_bottom_canvas=(top + end) / scale,
        confidence=round(confidence, 3), glyph_ratio=ratio, reliable=True,
    )


def estimate_block_font_size(
    image: Image.Image, scale: float, lines: list[Line] | list[dict], *,
    ink_hex: str | None = None, family: str = DEFAULT_FAMILY,
    fallback_estimator: Callable[[list[Line]], float] | None = None,
) -> FontEstimate:
    """Reconcile median ink height with unpadded target advances on every line."""
    rows = [Line.from_dict(line) if isinstance(line, dict) else line for line in lines]
    metrics = [measure_line_ink_metrics(image, scale, line, ink_hex=ink_hex) for line in rows]
    reliable = [m for m in metrics if m.reliable]

    def fallback(reason: str) -> FontEstimate:
        estimator = fallback_estimator
        if estimator is None:
            from image_ocr import estimate_font_size as estimator
        return FontEstimate(estimator(rows) if rows else 0.0, "fallback", 0.0, reason)

    if len(reliable) * 2 <= len(rows):
        return fallback(next((m.fallback_reason for m in metrics if not m.reliable), "no lines"))
    size = round(statistics.median(m.font_size for m in reliable) * 2) / 2
    limit = size
    for line, metric in zip(rows, metrics):
        if not line.text.strip():
            continue
        width = measure_text(line.text, size=size, family=family, include_headroom=False)
        # Ink excludes side bearings. A small allowance matters for short labels.
        if metric.reliable and not 0.65 * metric.ink_width <= width <= 1.45 * metric.ink_width + 0.25 * size:
            return fallback("ink width mismatch")
        if width <= 0 or line.w < 0.78 * width:
            return fallback("line width mismatch")
        if width > line.w:
            # Target advances use quantized point sizes. Verify the nearest
            # upper half step before dropping it, especially on short lines.
            fit = math.ceil(2 * size * line.w / width) / 2
            if measure_text(line.text, size=fit, family=family, include_headroom=False) > line.w:
                fit -= 0.5
            limit = min(limit, fit)
    confidence = statistics.median(m.confidence for m in metrics)
    return FontEstimate(limit, "ink", round(confidence, 3))


def manual_font_size(block: dict) -> float | None:
    """Recognize explicit sizes and edits to the last automatically written value."""
    size = block.get("font_size")
    for key in ("manual_font_size", "font_size_override"):
        value = block.get(key)
        if value is True:
            return size
        if isinstance(value, (int, float)) and value > 0:
            return value
    if (block.get("font_size_locked") or block.get("font_size_source") == "manual"
            or block.get("auto_font_size", size) != size):
        return size
    return None


def _body_candidate(block: dict) -> bool:
    """Exclude display type, numeric indicators, and reviewed exceptions."""
    if (block.get("skip") or manual_font_size(block) is not None or not block.get("lines")
            or block.get("font_size_source") == "fallback" or block.get("font_size", 0) <= 0):
        return False
    if block.get("role", "body") not in {"body", "paragraph", "list", "list-item"}:
        return False
    if any(block.get(key) for key in ("emphasis", "highlight", "artistic", "outline", "stroke")):
        return False
    text = "".join(line["text"] for line in block["lines"])
    letters = sum(ch.isalpha() for ch in text)
    return letters >= 2 and letters >= sum(ch.isdigit() for ch in text)


def _peers(first: dict, other: dict, tolerance: float) -> bool:
    """Require matching typography, line scale and left alignment within a column."""
    for key in ("font_weight", "weight", "bold", "font_style", "font_family", "role"):
        if first.get(key) != other.get(key):
            return False
    if color_distance(first.get("color", "#000000"), other.get("color", "#000000")) >= 48:
        return False
    a, b = first["lines"][0], other["lines"][0]
    height = min(a["h"], b["h"])
    size = min(first["font_size"], other["font_size"])
    return (abs(a["x"] - b["x"]) <= 0.75 * height
            and abs(a["h"] - b["h"]) <= tolerance * height
            and abs(first["font_size"] - other["font_size"]) <= tolerance * size)


def _fits(block: dict, size: float, family: str) -> bool:
    """Allow one canvas pixel for quantization of the OCR box."""
    weight = block.get("font_weight", block.get("weight", "bold" if block.get("bold") else "normal"))
    return all(
        measure_text(line["text"], size=size, family=block.get("font_family", family),
                     weight=str(weight), include_headroom=False) <= line["w"] + 1
        for line in block["lines"]
    )


def cluster_block_font_sizes(
    blocks: list[dict] | list[Block], *, tolerance_ratio: float = 0.12, family: str = DEFAULT_FAMILY,
) -> list[dict] | list[Block]:
    """Return copies with local median sizes. Never change order or any line data."""
    result = [copy(block) for block in blocks]
    candidates = []
    for block in result:
        fields = block if isinstance(block, dict) else vars(block)
        rows = [line if isinstance(line, dict) else vars(line) for line in fields.get("lines", [])]
        data = {**fields, "lines": rows}
        if _body_candidate(data):
            candidates.append((fields, data))

    clusters = []
    for fields, data in sorted(candidates, key=lambda pair: pair[1]["lines"][0]["y"]):
        for cluster in clusters:
            last = cluster[-1][1]["lines"][-1]
            gap = data["lines"][0]["y"] - last["y"] - last["h"]
            if (-0.25 * last["h"] <= gap <= 3 * last["h"]
                    and all(_peers(peer, data, tolerance_ratio) for _, peer in cluster)):
                cluster.append((fields, data))
                break
        else:
            clusters.append([(fields, data)])

    for cluster in clusters:
        if len(cluster) < 2:
            continue
        size = round(statistics.median(data["font_size"] for _, data in cluster) * 2) / 2
        for fields, data in cluster:
            if size != data["font_size"] and _fits(data, size, family):
                fields["font_size"] = size
    return result
