#!/usr/bin/env python3
"""
PPT Master - Deck Rhythm

Review the title sequence, visible content and spatial continuity of a slide
roster. Similar runs are observations for the author and never affect success.

Usage:
    python3 scripts/deck_rhythm.py PROJECT_OR_SVG_DIR [--preview-dir DIR] [--with-preview] [--json]

Examples:
    python3 scripts/deck_rhythm.py projects/demo --with-preview --json
    python3 scripts/deck_rhythm.py projects/demo/svg_output

Dependencies:
    Standard library and local SVG readers. Pillow is optional for PNG comparisons.
"""

from __future__ import annotations

import argparse
import json
import math
import re
import statistics
import sys
from collections import Counter, defaultdict
from dataclasses import dataclass
from pathlib import Path
from xml.etree import ElementTree as ET

_SCRIPTS_DIR = Path(__file__).resolve().parent
if str(_SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(_SCRIPTS_DIR))

from console_encoding import configure_utf8_stdio  # noqa: E402
from slide_roster import discover_slide_svgs  # noqa: E402


def build_parser() -> argparse.ArgumentParser:
    """Describe the read-only review inputs and output format."""
    parser = argparse.ArgumentParser(
        description="Review title flow and visual rhythm. Similarity is advisory.",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        allow_abbrev=False,
    )
    parser.add_argument("project_or_svg_dir", type=Path, help="Project or folder of slide SVGs.")
    parser.add_argument("--preview-dir", type=Path, help="Compare existing PNGs in this folder.")
    parser.add_argument(
        "--with-preview", action="store_true",
        help="Look for PNGs in validation/preview/png or .preview.",
    )
    parser.add_argument("--json", action="store_true", help="Print a single JSON report.")
    return parser


# Resolve help before loading SVG modules that initialize project logging.
if __name__ == "__main__" and {"-h", "--help"}.intersection(sys.argv[1:]):
    build_parser().parse_args()

from svg_quality import frame_density  # noqa: E402
from svg_quality.checker import SVGQualityChecker  # noqa: E402
from svg_quality.image_references import expanded_svg_tree  # noqa: E402
from svg_quality.xml_support import local_name  # noqa: E402
from svg_to_pptx.canvas_contract import CanvasContractError, parse_project_svg_root  # noqa: E402
from svg_to_pptx.drawingml.text_properties import (  # noqa: E402
    resolve_project_font_sizes,
    resolve_project_letter_spacings,
)
from svg_to_pptx.native_objects.inline_formula import INLINE_FORMULA_ATTR  # noqa: E402
from svg_to_pptx.semantic_markers import chrome_token_from_markers  # noqa: E402
from svg_xml import DIAGRAM_ATTR, MERMAID_ATTR  # noqa: E402

_Box = tuple[float, float, float, float]  # x, y, width, height
_GRID = (12, 8)
_CHANNELS = {"text": 0, "shape": 2}  # Media and other visuals share channel 1.
_DIAGRAM_ATTRS = {DIAGRAM_ATTR, DIAGRAM_ATTR + "-expanded", MERMAID_ATTR, MERMAID_ATTR + "-expanded"}
_SIMILARITY = 0.80
_NOTE = ("Review whether consecutive slides share an intentional structure "
         "or would benefit from visual variation.")
_TITLE_RE = re.compile(r"(?:^|[-_])(?:title|headline|heading|h1)(?:[-_0-9]|$)", re.I)
_ROLE_RE = re.compile(r"(?:^|[-_ ])(cover|section|chapter|closing|ending|封面|章节|封底)(?=$|[-_ 0-9])", re.I)
_ALIASES = {"ending": "closing", "chapter": "section", "封面": "cover", "章节": "section", "封底": "closing"}


@dataclass
class _Mark:
    kind: str
    box: _Box
    text: str = ""
    size: float = 0
    heading: bool = False
    chrome: bool = False


@dataclass
class _Page:
    slide: str
    role: str
    framing: dict
    marks: list[_Mark]
    carriers: Counter
    top: float = 0
    bottom: float = 0


