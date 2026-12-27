#!/usr/bin/env python3
"""
PPT Master - Edit Native Objects

Query a flat round-trip workspace and conditionally replace literal SVG text.
The source presentation supplies read-only protection flags. Export remains
the responsibility of svg_to_pptx.py --roundtrip.

Usage:
    python3 scripts/edit_native_ops.py {query,inspect,apply} <workspace> [options]

Examples:
    python3 scripts/edit_native_ops.py query projects/report --contains Revenue
    python3 scripts/edit_native_ops.py inspect projects/report --page 2 --ref slide:42
    python3 scripts/edit_native_ops.py apply projects/report --ops-file edits.json --dry-run

Dependencies:
    Standard library and the local PPTX import, SVG and text measurement helpers.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import re
import sys
import zipfile
from dataclasses import dataclass, field
from pathlib import Path
from xml.etree import ElementTree as ET
from xml.sax.saxutils import escape

_SCRIPTS_DIR = Path(__file__).resolve().parent
if str(_SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(_SCRIPTS_DIR))

from console_encoding import configure_utf8_stdio  # noqa: E402
from pptx_workspace import (  # noqa: E402
    AUTHORING_SVG_FLAT_DIR,
    ROUNDTRIP_MANIFEST_PATH,
    ROUNDTRIP_PAGE_PLAN_PATH,
    SOURCE_PPTX_PATH,
)
from slide_roster import discover_slide_svgs  # noqa: E402
from svg_quality.xml_support import local_name  # noqa: E402
from svg_write_guard import SvgWriteConflict, guarded_svg_batch, reject_svg_symlinks  # noqa: E402
from svg_xml import (  # noqa: E402
    _OPEN_RE,
    is_svg_element,
    parse_expansion_svg,
    svg_element_spans,
)

_KINDS = ("text", "shape", "image", "chart", "table", "formula", "proxy")
_REF = "data-pptx-source-ref"
_OBJECT = "data-pptx-object"
_ROUNDTRIP = "data-pptx-roundtrip-object"
_NON_VISUAL = {"defs", "metadata", "desc", "title", "style", "clipPath", "mask", "symbol", "pattern", "marker"}
_FIELDS = {"page", "source_ref", "element_id", "operation", "expected", "value", "expected_matches", "source_sha256"}
_HINTS = {
    "non_slide_scope": "Select a slide-local object. Inherited or unknown scopes are protected.",
    "opaque_proxy": "Leave the native proxy and its preview intact. Select an editable text object.",
    "hidden_object": "Select a visible text object.",
    "locked_object": "Select an unlocked object or unlock it in the source presentation and reimport.",
    "no_editable_text": "Select a literal text carrier. Groups, native data and fields are protected.",
    "mixed_style_runs": "Use replace_text within one run or select a single run by id.",
    "multiple_paragraphs": "Keep the paragraph breaks or target one paragraph by id.",
    "cross_run_style_boundary": "Keep each match inside one run. Inspect the runs or edit the SVG directly.",
    "ambiguous_target": "Select a unique object within the page. Check duplicate refs and ids.",
}


class EditError(ValueError):
    """Report a stable refusal code to both API and CLI callers."""

    def __init__(self, code: str, message: str = "") -> None:
        self.code = code
        self.message = message or _HINTS[code]
        super().__init__(f"{code}: {self.message}")


@dataclass
class _Slide:
    path: Path
    index: int
    part: str
    proxies: set[str]


@dataclass
class _Page:
    slide: _Slide
    original: bytes
    digest: str
    root: ET.Element
    parents: dict[int, ET.Element]
    protections: dict[str, str]
    selectors: dict[tuple[str, str], list[ET.Element]]
    originals: dict[tuple[ET.Element, str], str] = field(default_factory=dict)


@dataclass
class _Run:
    node: ET.Element
    slot: str
    text: str
    style: dict[str, str]


@dataclass
class _Target:
    summary: dict
    lines: list[list[_Run]]
    breaks: list[str]
    text: str
    mixed: bool


def _roster(workspace: str | Path) -> list[_Slide]:
    """Use the exporter's source bindings, including copied and reordered pages."""
    path = Path(workspace).absolute()
    directory = path if path.name == AUTHORING_SVG_FLAT_DIR.name else path / AUTHORING_SVG_FLAT_DIR
    reject_svg_symlinks(directory)
    if "svg_output" in directory.parts or not directory.is_dir():
        raise EditError("invalid_workspace", "Select a --roundtrip project or its authoring-svg-flat/ directory.")
    directory = directory.resolve()
    project = directory.parent
    from authoring_roundtrip import AuthoringRoundtripError, _load_documents, _load_page_plan
    from svg_authoring_view import AUTHORING_MANIFEST_NAME

    for item in (directory / AUTHORING_MANIFEST_NAME, project / SOURCE_PPTX_PATH,
                 project / ROUNDTRIP_MANIFEST_PATH, project / ROUNDTRIP_PAGE_PLAN_PATH,
                 *discover_slide_svgs(directory)):
        reject_svg_symlinks(item)
    if not (project / SOURCE_PPTX_PATH).is_file():
        raise EditError("invalid_workspace", "Missing sources/source.pptx. Reimport with --roundtrip.")
    try:
        _, _, documents, _, manifest = _load_documents(project, directory)
        pages, _ = _load_page_plan(project, directory, documents)
    except AuthoringRoundtripError as exc:
        raise EditError("invalid_workspace", str(exc)) from exc
    parts = {row["index"]: row.get("sourcePart") for row in manifest["slides"]}
    result = []
    for page in pages:
        part = parts[page.source_slide]
        if not isinstance(part, str) or not part:
            raise EditError("invalid_workspace", "Missing source slide part. Reimport with --roundtrip.")
        refs = documents[page.source_svg_name].source_refs
        proxies = {ref for ref, record in refs.items() if record.representation == "source-proxy"}
        result.append(_Slide(directory / page.svg_name, page.output_index, part, proxies))
    return result


