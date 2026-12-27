#!/usr/bin/env python3
"""PPT Master - Edit Native Object Tests

Exercise object discovery, guarded text edits and a native PPTX round trip.

Usage:
    python3 -m unittest tests.test_edit_native_ops

Examples:
    Run this module from the scripts directory.

Dependencies:
    Standard library, python-pptx and the local import and export pipeline.
"""

from __future__ import annotations

import hashlib
import io
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
import zipfile
from contextlib import redirect_stderr, redirect_stdout
from copy import deepcopy
from pathlib import Path
from unittest.mock import patch
from xml.etree import ElementTree as ET

from pptx import Presentation
from pptx.chart.data import CategoryChartData
from pptx.dml.color import RGBColor
from pptx.enum.chart import XL_CHART_TYPE
from pptx.oxml import parse_xml
from pptx.oxml.ns import nsdecls
from pptx.util import Inches, Pt

import edit_native_ops as ops
from pptx_animations import create_sequence_timing_xml

_SCRIPTS = Path(__file__).resolve().parents[1]
_EDIT = {"page": 1, "source_ref": "slide:2", "operation": "replace_text", "expected": "28.4", "value": "32.6"}
_SET = {"page": 2, "element_id": "shape-2", "operation": "set_text", "value": "New"}


def _make_deck(path: Path) -> None:
    deck = Presentation()
    first = deck.slides.add_slide(deck.slide_layouts[6])
    second = deck.slides.add_slide(deck.slide_layouts[6])

    def box(shapes, top: float, text: str):
        shape = shapes.add_textbox(Inches(1), Inches(top), Inches(6), Inches(0.7))
        shape.text = text
        return shape

    title = box(first.shapes, 0.4, "Revenue ")
    paragraph = title.text_frame.paragraphs[0]
    amount = paragraph.add_run()
    amount.text = "28.4"
    amount.font.bold = True
    amount.font.size = Pt(24)
    amount.font.color.rgb = RGBColor.from_string("0033BB")
    amount.hyperlink.address = "https://example.org/"
    paragraph.add_run().text = "%"
    box(first.shapes, 1.3, "First line\nSecond line")
    group = first.shapes.add_group_shape()
    box(group.shapes, 2.2, "Group label")
    box(group.shapes, 3, "Peer")
    table = first.shapes.add_table(2, 3, Inches(1), Inches(3.9), Inches(5), Inches(1)).table
    table.cell(0, 0).text = "Sales"
    table.cell(1, 1).text = "Other cell"
    lock = box(first.shapes, 5.1, "Locked")
    lock._element.nvSpPr.cNvSpPr.append(parse_xml(f'<a:spLocks {nsdecls("a")} noTextEdit="1"/>'))
    footer = deepcopy(lock._element)
    footer.nvSpPr.cNvPr.set("id", "81")
    footer.txBody.p_lst[0].r_lst[0].t.text = "Master footer"
    footer.spPr.xfrm.off.set("y", str(Inches(6.1)))
    deck.slide_master.shapes._spTree.append(footer)
    timing = create_sequence_timing_xml([(title.shape_id, 0, "entrance_fade")])
    first._element.append(parse_xml(f'<root {nsdecls("p", "a", "r")}>{timing}</root>')[0])

    box(second.shapes, 0.5, "One and One")
    data = CategoryChartData()
    data.categories = ["North", "South"]
    data.add_series("Units", [3, 8])
    chart = second.shapes.add_chart(
        XL_CHART_TYPE.COLUMN_CLUSTERED, Inches(1), Inches(2), Inches(5), Inches(3), data,
    ).chart
    chart.has_title = True
    chart.chart_title.text_frame.text = "By region"
    # Some python-pptx releases use signed constants for unsigned chart axis ids.
    for axis in chart._chartSpace.xpath(".//c:axId | .//c:crossAx"):
        axis.set("val", str(abs(int(axis.get("val")))))
    number = box(second.shapes, 5.2, "")
    number.text_frame.paragraphs[0]._p.append(parse_xml(
        f'<a:fld {nsdecls("a")} type="slidenum" id="{{20230311-0000-0000-0000-000000000001}}">'
        '<a:t>2</a:t></a:fld>'
    ))
    deck.save(path)


