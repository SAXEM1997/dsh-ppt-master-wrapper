#!/usr/bin/env python3
"""
PPT Master - Deck Rhythm Tests

Exercise the public report and CLI with temporary slide rosters.

Usage:
    python3 -m unittest tests.test_deck_rhythm

Examples:
    python3 -m unittest tests.test_deck_rhythm.DeckRhythmTests

Dependencies:
    Standard library and local scripts. PNG fixtures use Pillow when available.
"""

from __future__ import annotations

import io
import json
import subprocess
import sys
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from xml.etree import ElementTree as ET

try:
    from PIL import Image, ImageDraw
except ImportError:
    Image = ImageDraw = None

_SCRIPTS = Path(__file__).resolve().parents[1]
if str(_SCRIPTS) not in sys.path:
    sys.path.insert(0, str(_SCRIPTS))

from deck_rhythm import analyze_deck_rhythm, main  # noqa: E402
from svg_quality.frame_density import analyze_page_framing, summarize_deck_framing  # noqa: E402
from svg_quality.image_references import expanded_svg_tree  # noqa: E402


class DeckRhythmTests(unittest.TestCase):
    def setUp(self) -> None:
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.project = Path(folder.name)
        self.svg = self.project / "svg_output"
        self.svg.mkdir()

    def _slide(self, stem: str, body: str, *, attrs: str = "", viewbox: str = "0 0 1200 720") -> Path:
        path = self.svg / f"{stem}.svg"
        path.write_text(
            f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="{viewbox}" {attrs}>{body}</svg>',
            encoding="utf-8",
        )
        return path

    def _cli(self, *args: str | Path, code: int = 0) -> str:
        out, err = io.StringIO(), io.StringIO()
        with redirect_stdout(out), redirect_stderr(err):
            result = main([str(arg) for arg in args])
        self.assertEqual(result, code, err.getvalue())
        if code:
            self.assertEqual(out.getvalue(), "")
            self.assertTrue(err.getvalue())
            return err.getvalue()
        self.assertEqual(err.getvalue(), "")
        return out.getvalue()

    def test_recolored_columns_are_one_advisory_run(self) -> None:
        framing = []
        for i, color in enumerate(("#4466DD", "#229966", "#EE9944", "#CC3355", "#9955AA"), 1):
            cards = "".join(
                f'<rect x="{x}" y="165" width="320" height="420" fill="{color}" stroke="#222"/>'
                f'<text x="{x + 25}" y="240" font-size="28">Column</text>'
                for x in (60, 440, 820)
            )
            path = self._slide(f"p{i}", cards, attrs='data-pptx-page-role="content"')
            root, parents = expanded_svg_tree(ET.parse(path).getroot())
            framing.append((path.name, analyze_page_framing(root, parents, (0, 0, 1200, 720))))
        report = json.loads(self._cli(self.project, "--json"))
        summary = report["summary"]
        self.assertEqual(summary["framing"], summarize_deck_framing(framing))
        self.assertEqual(summary["framing"]["stroked_panels"], 15)
        self.assertEqual(summary["longest_similar_run"], 5)
        self.assertEqual(summary["similar_run_count"], 1)
        run, = report["similar_runs"]
        self.assertEqual(run["indices"], [1, 2, 3, 4, 5])
        self.assertEqual(run["slides"], [name for name, _ in framing])
        self.assertEqual(run["length"], 5)
        self.assertEqual(run["mean_similarity"], 1)
        self.assertIn("intentional structure", run["note"])
        for page, (_, metrics) in zip(report["slides"], framing):
            self.assertEqual(page["framing"], metrics)
            self.assertNotIn("body_signature", page)
            self.assertEqual(page["layout_pattern"], "multi-col")
        for pair in report["transitions"]:
            self.assertEqual(pair["svg_similarity"], 1)
            self.assertEqual(pair["similarity"], pair["svg_similarity"])
            self.assertIsNone(pair["preview_edge_similarity"])

    def test_unframed_columns_repeat_across_canvas_sizes(self) -> None:
        for i in range(1, 6):
            scale = 1 if i % 2 else 2
            self._slide(str(i), f"""
                <rect width="{1200 * scale}" height="{720 * scale}" fill="#fff"/>
                <g font-size="25" transform="scale({scale})">
                    <text x="50" y="80" font-size="42">Page {i}</text>
                    <text x="60" y="240">First observation<tspan x="60" dy="60">Context</tspan></text>
                    <text x="650" y="240">Second observation<tspan x="650" dy="60">Evidence</tspan></text>
                </g>""", viewbox=f"0,0,{1200 * scale},{720 * scale}")
        report = analyze_deck_rhythm(self.svg)
        self.assertEqual(report["summary"]["framing"]["stroked_panels"], 0)
        self.assertEqual(report["summary"]["content_slides"], 5)
        self.assertEqual(report["similar_runs"][0]["length"], 5)
        self.assertEqual(report["similar_runs"][0]["mean_similarity"], 1.0)
        for page in report["slides"]:
            self.assertEqual(page["layout_pattern"], "split-2col")
            self.assertEqual(page["primary_carrier"], "prose")
            self.assertAlmostEqual(page["body_vertical_span"], 0.125, places=2)
            self.assertAlmostEqual(page["body_centroid"][1], 0.37, delta=0.02)
            self.assertEqual(page["title"], f'Page {page["index"]}')

    def test_running_brand_does_not_link_distinct_bodies(self) -> None:
        bodies = [
            '<image href="photo.png" width="1200" height="720"/>',
            '<text x="80" y="340" font-size="38">Open text</text>'
            '<image href="photo.png" x="640" y="135" width="520" height="435"/>',
            '<text x="600" y="435" font-size="164" text-anchor="middle">92%</text>',
            '<rect x="60" y="128" width="1080" height="110"/>'
            '<text x="90" y="390" font-size="30">Current</text>'
            '<text x="730" y="390" font-size="30">Forecast</text>',
            '<g data-pptx-diagram-expanded="timeline">'
            '<path d="M100 540 H420 V380 H750 V210 H1100" stroke="#123" fill="none"/>'
            '<circle cx="100" cy="540" r="45"/><circle cx="420" cy="380" r="45"/>'
            '<circle cx="750" cy="210" r="45"/></g>',
        ]
        for i, body in enumerate(bodies, 1):
            chrome = f"""
                <rect width="1200" height="94" fill="#234"/>
                <image href="brand.png" x="12" y="18" width="60" height="52"/>
                <text x="86" y="55" font-size="18">Brand journal</text>
                <line x1="0" x2="1200" y1="98" y2="98" stroke="#001"/>
                <rect y="640" width="1200" height="80" fill="#234"/>
                <text x="1160" y="{685 + i}" font-size="18" text-anchor="end">{i}</text>"""
            self._slide(str(i), body + chrome)
        report = analyze_deck_rhythm(self.project)
        chrome = report["summary"]["chrome_excluded"]
        self.assertEqual((chrome["top_pages"], chrome["bottom_pages"]), (5, 5))
        self.assertAlmostEqual(chrome["top"], 99 / 720, places=3)
        self.assertAlmostEqual(chrome["bottom"], 80 / 720, places=3)
        self.assertEqual(report["similar_runs"], [])
        self.assertEqual(report["summary"]["longest_similar_run"], 0)
        self.assertEqual(len(report["transitions"]), 4)
        for pair in report["transitions"]:
            self.assertLess(pair["svg_similarity"], 0.8)
        self.assertEqual(report["slides"][0]["layout_pattern"], "full-bleed")
        self.assertEqual(report["slides"][0]["carriers"]["images"], 1)
        self.assertEqual(report["slides"][2]["visible_chars"], 3)
        self.assertEqual(report["slides"][-1]["carriers"]["diagrams"], 1)
        self.assertEqual(report["slides"][-1]["carriers"]["non_rect_visuals"], 1)

    def test_title_arc_and_dense_native_reading_material(self) -> None:
        titles = ("研究范围", "市场变化", "样本结构", "结论与展望")
        for i, (name, title, role) in enumerate(zip(
            ("01_cover", "02", "03", "04"), titles, ("", "section", "content", "ending"),
        )):
            body = f"""
                <defs><text font-size="100">Unused</text></defs>
                <text x="40" y="25" font-size="15">Brief</text>
                <text x="40" y="94" font-size="48"><tspan>{title[:2]}</tspan><tspan
                    opacity="0">Hidden</tspan><tspan>{title[2:-1]}</tspan>{title[-1]}</text>
                <g style="display:none"><text font-size="90">Hidden</text><image width="90" height="90"/></g>
                <text x="40" y="150" fill="none" font-size="70">Invisible</text>"""
            if i == 2:
                body += "".join(
                    f'<text x="40" y="{180 + row * 16}" font-size="12">{"读者资料" * 20}</text>'
                    for row in range(20)
                )
                body += """
                    <g data-pptx-replace-with="table" data-pptx-bounds="40 520 1100 130">
                        <rect x="40" y="520" width="1100" height="130" stroke="#555"/>
                        <text x="50" y="565">单元格</text>
                    </g>
                    <text x="340" y="220" font-size="120">3,800 MW</text>"""
            attrs = f'data-pptx-page-role="{role}"' if role else ""
            self._slide(name, body, attrs=attrs)
        result = json.loads(self._cli(self.project, "--json"))
        self.assertEqual([p["title"] for p in result["title_arc"]], list(titles))
        self.assertEqual([p["role"] for p in result["title_arc"]], ["cover", "section", "content", "closing"])
        dense = result["slides"][2]
        self.assertGreater(dense["visible_chars"], 1600)
        self.assertEqual(dense["carriers"]["tables"], 1)
        self.assertEqual(dense["carriers"]["images"], 0)
        self.assertEqual(dense["carriers"]["prose_blocks"], 23)
        self.assertEqual(dense["framing"]["stroked_panels"], 0)
        self.assertEqual(dense["primary_carrier"], "table")
        self.assertEqual(result["summary"]["chars_max"], dense["visible_chars"])
        self.assertEqual(result["summary"]["framing"]["content_pages"], 1)
        self.assertEqual(result["similar_runs"], [])

    def test_identical_anchors_split_runs_and_do_not_supply_chrome_votes(self) -> None:
        for i, role in enumerate(("cover", "content", "content", "section", "content", "content", "closing")):
            # Repetition on one ordinary slide cannot stand in for a second vote.
            top = '<rect width="100" height="20"/>' * 3 if i in {0, 1, 3, 6} else ""
            bottom = '<rect y="685" width="100" height="20"/>' if i in {1, 2} else ""
            self._slide(str(i), top + bottom + '<image y="130" width="1050" height="430"/>',
                        attrs=f'data-pptx-role="{role}"')
        result = analyze_deck_rhythm(self.project)
        self.assertEqual([r["indices"] for r in result["similar_runs"]], [[2, 3], [5, 6]])
        chrome = result["summary"]["chrome_excluded"]
        self.assertEqual(chrome["top_pages"], 0)
        self.assertEqual(chrome["bottom_pages"], 2)

    def test_hidden_runs_do_not_change_titles_or_text_geometry(self) -> None:
        for i, extra in enumerate(("", '<tspan display="none" font-size="90">' + "X" * 180 + "</tspan>")):
            self._slide(str(i), f"""
                <text x="10" y="70"><tspan font-size="38">Our</tspan> story</text>
                <text x="10" y="200" font-size="18">Body</text>
                <text x="10" y="300">Text{extra}</text>
                <g data-pptx-morph-staging="true" data-pptx-bounds="2000 0 600 400">
                    <text x="20" y="90" font-size="80">Outside</text></g>""")
        result = analyze_deck_rhythm(self.svg)
        self.assertEqual([p["title"] for p in result["title_arc"]], ["Our story", "Our story"])
        self.assertEqual([p["visible_chars"] for p in result["slides"]], [16, 16])
        self.assertEqual(result["transitions"][0]["svg_similarity"], 1.0)

    def test_open_columns_grid_and_empty_bodies(self) -> None:
        self._slide("1", """
            <text x="30" y="220" font-size="22">West</text>
            <text x="650" y="220" font-size="22">East</text>""")
        self._slide("2", "".join(
            f'<rect x="{x}" y="{y}" width="450" height="180"/>'
            f'<text x="{x + 30}" y="{y + 50}">Item</text>'
            for x in (80, 660) for y in (150, 400)
        ))
        for name in ("3", "4"):
            self._slide(name, '<rect x="0" y="0" width="1200" height="720"/>')
        report = analyze_deck_rhythm(self.project)
        self.assertEqual([s["layout_pattern"] for s in report["slides"]],
                         ["split-2col", "grid", "empty", "empty"])
        self.assertEqual(report["similar_runs"], [])
        self.assertEqual(report["summary"]["chars_min"], 0)
        self.assertEqual(report["summary"]["chars_median"], 4)
        self.assertEqual(report["summary"]["chars_max"], 16)

    def test_native_and_hidden_fallbacks_are_not_additional_carriers(self) -> None:
        self._slide("one", """
            <g data-pptx-native="chart" data-pptx-bounds="40 160 650 450">
                <image href="chart.png" width="650" height="450"/>
                <text x="80" y="200" font-size="50">Chart labels</text>
            </g>
            <g data-pptx-replace-with="formula" data-pptx-bounds="810 180 220 90">
                <text x="810" y="240">y=x</text>
            </g>
            <text x="810" y="300">For <tspan data-pptx-inline-formula="x">x</tspan></text>
            <g visibility="hidden"><g data-pptx-replace-with="table"/></g>
            <g data-pptx-role="background"><image href="paper.png" width="1200" height="720"/></g>
            <text data-pptx-placeholder="title" x="60" y="92">Evidence</text>""")
        page, = analyze_deck_rhythm(self.svg)["slides"]
        self.assertEqual(page["title"], "Evidence")
        self.assertEqual(page["primary_carrier"], "mixed")
        self.assertEqual(page["carriers"]["charts"], 1)
        self.assertEqual(page["carriers"]["formulas"], 2)
        self.assertEqual(page["carriers"]["tables"], 0)
        self.assertEqual(page["carriers"]["images"], 0)
        self.assertEqual(page["carriers"]["prose_blocks"], 2)

    @unittest.skipIf(Image is None, "PNG fixtures require Pillow")
    def test_preview_edges_crop_chrome_and_fall_back_per_pair(self) -> None:
        preview = self.project / ".preview"
        preview.mkdir()
        for i, color in enumerate(("#102038", "#944322", "#102038"), 1):
            self._slide(f"page{i}", """
                <rect width="1200" height="90"/>
                <rect y="648" width="1200" height="72"/>
                <rect x="200" y="160" width="300" height="360"/>""")
            image = Image.new("RGB", (600, 360), "white")
            draw = ImageDraw.Draw(image)
            for x in range(0, 600, 4):
                draw.line((x, 0, x, 44), fill="black")
                draw.line((x, 324, x, 359), fill="black")
            draw.rectangle((100, 80, 250, 260) if i != 3 else (360, 110, 550, 290), fill=color)
            image.save(preview / f"page{i}.png")
        self.assertEqual(analyze_deck_rhythm(self.project)["summary"]["preview_compared_pairs"], 0)
        result = json.loads(self._cli(self.project, "--preview-dir", preview, "--json"))
        same, other = result["transitions"]
        self.assertGreater(same["preview_edge_similarity"], 0.95)
        self.assertLess(other["preview_edge_similarity"], 0.25)
        self.assertAlmostEqual(other["similarity"], 0.6 + 0.4 * other["preview_edge_similarity"], places=3)
        self.assertEqual(result["summary"]["preview_compared_pairs"], 2)
        self.assertEqual(analyze_deck_rhythm(self.svg, with_preview=True), result)

        png = self.project / "validation/preview/png"
        png.mkdir(parents=True)
        for i in (1, 2):
            (png / f"slide-{i:02d}.png").write_bytes((preview / f"page{i}.png").read_bytes())
        (png / "slide-03.png").write_bytes(b"not a PNG")
        partial = analyze_deck_rhythm(self.project, preview_dir=png)
        self.assertEqual(partial["summary"]["preview_compared_pairs"], 1)
        self.assertIsNone(partial["transitions"][1]["preview_edge_similarity"])
        self.assertEqual(partial["transitions"][1]["similarity"], 1)

    @unittest.skipIf(Image is None, "PNG fixtures require Pillow")
    def test_numbered_previews_use_roster_order_even_when_stems_overlap(self) -> None:
        preview = self.project / "validation/preview/png"
        preview.mkdir(parents=True)
        for i in range(1, 4):
            self._slide(f"slide-{i + 1:02d}", '<rect x="41" y="81" width="160" height="200"/>')
            image = Image.new("L", (1280, 720), 0 if i == 2 else 255)
            coords = (41, 81, 200, 280) if i < 3 else (600, 380, 900, 580)
            ImageDraw.Draw(image).rectangle(coords, fill=255 if i == 2 else 0)
            image.save(preview / f"slide-{i:02d}.png")
        result = json.loads(self._cli(self.project, "--with-preview", "--json"))
        first, second = result["transitions"]
        self.assertGreater(first["preview_edge_similarity"], 0.95)
        self.assertLess(second["preview_edge_similarity"], 0.2)

    def test_cli_sorting_no_previews_and_bad_inputs(self) -> None:
        self._cli(self.project / "missing", "--json", code=1)
        self._cli(self.project, code=1)
        for stem in ("10_closing", "2_section", "1_cover"):
            self._slide(stem, '<text x="40" y="240">Hello</text>')
        result = json.loads(self._cli(self.svg, "--preview-dir", self.project / "missing", "--json"))
        self.assertEqual([s["slide"] for s in result["title_arc"]],
                         ["1_cover.svg", "2_section.svg", "10_closing.svg"])
        self.assertEqual(result, analyze_deck_rhythm(self.project, preview_dir=self.project))
        self.assertTrue(all(t["preview_edge_similarity"] is None for t in result["transitions"]))
        human = self._cli(self.project)
        for heading in ("Title Arc", "Per-Slide Rhythm", "Advisory Similar Runs", "Framing"):
            self.assertIn(heading, human)
        (self.svg / "bad.svg").write_text("<svg>", encoding="utf-8")
        self.assertIn("bad.svg", self._cli(self.project, "--json", code=1))

    def test_help_and_standard_library_only_cli(self) -> None:
        self._slide("first", '<text x="100" y="90">示例</text>')
        self._slide("second", '<text x="100" y="90">正文</text>')
        preview = self.project / ".preview"
        preview.mkdir()
        if Image is not None:
            image = Image.new("RGB", (300, 180), "white")
            ImageDraw.Draw(image).rectangle((20, 55, 130, 120), fill="black")
            image.save(preview / "first.png")
            image.save(preview / "second.png")
        root = self.project / "validation"
        root.mkdir()
        log = root / "workflow.log"
        log.write_text("unchanged", encoding="utf-8")
        command = [sys.executable, "-B", "-S", str(_SCRIPTS / "deck_rhythm.py"), str(self.project)]
        help_run = subprocess.run([*command, "--help"], capture_output=True, encoding="utf-8")
        self.assertEqual(help_run.returncode, 0, help_run.stderr)
        self.assertIn("--with-preview", help_run.stdout)
        self.assertEqual(log.read_text(encoding="utf-8"), "unchanged")
        result = subprocess.run([*command, "--with-preview", "--json"], capture_output=True, encoding="utf-8")
        self.assertEqual(result.returncode, 0, result.stderr)
        report = json.loads(result.stdout)
        self.assertEqual(report["title_arc"][0]["title"], "示例")
        self.assertIsNone(report["transitions"][0]["preview_edge_similarity"])
        bad_flag = subprocess.run([*command, "--js"], capture_output=True, encoding="utf-8")
        self.assertNotEqual(bad_flag.returncode, 0)
        self.assertIn("--js", bad_flag.stderr)