def _select(slides: list[_Slide], page: str | int) -> _Slide:
    if type(page) is not int and (not isinstance(page, str) or not page.strip()):
        raise EditError("bare_selector_rejected", "Specify a page filename or 1-based index.")
    for slide in slides:
        if str(page) in {slide.path.name, str(slide.index)}:
            return slide
    if isinstance(page, str) and not page.isdecimal():
        for slide in slides:
            if page == slide.path.stem:
                return slide
    raise EditError("target_not_found", f"Page {page!r} is absent from the output roster. Run query.")


def _source_protections(slide: _Slide, source: zipfile.ZipFile) -> dict[str, str]:
    """Check native locks and fields omitted from the compact projection."""
    from pptx_to_svg.emu_units import NS, ooxml_bool
    from pptx_to_svg.shape_walker import ShapeNode, walk_sp_tree

    protected = dict.fromkeys(slide.proxies, "opaque_proxy")

    def visit(shape: ShapeNode, inherited: str = "") -> None:
        reason = inherited
        if shape.hidden:
            reason = "hidden_object"
        # Restrict the search to this shape's nonvisual properties. A child
        # lock must never disable its siblings or a containing group.
        for lock in shape.xml.findall("./*/*/*"):
            if local_name(lock).endswith("Locks") and any(
                ooxml_bool(lock.get(key)) for key in ("noSelect", "noTextEdit")
            ):
                reason = "locked_object"
        if not reason and shape.xml.find("p:txBody/a:p/a:fld", NS) is not None:
            reason = "native_field"
        if not reason and shape.xml.find("p:txBody/a:p/{*}m", NS) is not None:
            reason = "native_formula"
        if reason:
            protected[f"slide:{shape.spid}"] = reason
        for child in shape.children:
            visit(child, reason)

    try:
        root = ET.fromstring(source.read(slide.part))
    except KeyError as exc:
        raise EditError("invalid_workspace", f"Missing native slide {slide.part}. Reimport the source.") from exc
    for shape in walk_sp_tree(root):
        visit(shape)
    return protected


def _marker(node: ET.Element) -> str:
    native = node.get(_ROUNDTRIP, "")
    kind = node.get(_OBJECT, "")
    if (node.get("data-pptx-source-proxy") or node.get("data-pptx-external-linked-image-proxy")
            or (native and native not in _KINDS and native not in {"group", "picture", "graphic-frame", "connector"})
            or native == "proxy"
            or kind in {"smartart", "ole", "proxy"} or kind.startswith("source-")):
        return "proxy"
    for key in ("data-pptx-replace-with", "data-pptx-semantic-object", _OBJECT, _ROUNDTRIP):
        if node.get(key) in {"chart", "table", "formula", "image"}:
            return node.get(key)
    if node.get("data-pptx-inline-formula") or node.get("data-pptx-formula"):
        return "formula"
    if (kind == "graphic-frame" or native == "graphic-frame" or node.get("data-pptx-replacement-status")
            or node.get("data-pptx-native-authority")):
        return "proxy"
    if kind == "picture" or native == "picture" or local_name(node) == "image":
        return "image"
    return ""