def _canvas(root: ET.Element, name: str) -> _Box:
    """Use the export canvas without applying its release gates to loose SVGs."""
    if local_name(root) != "svg":
        raise ValueError(f"{name} has no SVG root. Supply a slide SVG.")
    try:
        return (0.0, 0.0, *parse_project_svg_root(root, context=name).pixel_dimensions)
    except CanvasContractError:
        box = frame_density._parse_bounds_attr(root.get("viewBox"))
        if box and all(map(math.isfinite, box)):
            return box
        width = frame_density._parse_float(root.get("width"))
        height = frame_density._parse_float(root.get("height"))
        if width and height and min(width, height) > 0 and math.isfinite(width + height):
            return 0.0, 0.0, width, height
        return 0.0, 0.0, 1280.0, 720.0


def _page_role(path: Path, root: ET.Element, framing: dict) -> str:
    role = framing["page_role"] or root.get("data-pptx-role", "").strip().lower()
    if not role:
        match = _ROLE_RE.search(path.stem)
        role = match[1].lower() if match else "content"
    return _ALIASES.get(role, role)


def _normalized(box: _Box, canvas: _Box) -> _Box | None:
    if not all(map(math.isfinite, box)):
        return None
    visible = frame_density._intersect_boxes(box, canvas)
    if not visible:
        return None
    x, y, w, h = visible
    left, top, width, height = canvas
    return (x - left) / width, (y - top) / height, w / width, h / height


def _text_frames(root: ET.Element, parents: dict, sizes: dict) -> dict[ET.Element, tuple[str, float]]:
    """Keep painted runs on the expanded copy so hidden glyphs cannot widen a frame."""
    frames = {}
    for node in root.iter():
        if local_name(node) != "text":
            continue
        size = 0.0
        for run in node.iter():
            if (local_name(run) not in {"text", "tspan", "a"}
                    or frame_density._is_hidden_or_non_visual(run, root, parents)
                    or not (frame_density._has_visible_fill(run, root, parents)
                            or frame_density._has_visible_stroke(run, root, parents))):
                run.text = None
                # A child's tail uses its parent's paint.
                for child in run:
                    child.tail = None
            elif (run.text or "").strip() or any((child.tail or "").strip() for child in run):
                size = max(size, sizes.get(id(run), 16))
        value = " ".join("".join(node.itertext()).split())
        if value:
            matrix = frame_density._safe_matrix(node, parents)
            frames[node] = value, size * math.hypot(matrix[2], matrix[3])
    return frames


def _geometry(node: ET.Element, kind: str, root: ET.Element, parents: dict, clips: dict,
              sizes: dict, spacings: dict) -> _Box | None:
    """Share the checker's text and native bounds and the framing reader's clipped shapes."""
    bounds = None
    if kind == "text":
        bounds = SVGQualityChecker._estimated_text_bounds(
            node, parents, sizes, spacings, include_headroom=False,
        )
    elif kind in {"chart", "table", "formula"}:
        bounds = SVGQualityChecker._native_panel_bounds(node, kind, parents)
    if bounds:
        x, y, right, bottom = bounds
        return x, y, right - x, bottom - y
    box, _ = frame_density._effective_box(node, root, parents, clips)
    if box and min(box[2:]) == 0:
        if not frame_density._has_visible_stroke(node, root, parents):
            return None
        stroke = frame_density._effective_attr(node, "stroke-width", parents, root)
        thickness = frame_density._parse_float(stroke) or 1.0
        x, y, w, h = box
        return x, y, w or thickness, h or thickness
    return box


