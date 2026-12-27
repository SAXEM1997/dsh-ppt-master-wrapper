#!/usr/bin/env python3
"""
PPT Master - Image Text Metrics Tests

Exercise ink geometry, local size normalization, and the reviewed OCR page contract.

Usage:
    python3 -m unittest tests.test_image_text_metrics

Examples:
    python3 -m unittest tests.test_image_text_metrics.InkMeasurementTests

Dependencies:
    Pillow and PPT Master sibling modules
"""

from __future__ import annotations

import contextlib
import io
import json
import random
import statistics
import subprocess
import sys
import tempfile
import unittest
from copy import deepcopy
from dataclasses import asdict, replace
from functools import lru_cache
from pathlib import Path
from unittest import mock
from xml.etree import ElementTree as ET

from PIL import Image, ImageDraw, ImageFont

import image_ocr
from image_ocr import Block, Line, estimate_font_size
from image_text_metrics import cluster_block_font_sizes, estimate_block_font_size, measure_line_ink_metrics
from text_measure import measure_text


@lru_cache(maxsize=None)
def _font(cjk: bool, size: int) -> ImageFont.FreeTypeFont:
    # Pillow searches the platform's font directories for these file names.
    names = (("NotoSansCJK-Regular.ttc", "msyh.ttc", "SimHei.ttf") if cjk else
             ("DejaVuSans.ttf", "Arial.ttf", "LiberationSans-Regular.ttf"))
    for name in names:
        try:
            return ImageFont.truetype(name, size, index=2 if name == "NotoSansCJK-Regular.ttc" else 0)
        except OSError:
            continue
    raise unittest.SkipTest(f"No test font available from {names}")