def _objects(root: ET.Element) -> list[ET.Element]:
    """Index semantic owners once, without exposing native fallback graphics."""
    objects = []

    def visit(node: ET.Element, owned: bool) -> None:
        tag = local_name(node)
        if tag in _NON_VISUAL or not is_svg_element(node, root=root):
            return
        marker = _marker(node)
        if node.get(_REF) or (node.get("id") and (not owned or marker)):
            objects.append(node)
            owned = node.get(_OBJECT) in {"shape", "connector"}
        if marker or tag in {"text", "tspan"}:
            return
        for child in node:
            visit(child, owned)

    for child in root:
        visit(child, False)
    return objects


def _load(slide: _Slide, source: zipfile.ZipFile) -> _Page:
    reject_svg_symlinks(slide.path)
    original = slide.path.read_bytes()
    root = parse_expansion_svg(original, preserve_markup=True)
    parents = {id(child): parent for parent in root.iter() for child in parent}
    selectors = {}
    for node in root.iter():
        for key in (_REF, "id"):
            if value := node.get(key):
                selectors.setdefault((key, value), []).append(node)
    return _Page(slide, original, hashlib.sha256(original).hexdigest(), root, parents,
                 _source_protections(slide, source), selectors)


def _chain(page: _Page, node: ET.Element) -> list[ET.Element]:
    result = [node]
    while (parent := page.parents.get(id(result[-1]))) is not None:
        result.append(parent)
    return result[::-1]


def _scope(chain: list[ET.Element]) -> str:
    scope = "unknown"
    for node in chain:
        for value in (node.get(_REF, "").partition(":")[0], node.get("data-pptx-shape-scope")):
            if value:
                if value != "slide":
                    return value if value in {"layout", "master"} else "unknown"
                scope = value
    return scope


def _bbox(chain: list[ET.Element]) -> list[float] | None:
    for node in reversed(chain[1:]):
        raw = node.get("data-pptx-frame") or node.get("data-pptx-bounds")
        values = re.split(r"[\s,]+", raw.strip()) if raw else [
            node.get(key, "") for key in ("x", "y", "width", "height")
        ]
        try:
            box = [float(v.removesuffix("px")) for v in values]
        except ValueError:
            continue
        if len(box) == 4 and all(math.isfinite(v) for v in box):
            return box
    return None


def _text_nodes(node: ET.Element) -> list[ET.Element]:
    """Never let selecting a group implicitly select its child objects."""
    if local_name(node) in {"text", "tspan"}:
        return [node]
    if node.get(_OBJECT) == "group" or local_name(node) not in {"g", "a"}:
        return []
    result = []
    for child in node:
        if child.get(_REF) or local_name(child) in _NON_VISUAL:
            continue
        if child.get("id") and node.get(_OBJECT) != "shape":
            continue
        if local_name(child) == "text":
            result.append(child)
        elif local_name(child) in {"a", "g"} and not _marker(child):
            result.extend(_text_nodes(child))
    if len(result) > 1 and node.get(_OBJECT) != "shape":
        return []
    return result


def _style(node: ET.Element, inherited: dict[str, str]) -> dict[str, str]:
    from svg_to_pptx.drawingml.utils import INHERITABLE_ATTRS, parse_inline_style

    attrs = {**node.attrib, **parse_inline_style(node.get("style"))}
    style = inherited.copy()
    for key in (*INHERITABLE_ATTRS, "baseline-shift", "opacity", "font-variant", "direction",
                "href", "{http://www.w3.org/1999/xlink}href", "data-pptx-source-href"):
        if key in attrs:
            style[key] = attrs[key]
    return style