def _read_page(path: Path) -> _Page:
    """Collect visible objects once, keeping native replacements atomic."""
    try:
        source = ET.fromstring(path.read_text(encoding="utf-8"))
    except (ET.ParseError, UnicodeError) as exc:
        raise ValueError(f"Repair the SVG XML in {path.name}: {exc}") from exc
    canvas = _canvas(source, path.name)
    root, parents = expanded_svg_tree(source)
    framing = frame_density.analyze_page_framing(root, parents, canvas)
    page = _Page(path.name, _page_role(path, root, framing), framing, [], Counter())
    clips = frame_density._clip_map(root, parents)
    sizes = {}
    try:
        sizes = resolve_project_font_sizes(root)
        spacings = resolve_project_letter_spacings(root, sizes)
    except ValueError:
        spacings = dict.fromkeys(sizes, 0.0)
    text = _text_frames(root, parents, sizes)

    for node in root.iter():
        if node is root or frame_density._is_hidden_or_non_visual(node, root, parents, canvas):
            continue
        tag = local_name(node)
        role = frame_density._effective_attr(node, "data-pptx-role", parents, root)
        if role == "background":
            continue
        native = SVGQualityChecker._carrier_native_replacement_kind(node)
        if frame_density._in_native_object_subtree(parents[id(node)], root, parents):
            continue
        if native in {"chart", "table", "formula"}:
            kind = native
        elif native:
            continue
        elif INLINE_FORMULA_ATTR in node.attrib and tag == "tspan" and node.text:
            page.carriers["formulas"] += 1
            continue
        elif tag == "g":
            if not _DIAGRAM_ATTRS.isdisjoint(node.attrib):
                page.carriers["diagrams"] += 1
            continue
        elif tag == "text" and node in text:
            kind = "text"
        elif tag in {"image", "use"}:
            kind = tag
        elif tag in {"rect", "circle", "ellipse", "polygon", "path", "line", "polyline"}:
            if not (frame_density._has_visible_stroke(node, root, parents)
                    or tag != "line" and frame_density._has_visible_fill(node, root, parents)):
                continue
            kind = "shape" if tag in {"rect", "line"} else "visual"
        else:
            continue

        raw = _geometry(node, kind, root, parents, clips, sizes, spacings)
        box = _normalized(raw, canvas) if raw else None
        if raw and not box:
            continue
        if native:
            page.carriers[kind + "s"] += 1
        if not box or (tag == "rect" and min(box[2:]) >= 0.95):
            continue
        placeholder = frame_density._effective_attr(node, "data-pptx-placeholder", parents, root)
        mark = _Mark(kind, box, chrome=bool(chrome_token_from_markers(role, placeholder)))
        if kind == "text":
            mark.text, size = text[node]
            mark.size = size / canvas[3]
            mark.heading = placeholder == "title" or role == "title"
            current = node
            while current is not None and not mark.heading:
                mark.heading = bool(_TITLE_RE.search(current.get("id", "")))
                current = parents.get(id(current))
        elif native:
            mark.text = "".join(text[child][0] for child in node.iter() if child in text)
        page.marks.append(mark)
    return page


def _band(mark: _Mark) -> str:
    _, y, _, h = mark.box
    if h <= 0.15:
        if y + h / 2 <= 0.14:
            return "top"
        if y + h / 2 >= 0.88:
            return "bottom"
    return ""


def _aligned(a: _Mark, b: _Mark) -> bool:
    x, y, w, h = a.box
    bx, by, bw, bh = b.box
    # Running labels can change length while keeping a left or right anchor.
    if a.kind == "text":
        return (min(abs(x - bx), abs(x + w - bx - bw)) <= 0.02
                and abs(y - by) <= 0.016 and abs(h - bh) <= 0.012
                and abs(w - bw) <= max(0.08, 0.5 * max(w, bw)))
    return max(abs(x - bx), abs(y - by), abs(w - bw), abs(h - bh)) <= 0.02


def _running_chrome(pages: list[_Page]) -> dict:
    """Count distinct supporting slides, then flag only the matching edge objects."""
    content = [page for page in pages if page.role == "content"]
    minimum = max(2, math.ceil(len(content) / 2))
    candidates = defaultdict(list)
    for page in content:
        for mark in page.marks:
            if band := _band(mark):
                candidates[band, mark.kind].append((page.slide, mark))
    summary = {"top": 0.0, "bottom": 0.0, "top_pages": 0, "bottom_pages": 0}
    for page in pages:
        for mark in page.marks:
            band = _band(mark)
            if not band:
                continue
            matches = {name for name, other in candidates[band, mark.kind] if _aligned(mark, other)}
            if len(matches) < minimum:
                continue
            mark.chrome = True
            _, y, _, h = mark.box
            if band == "top":
                page.top = max(page.top, y + h)
            else:
                page.bottom = max(page.bottom, 1 - y)
        for band, extent in (("top", page.top), ("bottom", page.bottom)):
            summary[band] = max(summary[band], round(extent, 4))
            summary[band + "_pages"] += int(extent > 0)
    return summary