def _sample(text: str, size: int, *, cjk: bool = False, scale: int = 1,
            ink: str = "#193A54", paper: str = "#FFFFFF") -> tuple[Image.Image, Line]:
    font = _font(cjk, size * scale)
    left, top, right, bottom = font.getbbox(text)
    width = right - left + 4 * scale
    height = bottom - top + size * scale
    image = Image.new("RGB", (width, height), paper)
    ImageDraw.Draw(image).text((2 * scale - left, size * scale // 2 - top), text, font=font, fill=ink)
    return image, Line(text, 0.99, 0, 0, width / scale, height / scale)


class InkMeasurementTests(unittest.TestCase):
    def test_cjk_body_and_short_labels_with_vertical_padding(self) -> None:
        errors = []
        for size in (20, 24, 32):
            for text in ("中文正文测试", "营收"):
                with self.subTest(text=text, size=size):
                    page, line = _sample(text, size, cjk=True)
                    metric = measure_line_ink_metrics(page, 1, line, ink_hex="#193A54")
                    self.assertTrue(metric.reliable, metric)
                    self.assertLessEqual(abs(metric.font_size / size - 1), 0.10)
                    estimate = estimate_block_font_size(page, 1, [line])
                    self.assertEqual(estimate.source, "ink", estimate)
                    error = abs(estimate.font_size / size - 1)
                    self.assertLessEqual(error, 0.10)
                    self.assertLess(error, abs(line.h / 1.4 / size - 1))
                    if text == "营收":
                        self.assertLess(error, abs(estimate_font_size([line]) / size - 1))
                    errors.append(error)
        self.assertLessEqual(statistics.median(errors), 0.05)

    def test_cap_height_digits_lowercase_and_light_on_dark(self) -> None:
        for text, size in (("48.6%", 48), ("2025", 64), ("DATA", 40), ("xoxo", 40), ("Type", 40)):
            with self.subTest(text=text):
                page, line = _sample(text, size, ink="#FFFFFF", paper="#132941")
                metric = measure_line_ink_metrics(page, 1, line)
                self.assertTrue(metric.reliable, metric)
                self.assertLessEqual(abs(metric.font_size / size - 1), 0.10)
                estimate = estimate_block_font_size(page, 1, [line], ink_hex="#FFFFFF", family="Arial")
                self.assertEqual(estimate.source, "ink", estimate)
                self.assertLessEqual(abs(estimate.font_size / size - 1), 0.10)

    def test_mixed_script_target_width_and_scale(self) -> None:
        for scale in (1, 2):
            with self.subTest(scale=scale):
                page, line = _sample("2025 Q4 营收增长 18.6%", 24, cjk=True, scale=scale)
                result = estimate_block_font_size(page, scale, [asdict(line)], family="Microsoft YaHei")
                self.assertEqual(result.source, "ink", result)
                self.assertAlmostEqual(result.font_size, 24, delta=2)
                advance = measure_text(line.text, size=result.font_size, family="Microsoft YaHei",
                                       include_headroom=False)
                self.assertLessEqual(advance, line.w)

    def test_projection_ignores_stray_pixels_and_clips_the_box(self) -> None:
        page = Image.new("RGB", (100, 80), "white")
        draw = ImageDraw.Draw(page)
        draw.rectangle((0, 0, 99, 8), fill="black")
        draw.rectangle((14, 24, 43, 43), outline="black", width=3)
        draw.point((3, 15), fill="black")
        draw.point((77, 63), fill="black")
        line = Line("口", 1, -5, 5, 60, 30)
        metric = measure_line_ink_metrics(page, 2, line)
        self.assertTrue(metric.reliable, metric)
        self.assertEqual((metric.ink_top_canvas, metric.ink_bottom_canvas), (12, 22))
        self.assertEqual((metric.ink_height, metric.ink_width), (10, 15))
        draw.point((15, 23), fill="black")
        tip = measure_line_ink_metrics(page, 2, line)
        self.assertEqual(tip.ink_top_canvas, 11.5)
        self.assertFalse(measure_line_ink_metrics(page, 2, replace(line, y=80)).reliable)

    def test_strokes_darker_than_the_sampled_ink_remain_reliable(self) -> None:
        page, line = _sample("Report", 28, ink="#000000")
        metric = measure_line_ink_metrics(page, 1, line, ink_hex="#444444")
        self.assertTrue(metric.reliable, metric)

    def test_block_median_and_bounded_width_adjustment(self) -> None:
        page = Image.new("RGB", (160, 160), "white")
        draw = ImageDraw.Draw(page)
        lines = []
        for y, height in ((0, 20), (50, 22), (100, 24)):
            draw.rectangle((4, y + 5, 112, y + 4 + height), outline="black", width=3)
            lines.append(Line("正文内容", 1, 0, y, 140, 42))
        estimate = estimate_block_font_size(page, 1, lines)
        self.assertEqual(estimate.source, "ink", estimate)
        self.assertEqual(estimate.font_size, measure_line_ink_metrics(page, 1, lines[1]).font_size)
        for width in (90, 90.2):
            lines[0] = replace(lines[0], w=width)
            adjusted = estimate_block_font_size(page, 1, lines)
            self.assertEqual(adjusted.source, "ink")
            for step, fits in ((0, True), (0.5, False)):
                advance = measure_text(lines[0].text, size=adjusted.font_size + step,
                                       family="Microsoft YaHei", include_headroom=False)
                self.assertEqual(advance <= width, fits)
        lines[0] = replace(lines[0], text="这是严重超过原始框宽度的一行文字")
        mismatch = estimate_block_font_size(page, 1, lines)
        self.assertEqual(mismatch.source, "fallback")
        self.assertEqual(mismatch.font_size, estimate_font_size(lines))

    def test_noise_poor_contrast_borders_and_solid_regions_fall_back(self) -> None:
        width, height = 180, 36
        flat = Image.new("RGB", (width, height), "#313131")
        noisy = Image.frombytes("RGB", flat.size, random.Random(17).randbytes(width * height * 3))
        dim = flat.copy()
        ImageDraw.Draw(dim).text((5, 3), "Quarterly", font=_font(False, 24), fill="#343434")
        solid = flat.copy()
        ImageDraw.Draw(solid).rectangle((5, 7, 171, 28), fill="white")
        border = flat.copy()
        ImageDraw.Draw(border).rectangle((0, 0, width - 1, height - 1), outline="white", width=3)
        sparse = flat.copy()
        ImageDraw.Draw(sparse).point((8, 11), fill="white")
        speckles = flat.copy()
        rng = random.Random(125)
        for _ in range(650):
            speckles.putpixel((rng.randrange(width), rng.randrange(height)), (255, 255, 255))
        line = Line("Quarterly", 1, 0, 0, width, height)
        for name, page in (("flat", flat), ("noise", noisy), ("dim", dim), ("solid", solid),
                           ("border", border), ("sparse", sparse), ("speckle", speckles)):
            with self.subTest(case=name):
                metric = measure_line_ink_metrics(page, 1, line)
                self.assertFalse(metric.reliable, metric)
                self.assertTrue(metric.fallback_reason)
                self.assertGreaterEqual(metric.confidence, 0)
                self.assertLess(metric.confidence, 0.5)
                fallback = mock.Mock(wraps=estimate_font_size)
                result = estimate_block_font_size(page, 1, [line], fallback_estimator=fallback)
                fallback.assert_called_once_with([line])
                self.assertEqual(result.source, "fallback")
                self.assertEqual(result.font_size, estimate_font_size([line]))
                self.assertLess(result.confidence, 0.5)

    def test_mixed_fill_and_stroke_do_not_supply_a_body_size(self) -> None:
        page = Image.new("RGB", (240, 48), "white")
        ImageDraw.Draw(page).text((4, 2), "Growth", font=_font(False, 32),
                                  fill="yellow", stroke_width=2, stroke_fill="black")
        line = Line("Growth", 1, 0, 0, *page.size)
        ink = image_ocr.sample_ink(page, 1, line)
        self.assertFalse(measure_line_ink_metrics(page, 1, line).reliable)
        self.assertFalse(measure_line_ink_metrics(page, 1, line, ink_hex=ink).reliable)
        self.assertEqual(estimate_block_font_size(page, 1, [line], ink_hex=ink).source, "fallback")


def _block(y: float, size: float, **changes: object) -> dict:
    line = Line("列表正文", 1, 40, y, 180, 24)
    block = asdict(Block(f"t{y}", line.text, [line], size, "#213D51"))
    block.update(changes)
    return block


class ClusterTests(unittest.TestCase):
    def test_local_list_normalizes_without_mutating_or_reordering(self) -> None:
        blocks = [_block(i * 40, size) for i, size in enumerate((17.0, 18.0, 18.5, 17.5))]
        blocks[1]["color"] = "#213D59"
        blocks.reverse()
        original = deepcopy(blocks)
        result = cluster_block_font_sizes(blocks)
        self.assertEqual(blocks, original)
        self.assertEqual(result, [dict(block, font_size=18.0) for block in original])
        self.assertEqual(cluster_block_font_sizes(blocks, tolerance_ratio=0.01), original)

    def test_keep_style_locks_and_locality(self) -> None:
        for change in (dict(color="#FFAA00"), dict(color="#513D51"), dict(font_weight=700),
                       dict(font_size_locked=True), dict(manual_font_size=17),
                       dict(font_size_source="manual"), dict(font_size_source="fallback"),
                       dict(skip=True), dict(role="title"), dict(artistic=True),
                       dict(outline=True), dict(highlight=True)):
            with self.subTest(change=change):
                blocks = [_block(0, 18), _block(36, 17, **change), _block(72, 18)]
                self.assertEqual(cluster_block_font_sizes(blocks), blocks)
        column = _block(36, 17)
        column["lines"][0]["x"] = 420
        tall = _block(36, 17)
        tall["lines"][0]["h"] = 34
        for outlier in (_block(36, 42), _block(720, 17), column, tall):
            blocks = [_block(0, 18), outlier, _block(72, 18)]
            self.assertEqual(cluster_block_font_sizes(blocks), blocks)

    def test_preserve_kpi_and_check_even_the_last_line_before_enlarging(self) -> None:
        narrow = _block(36, 17, text="列表正文\n换行")
        narrow["lines"].append(asdict(Line("换行", 1, 40, 62, 34, 24)))
        kpi = _block(160, 17, text="18.6%")
        kpi["lines"][0]["text"] = kpi["text"]
        blocks = [_block(0, 18), narrow, _block(100, 18), _block(132, 18), kpi]
        self.assertEqual(cluster_block_font_sizes(blocks), blocks)

    def test_block_objects_are_supported(self) -> None:
        blocks = [Block(str(y), "正文", [Line("正文", 1, 5, y, 70, 22)], size)
                  for y, size in ((10, 15.5), (45, 16.0), (80, 16.5))]
        self.assertEqual([b.font_size for b in cluster_block_font_sizes(blocks)], [16.0] * 3)
        self.assertEqual([b.font_size for b in blocks], [15.5, 16.0, 16.5])


class ImageOcrCliTests(unittest.TestCase):
    def setUp(self) -> None:
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.project = Path(temp.name)
        self.path = self.project / "analysis/ocr/01.json"

    def _run(self, *args: str) -> subprocess.CompletedProcess[str]:
        return subprocess.run(
            [sys.executable, image_ocr.__file__, *args], cwd=self.project, capture_output=True,
            encoding="utf-8", check=False,
        )

    def _read(self) -> dict:
        return json.loads(self.path.read_text(encoding="utf-8"))

    def _save(self, data: dict) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.path.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")

    def test_calibrate_and_emit_multiline_svg_without_ocr(self) -> None:
        page = Image.new("RGB", (1280, 720), "white")
        page.save(self.project / "base.png")
        lines = []
        for text, y in (("A & B", 24), ("C < D", 80)):
            sample, line = _sample(text, 24, scale=2)
            page.paste(sample, (80, 2 * y))
            lines.append(replace(line, x=40, y=y))
        page.save(self.project / "01.png")
        block = asdict(Block("t01", "A & B\nC < D", lines, estimate_font_size(lines), "#193A54"))
        block["lines"][1]["review"] = "corrected"
        skipped = _block(280, 23, skip=True)
        self._save({"page_image": "01.png", "canvas": [640, 360], "blocks": [block, skipped], "reviewed": True})

        result = self._run("calibrate", ".", "--page", "01", "--font", "Arial, sans-serif")
        self.assertEqual(result.returncode, 0, result.stderr)
        data = self._read()
        calibrated = data["blocks"][0]
        self.assertTrue(data["reviewed"])
        self.assertEqual(data["blocks"][1], skipped)
        self.assertEqual(calibrated["lines"], block["lines"])
        self.assertEqual(calibrated["text"], block["text"])
        self.assertEqual(calibrated["font_size_source"], "ink")
        self.assertTrue(0.7 <= calibrated["font_size_confidence"] <= 1)
        self.assertAlmostEqual(calibrated["font_size"], 24, delta=2)
        self.assertNotEqual(calibrated["font_size"], estimate_font_size(lines, image_ocr.mono_units))
        self.assertEqual(list(self.path.parent.iterdir()), [self.path])

        result = self._run("text-layer", ".", "--page", "01", "--base", "base.png",
                           "--out", "svg_output/01.svg", "--font", "Consolas")
        self.assertEqual(result.returncode, 0, result.stderr)
        root = ET.parse(self.project / "svg_output/01.svg")
        texts = root.findall(".//{*}text")
        self.assertEqual(len(texts), 1)
        self.assertEqual(float(texts[0].get("font-size")), calibrated["font_size"])
        self.assertEqual(texts[0].get("fill"), block["color"])
        self.assertEqual(texts[0].text, "A & B")
        self.assertEqual(texts[0].find("{*}tspan").text, "C < D")

    def test_manual_overrides_and_edits_survive_repeated_calibration(self) -> None:
        Image.new("RGB", (640, 360), "white").save(self.project / "01.png")
        blocks = [
            _block(0, 18), _block(40, 19, font_size_locked=True), _block(80, 17, manual_font_size=21.5),
            _block(120, 20, font_size_source="manual"), _block(160, 19, font_size_override=22),
            _block(200, 25, manual_font_size=True), _block(240, 0),
        ]
        self._save({"page_image": "01.png", "canvas": [640, 360], "blocks": blocks})
        args = ["calibrate", str(self.project), "--page", "01"]
        with contextlib.redirect_stdout(io.StringIO()), mock.patch.dict(sys.modules, {"rapidocr": None}):
            self.assertEqual(image_ocr.main(args), 0)
            data = self._read()
            self.assertEqual([b["font_size"] for b in data["blocks"][:-1]], [18, 19, 21.5, 20, 22, 25])
            last = data["blocks"][-1]
            self.assertEqual(last["font_size_source"], "fallback")
            self.assertLess(last["font_size_confidence"], 0.5)
            self.assertEqual(last["font_size"], estimate_font_size([Line.from_dict(last["lines"][0])]))
            last["font_size"] = 26.5
            self._save(data)
            self.assertEqual(image_ocr.main(args), 0)
            reviewed = self._read()
            self.assertEqual(reviewed["blocks"][-1]["font_size"], 26.5)
            self.assertTrue(all(b["font_size_source"] == "manual" for b in reviewed["blocks"]))
            self.assertEqual(image_ocr.main(args), 0)
            self.assertEqual(self._read(), reviewed)
            self.assertEqual(image_ocr.main([
                "text-layer", str(self.project), "--page", "01", "--base", "01.png",
                "--out", "svg_output/01.svg", "--font", "Courier New",
            ]), 0)
        svg = ET.parse(self.project / "svg_output/01.svg")
        self.assertEqual([float(t.get("font-size")) for t in svg.findall(".//{*}text")],
                         [18, 19, 21.5, 20, 22, 25, 26.5])

    def test_recalibration_repeats_clustering_until_a_direct_edit(self) -> None:
        page = Image.new("RGB", (640, 360), "white")
        draw = ImageDraw.Draw(page)
        blocks = []
        for y, height in ((10, 16), (50, 17), (90, 17)):
            draw.rectangle((42, y + 2, 111, y + 1 + height), outline="#213D51", width=2)
            blocks.append(_block(y, 0))
        page.save(self.project / "01.png")
        self._save({"page_image": "01.png", "canvas": [640, 360], "blocks": blocks})
        args = ["calibrate", str(self.project), "--page", "01"]
        with contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(image_ocr.main(args), 0)
            initial = self._read()
            self.assertEqual([b["font_size"] for b in initial["blocks"]], [18] * 3)
            self.assertEqual(image_ocr.main(args), 0)
            self.assertEqual(self._read(), initial)
            initial["blocks"][0]["font_size"] = 17.5
            self._save(initial)
            self.assertEqual(image_ocr.main(args), 0)
            edited = self._read()["blocks"][0]
            self.assertEqual((edited["font_size"], edited["font_size_source"]), (17.5, "manual"))

    def test_scan_with_and_without_ink_metrics(self) -> None:
        sample, line = _sample("2025", 32, scale=2)
        page = Image.new("RGB", (1280, 720), "white")
        page.paste(sample, (0, 0))
        page.save(self.project / "01.png")
        engine = mock.Mock()
        w, h = sample.size
        engine.return_value.boxes = [[[0, 0], [w, 0], [w, h], [0, h]]]
        engine.return_value.txts = [line.text]
        engine.return_value.scores = [line.score]
        args = ["scan", str(self.project), "01.png", "--canvas", "640x360"]
        with mock.patch.dict(sys.modules, {"rapidocr": mock.Mock(RapidOCR=lambda: engine)}):
            with contextlib.redirect_stdout(io.StringIO()):
                self.assertEqual(image_ocr.main([*args, "--no-ink-metrics"]), 0)
                legacy = self._read()["blocks"][0]
                self.assertEqual(set(legacy), set(asdict(Block("t01", ""))))
                self.assertEqual(legacy["font_size"], estimate_font_size([line]))
                self.assertEqual(legacy["lines"], [asdict(line)])
                self.assertEqual(image_ocr.main(args), 0)
                data = self._read()
                measured = data["blocks"][0].copy()
                data["blocks"][0]["font_size"] = 33.5
                self._save(data)
                self.assertEqual(image_ocr.main(args), 0)
                self.assertEqual(self._read()["blocks"][0]["font_size"], 33.5)
                saved = self.path.read_bytes()
                engine.return_value.boxes = None
                with contextlib.redirect_stderr(io.StringIO()):
                    self.assertEqual(image_ocr.main(args), 1)
                self.assertEqual(self.path.read_bytes(), saved)
        self.assertEqual(measured["font_size_source"], "ink")
        self.assertAlmostEqual(measured["font_size"], 32, delta=3)
        self.assertEqual(measured["color"], legacy["color"])
        self.assertEqual(measured["lines"], legacy["lines"])
        self.assertEqual(measured["auto_font_size"], measured["font_size"])

    def test_help_and_argument_errors_do_not_write(self) -> None:
        for args in (("--help",), ("calibrate", "--help"), ("scan", "--help")):
            result = self._run(*args)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertIn("usage:", result.stdout)
        for args in (("calibrate", "."), ("calibrate", ".", "--pa", "01"),
                     ("calibrate", ".", "--page", "01", "--unknown"),
                     ("scan", ".", "01.png", "--no-ink")):
            result = self._run(*args)
            self.assertEqual(result.returncode, 2, result.stderr)
            self.assertIn("usage:", result.stderr)
        self.assertEqual(list(self.project.iterdir()), [])

    def test_missing_source_does_not_rewrite_reviewed_json(self) -> None:
        self._save({"page_image": "missing.png", "canvas": [640, 360], "blocks": []})
        before = self.path.read_bytes()
        result = self._run("calibrate", ".", "--page", "01")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("missing.png", result.stderr)
        self.assertEqual(self.path.read_bytes(), before)