def _lines(page: _Page, texts: list[ET.Element]) -> tuple[list[list[_Run]], list[str]]:
    """Retain the owning XML slot of every normalized run, including inline tails."""
    from svg_finalize.flatten_tspan import _is_new_line_tspan, normalized_break_kind
    from svg_to_pptx.drawingml.text_properties import normalize_project_text_segments, resolve_project_xml_space

    lines: list[list[_Run]] = []
    breaks: list[str] = []
    slots: list[_Run] = []
    segments: list[tuple[str, str]] = []

    def flush() -> None:
        runs = []
        for index, value in normalize_project_text_segments(segments):
            run = slots[index]
            run.text = value
            runs.append(run)
        if runs:
            lines.append(runs)
            breaks.append(kind)
        slots.clear()
        segments.clear()

    def visit(node: ET.Element, style: dict[str, str], space: str) -> None:
        nonlocal kind
        style = _style(node, style)
        space = resolve_project_xml_space(node, space)
        if node.text and not (node is text and rows and not node.text.strip()):
            slots.append(_Run(node, "text", node.text, style))
            segments.append((space, node.text))
        for child in node:
            if local_name(child) == "tspan" and node is text and (
                rows or _is_new_line_tspan(child) or child.get("data-paragraph-line-break") == "1"
            ):
                flush()
                kind = normalized_break_kind(child)
            if local_name(child) in {"tspan", "a"}:
                visit(child, style, space)
            if child.tail and not (node is text and rows and not child.tail.strip()):
                slots.append(_Run(child, "tail", child.tail, style))
                segments.append((space, child.tail))

    for text in texts:
        style, space = {}, "default"
        for ancestor in _chain(page, text)[:-1]:
            style = _style(ancestor, style)
            space = resolve_project_xml_space(ancestor, space)
        kind = "paragraph"
        rows = text.get("data-paragraph-line-height") or text.get("data-pptx-text-model") in {"lines", "paragraphs"}
        visit(text, style, space)
        flush()
    return lines, breaks


def _blocked(page: _Page, chain: list[ET.Element], texts: list[ET.Element], kind: str) -> str:
    from svg_quality.image_references import has_zero_opacity, is_hidden_element

    if _scope(chain) != "slide":
        return "non_slide_scope"
    owner = chain[-1]
    if not owner.get(_REF) and len(page.selectors.get(("id", owner.get("id")), [])) > 1:
        return "ambiguous_target"
    path = list(chain)
    for text in texts:
        path.extend(_chain(page, text)[len(chain):-1])
        path.extend(text.iter())
    for node in dict.fromkeys(path):
        if len(page.selectors.get((_REF, node.get(_REF)), [])) > 1:
            return "ambiguous_target"
        reason = page.protections.get(node.get(_REF))
        if reason:
            return reason
        marker = _marker(node)
        if marker == "proxy":
            return "opaque_proxy"
        if marker or local_name(node) in _NON_VISUAL:
            return "no_editable_text"
        if not is_svg_element(node, root=page.root):
            return "no_editable_text"
        if node.get("data-pptx-shape-scope", "slide") != "slide":
            return "non_slide_scope"
        if any(node.get(key, "").lower() in {"1", "true", "yes", "locked"} for key in (
            "locked", "data-locked", "data-pptx-locked", "data-pptx-lock", "data-pptx-shape-locked",
        )):
            return "locked_object"
        if (node.get("data-pptx-hidden", "").lower() in {"1", "true", "yes"}
                or node.get("data-pptx-shape-hidden", "").lower() in {"1", "true", "yes"}
                or node.get("hidden") is not None or is_hidden_element(node, page.parents)
                or has_zero_opacity(node, page.parents)):
            return "hidden_object"
    if kind != "text" or any(
        local_name(child) not in {"text", "a", "tspan"} or (child is not owner and child.get(_REF))
        for text in texts for child in text.iter()
    ):
        return "no_editable_text"
    return ""


def _compact(text: str) -> str:
    value = " ".join(text.split())
    return value if len(value) <= 80 else value[:79] + "…"


def _data_text(node: ET.Element, kind: str) -> tuple[str, str]:
    """Summarize the authoritative JSON and keep all cell text searchable."""
    from svg_to_pptx.native_objects.marker_common import _load_payload
    from svg_to_pptx.native_objects.table import _table_cell_text_parts

    try:
        data = _load_payload(node, kind)
        if kind == "table":
            rows = data.get("rows", [])
            if isinstance(rows, list) and rows and all(isinstance(row, list) for row in rows):
                values = [[" ".join(_table_cell_text_parts(cell)) for cell in row] for row in rows]
                first = values[0][0] if values[0] else ""
                label = f"[table {len(rows)}x{max(map(len, rows))}] {first}"
                return label, "\n".join("\t".join(row) for row in values)
        else:
            title = data.get("title", "")
            if isinstance(title, dict):
                title = title.get("text", "")
            return f"[chart {data.get('type', '')}] {title}", str(title)
    except (RuntimeError, ValueError, TypeError):
        # A malformed data marker is still a protected object, never ordinary SVG text.
        return f"[{kind}] invalid metadata", ""
    return f"[{kind}]", ""