def _title(page: _Page) -> _Mark | None:
    """Retain headlines in a recurring title band, omitting running labels and folios."""
    choices = [
        m for m in page.marks if m.kind == "text" and m.text
        and (m.heading or not m.chrome or (_band(m) == "top" and (m.size >= 0.032 or len(page.marks) == 1)))
        and any(c.isalpha() for c in m.text)
    ]

    def rank(mark: _Mark) -> tuple:
        top = mark.box[1]
        headline = page.role != "content" or top + mark.box[3] / 2 <= 0.25
        return mark.heading, headline, mark.size, -top

    return max(choices, key=rank, default=None)


def _carriers(page: _Page, body: list[_Mark]) -> tuple[dict, str]:
    counts = Counter(m.kind for m in body)
    carriers = {
        "charts": page.carriers["charts"],
        "tables": page.carriers["tables"],
        "formulas": page.carriers["formulas"],
        "images": counts["image"],
        "diagrams": page.carriers["diagrams"],
        "non_rect_visuals": int(page.framing["non_rect_visual"]),
        "prose_blocks": counts["text"],
    }
    kinds = [kind for kind in ("chart", "table", "image", "diagram", "formula")
             if carriers[kind + "s"]]
    if len(kinds) == 1:
        return carriers, kinds[0]
    if kinds:
        return carriers, "mixed"
    if counts["visual"] > counts["text"] or counts["use"] and not counts["text"]:
        return carriers, "diagram"
    return carriers, "prose" if counts["text"] else "mixed"


def _groups(boxes: list[_Box], axis: int) -> int:
    """Count occupied strips separated by open space on one axis."""
    end, groups = -1.0, 0
    for box in sorted(boxes, key=lambda b: b[axis]):
        if box[axis] > end + 0.015:
            groups += 1
        end = max(end, box[axis] + box[axis + 2])
    return groups


def _layout(body: list[_Mark], title: _Mark | None, carriers: dict) -> str:
    if any(m.kind == "image" and m.box[2] >= 0.90 and m.box[3] >= 0.70 for m in body):
        return "full-bleed"
    if carriers["charts"] or carriers["tables"]:
        return "data-led"
    boxes = [m.box for m in body if m is not title and min(m.box[2:]) > 0.01]
    if not boxes:
        return "title-only" if title else "empty"
    # A title inferred from a row of peers still occupies its own column.
    if title and not title.chrome and not title.heading and any(
        abs(y - title.box[1]) <= 0.02 for _, y, _, _ in boxes
    ):
        boxes.append(title.box)
    columns = _groups(boxes, 0)
    if columns >= 2:
        tiles = [box for box in boxes if min(box[2:]) >= 0.10]
        if len(tiles) >= 4 and _groups(tiles, 0) >= 2 and _groups(tiles, 1) >= 2:
            return "grid"
        return "split-2col" if columns == 2 else "multi-col"
    return "single-column"


def _body_signature(body: list[_Mark]) -> tuple[list[float], dict]:
    """Integrate exact box-cell intersections on three planes and a shared occupancy plane."""
    cols, rows = _GRID
    planes = [[0.0] * (cols * rows) for _ in range(3)]
    mass = cx = cy = 0.0
    top, bottom = 1.0, 0.0
    for mark in body:
        x, y, w, h = mark.box
        area = w * h
        mass += area
        cx += (x + w / 2) * area
        cy += (y + h / 2) * area
        top, bottom = min(top, y), max(bottom, y + h)
        plane = planes[_CHANNELS.get(mark.kind, 1)]
        left, right = x * cols, (x + w) * cols
        start, end = y * rows, (y + h) * rows
        for row in range(int(start), min(rows, math.ceil(end))):
            overlap = min(row + 1, end) - max(row, start)
            for col in range(int(left), min(cols, math.ceil(right))):
                plane[row * cols + col] += overlap * (min(col + 1, right) - max(col, left))
    # Keep the carrier distinction stronger than the plain footprint.
    signature = [value for plane in planes for value in plane]
    signature.extend(0.6 * sum(cell) for cell in zip(*planes))
    return signature, {
        "body_centroid": [round(cx / mass, 4), round(cy / mass, 4)] if mass else None,
        "body_vertical_span": round(max(0.0, bottom - top), 4),
    }