def _cli(script: str, *args: object, cwd: Path) -> subprocess.CompletedProcess:
    return subprocess.run(
        [sys.executable, str(_SCRIPTS / script), *map(str, args)], cwd=cwd,
        capture_output=True, encoding="utf-8", check=False,
    )


def _snapshot(root: Path) -> dict:
    return {item.relative_to(root): (item.read_bytes(), item.stat().st_mtime_ns)
            for item in root.rglob("*") if item.is_file()}


class EditNativeOpsTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        tmp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(tmp.cleanup)
        root = Path(tmp.name)
        cls.template = root / "import"
        source = root / "report.pptx"
        _make_deck(source)
        result = _cli("pptx_to_svg.py", source, "-o", cls.template, "--inheritance-mode", "both",
                      "--roundtrip", cwd=root)
        if result.returncode:
            raise AssertionError(result.stdout + result.stderr)

    def setUp(self) -> None:
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.project = self.root / "project"
        shutil.copytree(self.template, self.project)
        self.flat = self.project / "authoring-svg-flat"
        self.first = self.flat / "slide_01.svg"
        self.second = self.flat / "slide_02.svg"

    def _run(self, *args: object, script: str = "edit_native_ops.py") -> str:
        result = _cli(script, *args, cwd=self.root)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        return result.stdout

    def _add(self, xml: str) -> None:
        svg = self.first.read_text(encoding="utf-8")
        self.first.write_text(svg.replace("</svg>", xml + "</svg>"), encoding="utf-8")

    def _reject(self, code: str, batch: dict | list[dict]) -> None:
        before = _snapshot(self.project)
        with self.assertRaises(ops.EditError) as error:
            ops.apply_operations(self.project, batch)
        self.assertEqual(error.exception.code, code, str(error.exception))
        self.assertEqual(before, _snapshot(self.project))

    def test_native_cli_roundtrip_preserves_runs_identity_and_passthrough(self) -> None:
        before = _snapshot(self.project)
        compact = self._run("query", self.project, "--compact")
        listing = json.loads(self._run("query", self.flat, "--json"))
        self.assertEqual(listing["slides"], 2)
        self.assertEqual(len(compact.splitlines()), listing["total"] + 2)
        self.assertIn(f"total: {listing['total']} of {listing['total']} objects / 2 slides", compact)
        self.assertLess(len(compact.encode()), (self.first.stat().st_size + self.second.stat().st_size) // 5)
        self.assertIn("slide_01.svg  slide:2  text  yes  Revenue 28.4%", compact)
        self.assertIn("[table 2x3] Sales", compact)
        self.assertIn("[chart column] By region", compact)
        self.assertNotIn("metadata", compact)
        rows = {(row["page_index"], row["source_ref"]): row for row in listing["objects"]}
        self.assertEqual(len(rows), listing["total"])
        self.assertEqual(rows[1, "master:81"]["edit_blocked_reason"], "non_slide_scope")
        self.assertEqual(rows[1, "slide:4"]["kind"], "shape")
        self.assertFalse(rows[1, "slide:4"]["editable"])
        self.assertEqual(rows[1, "slide:5"]["text_preview"], "Group label")
        self.assertEqual(rows[1, "slide:8"]["edit_blocked_reason"], "locked_object")
        self.assertFalse(rows[2, "slide:3"]["editable"])

        info = json.loads(self._run("inspect", self.project, "--page", "1", "--id", "shape-2", "--json"))
        self.assertEqual(info["editable_operations"], ["replace_text"])
        self.assertEqual(info["source_sha256"], hashlib.sha256(self.first.read_bytes()).hexdigest())
        self.assertEqual(info["text"], "Revenue 28.4%")
        self.assertIn("hyperlink", info["risks"])
        self.assertIn("mixed_style_runs", info["risks"])
        self.assertTrue(0 < info["text_width"] < info["container_width"])
        runs = info["paragraphs"][0]["runs"]
        self.assertEqual([r["text"] for r in runs], ["Revenue ", "28.4", "%"])
        self.assertEqual(runs[1]["style"]["fill"], "#0033BB")
        self.assertEqual(runs[1]["style"]["font-weight"], "bold")

        operation = {**_EDIT, "page": self.first.name, "source_sha256": info["source_sha256"]}
        preview = json.loads(self._run("apply", self.flat, "--ops-json", json.dumps(operation),
                                       "--dry-run", "--json"))
        self.assertTrue(preview["dry_run"])
        self.assertEqual(preview["operations"][0]["before"], "Revenue 28.4%")
        self.assertEqual(preview["operations"][0]["after"], "Revenue 32.6%")
        self.assertEqual(_snapshot(self.project), before)
        path = self.root / "edits.json"
        path.write_text(json.dumps([operation]), encoding="utf-8")
        result = json.loads(self._run("apply", self.project, "--ops-file", path, "--json"))
        self.assertEqual(result["changed_pages"], [self.first.name])
        after = _snapshot(self.project)
        key = self.first.relative_to(self.project)
        self.assertEqual(after.pop(key)[0], before.pop(key)[0].replace(b"28.4", b"32.6", 1))
        self.assertEqual(after, before)
        self.assertFalse((self.project / "svg_output").exists())

        output = self.root / "result.pptx"
        report = self._run(self.project, "--roundtrip", "-o", output, script="svg_to_pptx.py")
        self.assertIn("output_pages=2 passthrough=1 cloned_passthrough=0 patched=0 rebuilt=1", report)
        shape = next(s for s in Presentation(output).slides[0].shapes if s.shape_id == 2)
        self.assertEqual(shape.text, "Revenue 32.6%")
        amount = shape.text_frame.paragraphs[0].runs[1]
        self.assertTrue(amount.font.bold)
        self.assertEqual(amount.font.size, Pt(24))
        self.assertEqual(str(amount.font.color.rgb), "0033BB")
        self.assertEqual(amount.hyperlink.address, "https://example.org/")
        with zipfile.ZipFile(self.project / "sources/source.pptx") as source, zipfile.ZipFile(output) as exported:
            xml = ET.fromstring(exported.read("ppt/slides/slide1.xml"))
            self.assertIsNotNone(xml.find(".//{*}timing//{*}spTgt[@spid='2']"))
            private = [p for p in source.namelist() if p.startswith(("ppt/charts/", "ppt/embeddings/"))]
            self.assertTrue(private)
            for part in ["ppt/slides/slide2.xml", "ppt/slides/_rels/slide2.xml.rels", *private]:
                self.assertEqual(source.read(part), exported.read(part), part)

    def test_exact_selectors_conditions_and_batch_failure(self) -> None:
        for op in ({"page": 1}, {"element_id": "shape-2"}, {"page": 1, "source_ref": ""},
                   {**_EDIT, "element_id": "shape-2"}, {**_EDIT, "page": True}):
            with self.subTest(op=op):
                self._reject("bare_selector_rejected", op)
        for changes, code in (
            ({"source_ref": "slide:404"}, "target_not_found"),
            ({"page": "../slide_01.svg"}, "target_not_found"),
            ({"source_sha256": "0" * 64}, "stale_source_sha256"),
            ({"expected": "missing"}, "expected_matches_mismatch"),
            ({"expected": ""}, "invalid_expected"),
            ({"operation": "remove"}, "invalid_operation"),
            ({"value": None}, "invalid_value"),
            ({"expected_matches": 0}, "invalid_expected_matches"),
            ({"expected_matches": True}, "invalid_expected_matches"),
        ):
            with self.subTest(changes=changes):
                self._reject(code, {**_EDIT, **changes})
        self._reject("invalid_expected", {k: v for k, v in _EDIT.items() if k != "expected"})
        self._reject("expected_mismatch", [_EDIT, {**_SET, "expected": "One"}])
        self._reject("stale_source_sha256", [_EDIT, {**_SET, "source_sha256": "stale"}])
        double = {**_SET, "operation": "replace_text", "expected": "One"}
        self._reject("expected_matches_mismatch", double)
        ops.apply_operations(self.project, {**double, "expected_matches": 2})
        self.assertIn(b"New and New", self.second.read_bytes())

    def test_duplicate_ids_refs_and_unknown_target(self) -> None:
        self._add('<g id="shape-2" data-pptx-source-ref="slide:2"><text>Duplicate</text></g>')
        self._reject("ambiguous_target", _EDIT)
        self._reject("ambiguous_target", {**_SET, "page": 1})
        with self.assertRaisesRegex(ops.EditError, "target_not_found"):
            ops.inspect_object(self.project, 2, element_id="missing")
        with self.assertRaisesRegex(ops.EditError, "ambiguous_target"):
            ops.inspect_object(self.project, 1, source_ref="slide:2")

    def test_native_field_and_normalized_text(self) -> None:
        field = ops.inspect_object(self.flat, 2, source_ref="slide:4")
        self.assertIn("native_field", field["risks"])
        self.assertFalse(field["editable_operations"])
        self._reject("no_editable_text", {**_SET, "element_id": field["element_id"]})
        self._add(
            '<text id="p" data-pptx-shape-scope="slide"> A   B </text>'
            '<text id="both" data-pptx-shape-scope="slide"><tspan>One</tspan><tspan>Two</tspan></text>'
            '<text id="spans" data-pptx-shape-scope="slide"><tspan>XYZ X</tspan><tspan>YZ</tspan></text>'
        )
        base = {**_SET, "page": 1}
        self._reject("cross_run_style_boundary", {**base, "element_id": "spans", "operation": "replace_text",
                                                   "expected": "XYZ", "expected_matches": 2})
        self.assertEqual(ops.inspect_object(self.flat, 1, element_id="p")["text"], "A B")
        ops.apply_operations(self.flat, [
            {**base, "element_id": "p", "operation": "replace_text", "expected": "B", "value": "C"},
            {**base, "element_id": "both", "expected": "OneTwo", "value": "ThreeFour"},
        ])
        self.assertIn(b"> A   C </text>", self.first.read_bytes())
        self.assertIn(b"<tspan>Thr</tspan><tspan>eeFour</tspan>", self.first.read_bytes())

    def test_protected_owners_and_children(self) -> None:
        self._add("""
            <g data-pptx-source-ref="layout:6"><text id="caption">Title</text></g>
            <g data-pptx-shape-scope="master" id="inherited"><text>Footer</text></g>
            <g data-pptx-source-ref="slide:52" data-pptx-roundtrip-object="source-smartart">
              <text id="preview">Title</text>
            </g>
            <g data-pptx-source-ref="slide:53" data-pptx-roundtrip-object="source-ole"><text>Ole</text></g>
            <g data-pptx-source-ref="slide:54" data-pptx-roundtrip-object="source-chart-package"/>
            <image id="smart" data-pptx-source-ref="slide:55" data-pptx-source-proxy="native-restore"/>
            <g style="display:none"><text id="hidden" data-pptx-shape-scope="slide">Hidden</text></g>
            <g data-pptx-source-ref="slide:56"><g data-pptx-locked="true"><text>Protected</text></g></g>
            <g data-pptx-source-ref="slide:57"><text><tspan visibility="hidden">Private</tspan></text></g>
            <image id="logo" data-pptx-source-ref="slide:58" x="3" y="4" width="24" height="16"/>
            <g data-pptx-source-ref="slide:59"><text><tspan data-pptx-inline-formula="x">x</tspan></text></g>
            <g data-pptx-source-ref="slide:60" data-pptx-replacement-status="unsupported-table-style">
                <text id="cell">Fallback</text>
            </g>
        """)
        for code, refs in (
            ("non_slide_scope", ("master:81", "layout:6")),
            ("no_editable_text", ("slide:4", "slide:7", "slide:58", "slide:59")),
            ("opaque_proxy", ("slide:52", "slide:53", "slide:54", "slide:55", "slide:60")),
            ("locked_object", ("slide:8", "slide:56")),
            ("hidden_object", ("slide:57",)),
        ):
            for ref in refs:
                with self.subTest(ref=ref):
                    self._reject(code, {**_EDIT, "source_ref": ref})
        for name, code in (("caption", "non_slide_scope"), ("inherited", "non_slide_scope"),
                           ("preview", "opaque_proxy"), ("cell", "opaque_proxy"), ("hidden", "hidden_object")):
            with self.subTest(name=name):
                self._reject(code, {**_SET, "page": 1, "element_id": name})
        self.assertEqual(ops.query_objects(self.flat, kind="formula")["matched"], 1)
        logo = ops.query_objects(self.flat, kind="image")["objects"][0]
        self.assertEqual(logo["bbox"], [3, 4, 24, 16])
        self._reject("no_editable_text", {**_SET, "element_id": "shape-3"})

    def test_run_boundaries_and_inline_tails(self) -> None:
        self._add(
            '<text id="amount" data-pptx-shape-scope="slide" x="5" y="6" font-size="16">'
            '<tspan font-weight="bold" fill="#110000">red</tspan>'
            '<tspan baseline-shift="super" fill="#000022">blue</tspan> tail</text>'
            '<text id="plain" data-pptx-shape-scope="slide">A<tspan id="part"> B </tspan>C</text>'
        )
        base = {**_SET, "page": 1, "element_id": "amount"}
        replace = {**base, "operation": "replace_text"}
        self._reject("mixed_style_runs", base)
        self._reject("cross_run_style_boundary", {**replace, "expected": "dblu"})
        self._reject("cross_run_style_boundary", {**_EDIT, "expected": "28.4%"})
        before = self.first.read_bytes()
        ops.apply_operations(self.flat, [
            {**replace, "expected": "blue", "value": "a&b"},
            {**replace, "expected": "tail", "value": "<end>"},
            {**replace, "element_id": "part", "expected": "B", "value": "D"},
        ])
        self.assertEqual(self.first.read_bytes(), before.replace(b"blue", b"a&amp;b")
                         .replace(b" tail", b" &lt;end&gt;").replace(b"> B <", b"> D <"))

    def test_paragraphs_and_independent_group_children(self) -> None:
        self._add('<g id="parent" data-pptx-shape-scope="slide">'
                  '<text id="left">A</text><text id="right">A</text></g>')
        self._reject("no_editable_text", {**_SET, "page": 1, "element_id": "parent", "value": "B\nB"})
        detail = ops.inspect_object(self.flat, 1, source_ref="slide:3")
        self.assertEqual([p["text"] for p in detail["paragraphs"]], ["First line", "Second line"])
        self._reject("multiple_paragraphs", {**_EDIT, "source_ref": "slide:3", "operation": "set_text",
                                             "expected": detail["text"]})
        self._reject("cross_run_style_boundary", {**_EDIT, "source_ref": "slide:3", "expected": "line\nSecond"})
        before = self.first.read_bytes()
        ops.apply_operations(self.project, [
            {**_EDIT, "source_ref": "slide:3", "expected": "Second", "value": "Last"},
            {**_SET, "page": 1, "element_id": "shape-5", "expected": "Group label"},
        ])
        self.assertEqual(self.first.read_bytes(), before.replace(b"Second", b"Last").replace(b"Group label", b"New"))

    def test_search_page_plan_and_capacity_warning(self) -> None:
        row = ops.query_objects(self.flat, page=1, kind="table", contains="OTHER CELL")["objects"][0]
        self.assertEqual(row["text_preview"], "[table 2x3] Sales")
        self.assertFalse(ops.query_objects(self.project, kind="chart", editable_only=True)["objects"])
        copied = self.flat / "2.svg"
        copied.write_bytes(self.first.read_bytes())
        (self.project / "page_plan.json").write_text(json.dumps({
            "schema": "ppt-master.roundtrip-page-plan.v1",
            "pages": [{"source_slide": 1, "svg": copied.name}, {"source_slide": 2}],
        }), encoding="utf-8")
        listing = ops.query_objects(self.project, page="1", kind="text", contains="REVENUE", editable_only=True)
        self.assertEqual([row["page"] for row in listing["objects"]], [copied.name])
        self.assertEqual(ops.inspect_object(self.flat, 2, element_id="shape-2")["text"], "One and One")
        self._reject("target_not_found", {**_EDIT, "page": self.first.name})
        self._reject("locked_object", {**_EDIT, "source_ref": "slide:8"})
        original = self.first.read_bytes()
        result = ops.apply_operations(self.project, [_EDIT, {**_SET, "value": "Long text " * 35}])
        self.assertEqual(result["changed_pages"], [copied.name, self.second.name])
        self.assertIn("text_overflow_risk", result["warnings"])
        self.assertIn("text_overflow_risk", result["operations"][1]["warnings"])
        self.assertEqual(self.first.read_bytes(), original)
        self.assertEqual(copied.read_bytes(), original.replace(b"28.4", b"32.6"))
        preview = ops.query_objects(self.project, page=2, contains="Long text")["objects"][0]["text_preview"]
        self.assertLessEqual(len(preview), 80)

    def test_same_page_snapshot_and_noop(self) -> None:
        digest = hashlib.sha256(self.first.read_bytes()).hexdigest()
        before = _snapshot(self.project)
        result = ops.apply_operations(self.project, [_EDIT, {
            **_EDIT, "page": self.first.name, "source_sha256": digest, "expected": "32.6", "value": "28.4",
        }])
        self.assertEqual(result["changed_pages"], [])
        self.assertEqual(before, _snapshot(self.project))
        ops.apply_operations(self.project, _EDIT)
        self._reject("stale_source_sha256", {**_EDIT, "source_sha256": digest})

    def test_publish_failure_rolls_back_and_symlinks_are_refused(self) -> None:
        replace = os.replace

        def fail_second(source: Path, destination: Path) -> None:
            if destination == self.second:
                raise OSError("simulated publish failure")
            replace(source, destination)

        original = self.first.read_bytes(), self.second.read_bytes()
        with patch("svg_write_guard.os.replace", side_effect=fail_second):
            with self.assertRaisesRegex(OSError, "simulated publish failure"):
                ops.apply_operations(self.project, [_EDIT, _SET])
        self.assertEqual(original, (self.first.read_bytes(), self.second.read_bytes()))
        self.assertFalse(list(self.flat.glob("*.tmp")))
        link = self.root / "alias"
        link.symlink_to(self.flat, target_is_directory=True)
        with self.assertRaisesRegex(ValueError, "symlink"):
            ops.apply_operations(link, _EDIT)
        self.first.rename(self.root / "outside.svg")
        self.first.symlink_to(self.root / "outside.svg")
        with self.assertRaisesRegex(ValueError, "symlink"):
            ops.apply_operations(self.project, _EDIT)
        self.assertEqual(self.first.read_bytes(), original[0])

    def test_help_invalid_arguments_and_generate_isolation(self) -> None:
        generate = self.root / "normal"
        output = generate / "svg_output"
        output.mkdir(parents=True)
        (output / self.first.name).write_bytes(self.first.read_bytes())
        before = _snapshot(self.root)
        for args in ((), ("query",), ("inspect",), ("apply",)):
            with self.subTest(cmd=args):
                self.assertIn("usage:", self._run(*args, "--help"))
        for args in (("query", generate), ("inspect", generate, "--page", "1", "--ref", "slide:2"),
                     ("apply", generate, "--ops-json", json.dumps(_EDIT))):
            result = _cli("edit_native_ops.py", *args, cwd=self.root)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("authoring-svg-flat", result.stderr)
        for args in ([], ["apply", "dir"], ["apply", "dir", "--ops-json", "[]", "--dry"],
                     ["query", "dir", "--edit"], ["inspect", "dir", "--page", "1"]):
            with redirect_stderr(io.StringIO()), self.assertRaises(SystemExit) as error:
                ops.main(args)
            self.assertNotEqual(error.exception.code, 0)
        stdout = io.StringIO()
        with redirect_stdout(stdout):
            code = ops.main(["apply", str(self.project), "--ops-json", "{}", "--json"])
        self.assertNotEqual(code, 0)
        self.assertEqual(json.loads(stdout.getvalue())["error"], "bare_selector_rejected")
        with redirect_stderr(io.StringIO()) as stderr:
            duplicate = '{"page":1,"page":2,"element_id":"shape-2","operation":"set_text","value":"New"}'
            self.assertNotEqual(ops.main(["apply", str(self.project), "--ops-json", duplicate]), 0)
        self.assertIn("duplicate JSON fields", stderr.getvalue())
        self.assertEqual(_snapshot(self.root), before)