def _project(page: _Page, node: ET.Element) -> _Target:
    chain = _chain(page, node)
    kind = _marker(node)
    texts = _text_nodes(node) if not kind or kind == "formula" else []
    if any(_marker(child) == "formula" for text in texts for child in text.iter()):
        kind = "formula"
    if not kind:
        kind = "text" if texts else "shape"
    lines, breaks = _lines(page, texts)
    runs = [run for line in lines for run in line]
    mixed = any(run.style != runs[0].style for run in runs)
    text = "\n".join("".join(run.text for run in line) for line in lines)
    label = text
    if kind in {"table", "chart"}:
        label, text = _data_text(node, kind)
    reason = _blocked(page, chain, texts, kind)
    if reason in {"native_field", "native_formula"}:
        if reason == "native_formula":
            kind = "formula"
        reason = "no_editable_text"
    if not reason and not runs:
        reason = "no_editable_text"
    summary = {
        "page": page.slide.path.name, "page_index": page.slide.index, "source_sha256": page.digest,
        "source_ref": node.get(_REF, ""), "element_id": node.get("id", ""),
        "kind": kind, "scope": _scope(chain), "editable": not reason, "edit_blocked_reason": reason,
        "text_preview": _compact(label), "bbox": _bbox(chain),
    }
    return _Target(summary, lines, breaks, text, mixed)


def _lookup(page: _Page, source_ref: str | None, element_id: str | None) -> ET.Element:
    key, value = (_REF, source_ref) if source_ref is not None else ("id", element_id)
    if (source_ref is not None and element_id is not None) or not isinstance(value, str) or not value.strip():
        raise EditError("bare_selector_rejected", "Specify exactly one non-empty source_ref or element_id.")
    hits = page.selectors.get((key, value), [])
    if not hits:
        raise EditError("target_not_found", f"No {key}={value!r} on {page.slide.path.name}. Run query.")
    if len(hits) != 1:
        raise EditError("ambiguous_target")
    return hits[0]


def query_objects(
    workspace_dir: str | Path, *, page: str | int | None = None, kind: str | None = None,
    contains: str | None = None, editable_only: bool = False,
) -> dict:
    """Return compact object records in output page and SVG document order."""
    slides = _roster(workspace_dir)
    if page is not None:
        slides = [_select(slides, page)]
    if kind is not None and kind not in _KINDS:
        raise EditError("invalid_kind", f"Choose a kind from {', '.join(_KINDS)}.")
    records = []
    total = 0
    with zipfile.ZipFile(slides[0].path.parent.parent / SOURCE_PPTX_PATH) as source:
        for slide in slides:
            current = _load(slide, source)
            for node in _objects(current.root):
                total += 1
                target = _project(current, node)
                row = target.summary
                if (kind and row["kind"] != kind) or (editable_only and not row["editable"]):
                    continue
                if contains and not any(contains.casefold() in value.casefold() for value in (
                    target.text, row["text_preview"], row["source_ref"], row["element_id"],
                )):
                    continue
                records.append(row)
    return {"objects": records, "matched": len(records), "total": total, "slides": len(slides)}


def _widths(target: _Target) -> list[float]:
    from svg_finalize.flatten_tspan import parse_first_number
    from text_measure import measure_text

    widths = []
    for line in target.lines:
        width = 0.0
        for run in line:
            style = run.style
            width += measure_text(
                run.text, size=parse_first_number(style.get("font-size")) or 16,
                family=style.get("font-family", "Calibri"), weight=style.get("font-weight", "normal"),
                letter_spacing=parse_first_number(style.get("letter-spacing")) or 0,
                include_headroom=False,
            )
        widths.append(round(width, 2))
    return widths


def _paragraphs(target: _Target) -> list[dict]:
    result = []
    for line, kind in zip(target.lines, target.breaks):
        if not result or kind == "paragraph":
            result.append({"text": "", "runs": []})
        else:
            result[-1]["text"] += "\n"
        for run in line:
            result[-1]["text"] += run.text
            result[-1]["runs"].append({
                "text": run.text, "style": run.style,
                "element_id": run.node.get("id", "") if run.slot == "text" else "",
            })
    return result