def _profile(index: int, page: _Page) -> tuple[dict, list[float]]:
    title = _title(page)
    body = [mark for mark in page.marks if not mark.chrome]
    carriers, primary = _carriers(page, body)
    signature, metrics = _body_signature(body)
    return {
        "index": index,
        "slide": page.slide,
        "role": page.role,
        "title": title.text if title else Path(page.slide).stem,
        "visible_chars": sum(len("".join(m.text.split())) for m in page.marks
                             if not m.chrome or m is title),
        "carriers": carriers,
        "primary_carrier": primary,
        "framing": page.framing,
        "layout_pattern": _layout(body, title, carriers),
        **metrics,
    }, signature


def _cosine(a: list[float], b: list[float]) -> float:
    denominator = math.sqrt(sum(x * x for x in a) * sum(y * y for y in b))
    if not denominator:
        return 0.0  # Two empty bodies provide no evidence of a shared layout.
    return min(1.0, max(0.0, sum(x * y for x, y in zip(a, b)) / denominator))


def _preview_edges(path: Path, page: _Page) -> list[float] | None:
    """Measure an existing preview once. Ignore flat, unreadable or missing images."""
    try:
        from PIL import Image, ImageFilter
    except ImportError:
        return None
    try:
        with Image.open(path, formats=["PNG"]) as image:
            width, height = image.size
            top = math.ceil(page.top * height)
            bottom = height - math.ceil(page.bottom * height)
            if width < 3 or bottom - top < 3:
                return None
            gray = image.crop((0, top, width, bottom)).convert("L")
            # FIND_EDGES copies the outer pixels unchanged. Drop that artificial border.
            edges = gray.filter(ImageFilter.FIND_EDGES).crop((1, 1, width - 1, gray.height - 1))
            resampling = getattr(Image, "Resampling", Image)
            samples = edges.resize((32, 18), resampling.BILINEAR).tobytes()
    except (OSError, ValueError, Image.DecompressionBombError):
        return None
    mean = statistics.fmean(samples)
    return [value - mean for value in samples] if min(samples) != max(samples) else None


def _preview_roster(folder: Path, slides: list[Path]) -> list[Path]:
    """Choose one naming scheme for the directory so a missing PNG cannot shift the roster."""
    numbered = [folder / f"slide-{i:02d}.png" for i in range(1, len(slides) + 1)]
    named = [folder / slide.with_suffix(".png").name for slide in slides]
    # The PPTX renderer numbers by position. SVG previews preserve the source filename.
    if folder.name == "png" and folder.parent.name == "preview":
        return numbered if any(p.is_file() for p in numbered) else named
    return named if any(p.is_file() for p in named) else numbered


def _similar_runs(slides: list[dict], transitions: list[dict]) -> list[dict]:
    """Group contiguous content pairs without crossing a narrative anchor."""
    runs = []
    start = 0
    for i, slide in enumerate(slides):
        if (i < len(transitions) and slide["role"] == slides[i + 1]["role"] == "content"
                and transitions[i]["similarity"] >= _SIMILARITY):
            continue
        if start < i:
            segment = slides[start:i + 1]
            scores = [pair["similarity"] for pair in transitions[start:i]]
            runs.append({
                "slides": [s["slide"] for s in segment],
                "indices": [s["index"] for s in segment],
                "length": len(segment),
                "mean_similarity": round(statistics.fmean(scores), 4),
                "note": _NOTE,
            })
        start = i + 1
    return runs