def inspect_object(
    workspace_dir: str | Path, page: str | int, *, source_ref: str | None = None,
    element_id: str | None = None,
) -> dict:
    """Describe one object, including its run boundaries and protected dependencies."""
    slide = _select(_roster(workspace_dir), page)
    with zipfile.ZipFile(slide.path.parent.parent / SOURCE_PPTX_PATH) as source:
        current = _load(slide, source)
    node = _lookup(current, source_ref, element_id)
    target = _project(current, node)
    row = target.summary
    operations = []
    risks = []
    if row["editable"]:
        operations.append("replace_text")
        if not target.mixed:
            operations.append("set_text")
    else:
        risks.append(row["edit_blocked_reason"])
    if target.mixed:
        risks.append("mixed_style_runs")
    if len(target.lines) > 1:
        risks.append("preserve_line_breaks")
    chain = _chain(current, node)
    related = [*chain[:-1], *node.iter()]
    for item in chain:
        protection = current.protections.get(item.get(_REF))
        if protection in {"native_formula", "native_field"}:
            risks.append(protection)
    if any(local_name(item) == "a" or item.get("data-pptx-shape-hyperlink") for item in related):
        risks.append("hyperlink")
    if any(local_name(item) in {"image", "use"} or any("url(#" in v for v in item.attrib.values())
           for item in related):
        risks.append("shared_resource_reference")
    if row["kind"] in {"table", "chart", "formula"}:
        risks.append("protected_native_data")
    markers = {key: value for key, value in node.attrib.items() if key.startswith("data-pptx-")
               and key not in {_REF, "data-pptx-json", "data-pptx-data"}}
    return {
        **row, "roundtrip_object": node.get(_ROUNDTRIP, ""), "native_markers": markers,
        "text": target.text, "paragraphs": _paragraphs(target),
        "editable_operations": operations, "risks": risks,
        "text_width": max(_widths(target), default=None),
        "container_width": row["bbox"][2] if row["bbox"] else None,
    }


def _change(page: _Page, run: _Run, value: str, *, expected: str | None = None) -> None:
    key = (run.node, run.slot)
    raw = getattr(*key)
    if expected is not None and raw.count(expected) == run.text.count(expected):
        value = raw.replace(expected, value)
    else:
        if expected is not None:
            value = run.text.replace(expected, value)
        if value == run.text:
            return
        # Surrounding spaces can belong to a targeted tspan even when its
        # standalone projection trims them. Preserve those separators.
        if raw != run.text:
            if not run.text.startswith(" "):
                value = raw[:len(raw) - len(raw.lstrip(" \t\r\n"))] + value
            if not run.text.endswith(" "):
                value += raw[len(raw.rstrip(" \t\r\n")):]
    page.originals.setdefault(key, raw)
    setattr(*key, value)


def _replace(page: _Page, target: _Target, expected: str | None, value: str, count: int) -> str:
    if not expected:
        raise EditError("invalid_expected", "replace_text requires a non-empty expected string.")
    actual = target.text.count(expected)
    if actual != count:
        raise EditError("expected_matches_mismatch", f"Expected {count} matches, found {actual}. Inspect the text.")
    # Match globally first. Counting separately in each run would miss a match
    # spanning a boundary when the same substring also occurs within one run.
    match = target.text.find(expected)
    offset = 0
    for line in target.lines:
        for run in line:
            end = offset + len(run.text)
            if 0 <= match < end:
                while 0 <= match < end:
                    if match < offset or match + len(expected) > end:
                        raise EditError("cross_run_style_boundary")
                    match = target.text.find(expected, match + len(expected))
                _change(page, run, value, expected=expected)
            offset = end
        offset += 1
    return target.text.replace(expected, value)


def _set(page: _Page, target: _Target, expected: str | None, value: str) -> str:
    if expected is not None and expected != target.text:
        raise EditError("expected_mismatch", "The complete text differs from expected. Inspect the current object.")
    if target.mixed:
        raise EditError("mixed_style_runs")
    values = value.split("\n")
    if len(values) != len(target.lines):
        raise EditError("multiple_paragraphs")
    for line, new in zip(target.lines, values):
        # Preserve identically styled slots and keep their old boundaries where possible.
        for run in line[:-1]:
            _change(page, run, new[:len(run.text)])
            new = new[len(run.text):]
        _change(page, line[-1], new)
    return value


def _simulate(page: _Page, op: dict) -> dict:
    if ("source_ref" in op) == ("element_id" in op):
        raise EditError("bare_selector_rejected", "Provide exactly one source_ref or element_id per page target.")
    node = _lookup(page, op.get("source_ref"), op.get("element_id"))
    if "source_sha256" in op and op["source_sha256"] != page.digest:
        raise EditError("stale_source_sha256", f"Reload {page.slide.path.name} before applying this operation.")
    operation = op.get("operation")
    if operation not in ("replace_text", "set_text") or op.keys() - _FIELDS:
        raise EditError("invalid_operation", "Use replace_text or set_text and remove unrecognized fields.")
    expected, value = op.get("expected"), op.get("value")
    if "expected" in op and not isinstance(expected, str):
        raise EditError("invalid_expected", "Specify expected as a string.")
    if not isinstance(value, str) or re.search(r"[\x00-\x09\x0b-\x1f\ud800-\udfff\ufffe\uffff]", value):
        raise EditError("invalid_value", "Specify value as valid XML text without control characters.")
    count = op.get("expected_matches", 1)
    if type(count) is not int or count < 1 or (operation == "set_text" and count != 1):
        raise EditError("invalid_expected_matches", "Use a positive integer, or 1 for set_text.")
    target = _project(page, node)
    row = target.summary
    if row["edit_blocked_reason"]:
        raise EditError(row["edit_blocked_reason"])
    before = _widths(target)
    if operation == "replace_text":
        intended = _replace(page, target, expected, value, count)
    else:
        intended = _set(page, target, expected, value)
    updated = _project(page, node)
    if updated.text != intended:
        raise EditError("text_normalization", "Whitespace or line breaks would change. Edit the SVG directly.")
    capacity = row["bbox"][2] if row["bbox"] else None
    warnings = []
    for old, new in zip(before, _widths(updated)):
        if new > old and (new > old * 1.5 or (capacity and new > capacity)):
            warnings.append("text_overflow_risk")
            break
    return {
        "page": row["page"], "source_ref": row["source_ref"], "element_id": row["element_id"],
        "operation": operation, "before": _compact(target.text), "after": _compact(updated.text),
        "warnings": warnings,
    }


def _payload(page: _Page) -> bytes:
    """Splice only changed character data. Verify against the in-memory simulation."""
    changed = {(node, slot): getattr(node, slot) for (node, slot), old in page.originals.items()
               if old != getattr(node, slot)}
    if not changed:
        return page.original
    nodes = {node for node, _ in changed}
    selected = [node for node in page.root.iter() if node in nodes]
    spans = svg_element_spans(page.original, page.root, selected, "Edited text runs")
    edits = []
    for (node, slot), value in changed.items():
        span = spans[node]
        start = span.end
        if slot == "text":
            opening = _OPEN_RE.match(page.original, span.start)
            if not opening:
                raise EditError("unsupported_markup", "Cannot isolate the text slot. Edit the SVG directly.")
            start = opening.end()
        end = page.original.index(b"<", start)
        edits.append((start, end, escape(value).encode("utf-8")))
    chunks = []
    offset = 0
    for start, end, new in sorted(edits):
        chunks.extend((page.original[offset:start], new))
        offset = end
    result = b"".join([*chunks, page.original[offset:]])
    parsed = parse_expansion_svg(result, preserve_markup=True)
    if ET.tostring(parsed) != ET.tostring(page.root):
        raise EditError("unsupported_markup", "Cannot preserve the XML around this text. Edit the SVG directly.")
    return result


def apply_operations(
    workspace_dir: str | Path, operations: dict | list[dict], *, dry_run: bool = False,
) -> dict:
    """Simulate in order against one snapshot per page, then publish one guarded batch."""
    batch = operations if isinstance(operations, list) else [operations]
    if not batch or not all(isinstance(op, dict) for op in batch):
        raise EditError("invalid_operations", "Supply an operation object or a non-empty array of objects.")
    slides = _roster(workspace_dir)
    pages: dict[Path, _Page] = {}
    results = []
    with zipfile.ZipFile(slides[0].path.parent.parent / SOURCE_PPTX_PATH) as source:
        for index, op in enumerate(batch):
            try:
                slide = _select(slides, op.get("page"))
                if slide.path not in pages:
                    pages[slide.path] = _load(slide, source)
                results.append(_simulate(pages[slide.path], op))
            except EditError as exc:
                raise EditError(exc.code, f"operations[{index}] {exc.message}") from exc
    plans = []
    for path, page in pages.items():
        payload = _payload(page)
        if payload != page.original:
            plans.append((path, page.original, payload))
    if plans and not dry_run:
        guarded_svg_batch(plans)
    return {
        "dry_run": dry_run, "changed_pages": [path.name for path, _, _ in plans],
        "operations": results, "warnings": sorted({code for item in results for code in item["warnings"]}),
    }