def analyze_deck_rhythm(
    project_or_svg_dir: str | Path, *, preview_dir: str | Path | None = None,
    with_preview: bool = False,
) -> dict:
    """Return an advisory report. Band heights and body coordinates are canvas fractions."""
    directory = Path(project_or_svg_dir)
    if not directory.is_dir():
        raise ValueError(f"Choose an existing project or SVG directory: {directory}")
    if (directory / "svg_output").is_dir():
        directory = directory / "svg_output"
    paths = discover_slide_svgs(directory)
    if not paths:
        raise ValueError(f"No SVG slides in {directory}. Supply a folder containing slide SVGs.")
    project = directory.parent if directory.name == "svg_output" else directory
    folders = []
    if preview_dir is not None:
        folders = [Path(preview_dir)]
    elif with_preview:
        folders = [project / "validation/preview/png", project / ".preview"]
    previews = [_preview_roster(folder, paths) for folder in folders if folder.is_dir()]

    pages = [_read_page(path) for path in paths]
    chrome = _running_chrome(pages)
    slides, transitions = [], []
    previous, previous_edges = [], None
    for index, page in enumerate(pages, 1):
        slide, signature = _profile(index, page)
        slides.append(slide)
        edges = None
        for roster in previews:
            path = roster[index - 1]
            if path.is_file():
                edges = _preview_edges(path, page)
                if edges is not None:
                    break
        if index > 1:
            svg = _cosine(previous, signature)
            edge = _cosine(previous_edges, edges) if previous_edges and edges else None
            similarity = svg if edge is None else 0.6 * svg + 0.4 * edge
            transitions.append({
                "from_index": index - 1,
                "to_index": index,
                "svg_similarity": round(svg, 4),
                "preview_edge_similarity": round(edge, 4) if edge is not None else None,
                "similarity": round(similarity, 4),
            })
        previous, previous_edges = signature, edges

    runs = _similar_runs(slides, transitions)
    chars = [s["visible_chars"] for s in slides]
    framing = frame_density.summarize_deck_framing([
        (p.slide, {**p.framing, "page_role": p.role}) for p in pages
    ])
    return {
        "summary": {
            "slide_count": len(slides),
            "content_slides": sum(p.role == "content" for p in pages),
            "chars_min": min(chars),
            "chars_median": statistics.median(chars),
            "chars_max": max(chars),
            "similar_run_count": len(runs),
            "longest_similar_run": max((run["length"] for run in runs), default=0),
            "preview_compared_pairs": sum(p["preview_edge_similarity"] is not None for p in transitions),
            "chrome_excluded": chrome,
            "framing": framing,
        },
        "title_arc": [{key: s[key] for key in ("index", "slide", "role", "title")} for s in slides],
        "slides": slides,
        "transitions": transitions,
        "similar_runs": runs,
    }


def _print_report(report: dict) -> None:
    print("Title Arc")
    for slide in report["title_arc"]:
        print(f'{slide["index"]:>3}  {slide["role"]:<8}  {slide["title"]}')
    print("\nPer-Slide Rhythm")
    print("  #  Role      Layout          Chars  Carrier   Stroked  Sim. to prev")
    for i, slide in enumerate(report["slides"]):
        score = f'{report["transitions"][i - 1]["similarity"]:.4f}' if i else "-"
        print(f'{i + 1:>3}  {slide["role"]:<8}  {slide["layout_pattern"]:<14}  '
              f'{slide["visible_chars"]:>5}  {slide["primary_carrier"]:<8}  '
              f'{slide["framing"]["stroked_panels"]:>7}  {score:>6}')
    print("\nAdvisory Similar Runs")
    for run in report["similar_runs"]:
        print(f'  {run["indices"][0]}–{run["indices"][-1]}  mean {run["mean_similarity"]:.2f}')
    print(f"  {_NOTE}" if report["similar_runs"] else "  None")
    summary = report["summary"]
    framing = summary["framing"]
    chrome = summary["chrome_excluded"]
    print(f'Framing  {framing["stroked_panels"]} stroked panels, '
          f'{framing["enclosed_text_pct"]}% enclosed text, '
          f'{framing["shared_top_header_pages"]} aligned headers, '
          f'{framing["non_rect_visual_pages"]} pages with non-rectangular visuals')
    print(f'Chrome excluded  top {chrome["top"]:.1%}, bottom {chrome["bottom"]:.1%}  '
          f'|  PNG pairs {summary["preview_compared_pairs"]}')


def main(argv: list[str] | None = None) -> int:
    """Print the report or return an input error."""
    configure_utf8_stdio()
    args = build_parser().parse_args(argv)
    try:
        report = analyze_deck_rhythm(
            args.project_or_svg_dir, preview_dir=args.preview_dir, with_preview=args.with_preview,
        )
    except (OSError, ValueError) as exc:
        print(f"deck_rhythm: {exc}", file=sys.stderr)
        return 1
    if args.json:
        print(json.dumps(report, ensure_ascii=False, indent=2))
    else:
        _print_report(report)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