def _operation_fields(pairs: list[tuple[str, object]]) -> dict:
    operation = dict(pairs)
    if len(operation) != len(pairs):
        raise EditError("invalid_operation", "Remove duplicate JSON fields before applying edits.")
    return operation


def build_parser() -> argparse.ArgumentParser:
    """Build the CLI without opening a workspace or loading the conversion pipeline."""
    parser = argparse.ArgumentParser(description="Inspect or edit native slide text.", allow_abbrev=False)
    commands = parser.add_subparsers(dest="command", required=True)
    query = commands.add_parser("query", help="List matching objects.", allow_abbrev=False)
    inspect = commands.add_parser("inspect", help="Inspect one object and its runs.", allow_abbrev=False)
    apply = commands.add_parser("apply", help="Preflight and publish conditional text edits.", allow_abbrev=False)
    for command in (query, inspect, apply):
        command.add_argument("workspace_dir", type=Path, help="Round-trip project or authoring-svg-flat directory")
        command.add_argument("--json", action="store_true", help="Emit structured JSON")
    for command in (query, inspect):
        command.add_argument("--page", required=command is inspect, help="SVG name or 1-based output page")
    query.add_argument("--kind", choices=_KINDS)
    query.add_argument("--contains", help="Case-insensitive substring in text, id or ref")
    query.add_argument("--editable-only", action="store_true")
    query.add_argument("--compact", action="store_true", help="Print one line per object (default)")
    selector = inspect.add_mutually_exclusive_group(required=True)
    selector.add_argument("--ref", help="Exact source reference, e.g. slide:42")
    selector.add_argument("--id", help="Exact SVG element id")
    source = apply.add_mutually_exclusive_group(required=True)
    source.add_argument("--ops-file", type=Path, help="Read a JSON operation or array from a UTF-8 file")
    source.add_argument("--ops-json", help="Inline JSON operation or array")
    apply.add_argument("--dry-run", action="store_true", help="Simulate every edit without writing")
    return parser


def main(argv: list[str] | None = None) -> int:
    """Run one query, inspection or conditional edit batch."""
    configure_utf8_stdio()
    args = build_parser().parse_args(argv)
    try:
        if args.command == "query":
            result = query_objects(args.workspace_dir, page=args.page, kind=args.kind,
                                   contains=args.contains, editable_only=args.editable_only)
        elif args.command == "inspect":
            result = inspect_object(args.workspace_dir, args.page, source_ref=args.ref, element_id=args.id)
        else:
            raw = args.ops_file.read_text(encoding="utf-8") if args.ops_file else args.ops_json
            batch = json.loads(raw, object_pairs_hook=_operation_fields)
            result = apply_operations(args.workspace_dir, batch, dry_run=args.dry_run)
    except (ValueError, OSError, ET.ParseError, zipfile.BadZipFile, RuntimeError) as exc:
        code = exc.code if isinstance(exc, EditError) else "invalid_input"
        if isinstance(exc, SvgWriteConflict):
            code = "svg_write_conflict"
        message = exc.message if isinstance(exc, EditError) else str(exc)
        if args.json:
            print(json.dumps({"error": code, "message": message}, ensure_ascii=False))
        else:
            print(f"{code}: {message}", file=sys.stderr)
        return 1
    if args.command == "query" and not args.json:
        print("page  ref  kind  editable  text_preview")
        for row in result["objects"]:
            ref = row["source_ref"] or "#" + row["element_id"]
            editable = "yes" if row["editable"] else "no"
            print(f"{row['page']}  {ref}  {row['kind']}  {editable}  {row['text_preview']}".rstrip())
        print(f"total: {result['matched']} of {result['total']} objects / {result['slides']} slides")
    else:
        print(json.dumps(result, ensure_ascii=False, indent=None if args.json else 2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
