"""读书 PPT 渲染质量检查（AC-12-5、AC-12-10）。

AC-12-5：幻灯片页数等于大纲页数。
AC-12-10：每个文本框估算行数 × 行高 <= 内容区高度（框高减去上下内边距）。
东亚宽字符和歧义宽度按 1em，其余 0.5em。未关 word_wrap 时按宽度折行。
行距未写按字号的 100%；字号未写按 18pt。表格用单元格边距。段前段后距计入高度。
字体嵌入、Noto Sans CJK 回退，以及 PowerPoint / WPS 抽查，不在通过条件里。
--self-test 用代码生成的示例页，文本只有「示例 / 要点」，没有用户内容。
"""

from __future__ import annotations

import argparse
import contextlib
import io
import json
import sys
import tempfile
import unicodedata
from dataclasses import asdict, dataclass
from pathlib import Path

from pptx import Presentation
from pptx.enum.shapes import MSO_SHAPE_TYPE
from pptx.exc import PythonPptxError
from pptx.oxml.ns import qn
from pptx.util import Emu, Length, Pt

DEFAULT_FONT_EMU = 18 * 12700  # 未写字号时 python-pptx 所述的通常值
A_BR = qn("a:br")


@dataclass(frozen=True)
class BoxMeasure:
    slide: int
    shape: str
    lines: int
    estimated_emu: int
    content_emu: int
    box_emu: int
    line_height_emu: int | None
    spacing_emu: int
    assumed_default_font: bool

    @property
    def fits(self) -> bool:
        return self.estimated_emu <= self.content_emu


@dataclass
class Report:
    slides: int
    outline: int | None
    boxes: list[BoxMeasure]

    @property
    def pages_ok(self) -> bool | None:
        if self.outline is None:
            return None
        return self.slides == self.outline

    @property
    def issues(self) -> list[BoxMeasure]:
        return [box for box in self.boxes if not box.fits]

    @property
    def fit_ok(self) -> bool:
        return not self.issues

    @property
    def assumed_default_font_boxes(self) -> int:
        return sum(1 for box in self.boxes if box.assumed_default_font)

    @property
    def ok(self) -> bool:
        return self.fit_ok and self.pages_ok is not False


def load_outline_count(path: Path) -> int:
    """页面数组，或带 outline 数组的对象（openapi 的 PptProject）。"""
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        raise ValueError(f"大纲 JSON 无法解析: {exc}") from exc
    if isinstance(data, list):
        return len(data)
    if isinstance(data, dict) and isinstance(data.get("outline"), list):
        return len(data["outline"])
    raise ValueError("大纲 JSON 需为页面数组，或带 outline 数组的对象")


def check_pptx(path: Path, outline_count: int | None = None) -> Report:
    if outline_count is not None and outline_count < 0:
        raise ValueError("大纲页数不能为负")
    try:
        presentation = Presentation(str(path))
    except (PythonPptxError, OSError) as exc:
        raise ValueError(f"无法打开 pptx: {exc}") from exc
    boxes: list[BoxMeasure] = []
    for index, slide in enumerate(presentation.slides, start=1):
        boxes.extend(_slide_boxes(slide, index))
    return Report(slides=len(presentation.slides), outline=outline_count, boxes=boxes)


def _slide_boxes(slide, slide_number: int) -> list[BoxMeasure]:
    found: list[BoxMeasure] = []

    def walk(shapes) -> None:
        for shape in shapes:
            if shape.shape_type == MSO_SHAPE_TYPE.GROUP:
                walk(shape.shapes)
                continue
            if getattr(shape, "has_table", False):
                found.extend(_table_boxes(shape, slide_number))
                continue
            if getattr(shape, "has_text_frame", False):
                box = _measure(
                    shape.text_frame, int(shape.width), int(shape.height), slide_number, shape.name or "text-box", None
                )
                if box is not None:
                    found.append(box)

    walk(slide.shapes)
    return found


def _table_boxes(shape, slide_number: int) -> list[BoxMeasure]:
    table = shape.table
    found: list[BoxMeasure] = []
    seen: set[int] = set()
    for row_index, row in enumerate(table.rows):
        for col_index, cell in enumerate(row.cells):
            if id(cell._tc) in seen or cell.is_spanned:
                continue
            seen.add(id(cell._tc))
            grid = min(int(cell._tc.get("gridSpan") or 1), len(table.columns) - col_index)
            span = min(int(cell._tc.get("rowSpan") or 1), len(table.rows) - row_index)
            width = sum(int(table.columns[col_index + offset].width) for offset in range(grid))
            height = sum(int(table.rows[row_index + offset].height) for offset in range(span))
            insets = (int(cell.margin_left), int(cell.margin_right), int(cell.margin_top), int(cell.margin_bottom))
            label = f"{shape.name or 'table'} r{row_index + 1}c{col_index + 1}"
            box = _measure(cell.text_frame, width, height, slide_number, label, insets)
            if box is not None:
                found.append(box)
    return found


def _measure(text_frame, width: int, height: int, slide_number: int, name: str, insets) -> BoxMeasure | None:
    if text_frame.text.strip() == "":
        return None
    if insets is None:
        insets = (
            int(text_frame.margin_left),
            int(text_frame.margin_right),
            int(text_frame.margin_top),
            int(text_frame.margin_bottom),
        )
    left, right, top, bottom = insets
    usable = max(1, width - left - right)
    content = max(0, height - top - bottom)
    wrap = text_frame.word_wrap is not False
    lines = estimated = spacing = 0
    assumed = False
    heights: list[int] = []
    for paragraph in text_frame.paragraphs:
        count, line_height, extra, used_default = _paragraph(paragraph, usable, wrap)
        lines += count
        estimated += count * line_height + extra
        spacing += extra
        heights.append(line_height)
        assumed = assumed or used_default
    uniform = heights[0] if heights and spacing == 0 and all(item == heights[0] for item in heights) else None
    return BoxMeasure(slide_number, name, lines, estimated, content, height, uniform, spacing, assumed)


def _paragraph(paragraph, usable: int, wrap: bool) -> tuple[int, int, int, bool]:
    props = paragraph._p.pPr
    default = _sz_emu(props.defRPr) if props is not None and props.defRPr is not None else None
    sized: list[tuple[str, int]] = []
    assumed = False
    fonts: list[int] = []
    for child in paragraph._p.content_children:
        if child.tag == A_BR:
            sized.append(("\v", default or DEFAULT_FONT_EMU))
            continue
        size = _sz_emu(getattr(child, "rPr", None))
        if size is None:
            size = default if default is not None else DEFAULT_FONT_EMU
            if default is None and (child.text or "").strip():
                assumed = True
        if (child.text or "").strip():
            fonts.append(size)
        sized.append((child.text or "", size))
    font_emu = max(fonts) if fonts else (default if default is not None else DEFAULT_FONT_EMU)
    line_height = _line_height(paragraph, font_emu)
    extra = int(paragraph.space_before or 0) + int(paragraph.space_after or 0)
    if not wrap:
        return paragraph.text.count("\v") + 1, line_height, extra, assumed
    count, used = 1, 0
    for text, size in sized:
        for char in text:
            if char == "\v":
                count, used = count + 1, 0
                continue
            glyph = int(size * _glyph_em(char))
            if glyph <= 0:
                continue
            if used > 0 and used + glyph > usable:
                count, used = count + 1, glyph
            else:
                used += glyph
    return count, line_height, extra, assumed


def _sz_emu(run_props) -> int | None:
    if run_props is None or run_props.sz is None:
        return None
    return int(run_props.sz) * 127


def _line_height(paragraph, font_emu: int) -> int:
    spacing = paragraph.line_spacing
    if isinstance(spacing, Length):
        return max(int(spacing), 0)
    if isinstance(spacing, (int, float)):
        return max(int(round(font_emu * float(spacing))), 0)
    return font_emu


def _glyph_em(char: str) -> float:
    if char == "\t":
        return 2.0
    if unicodedata.east_asian_width(char) in ("W", "F", "A"):
        return 1.0
    return 0.5


def _emu(value: int) -> str:
    return f"{value / 12700:.2f}pt ({value} EMU)"


def format_report(report: Report) -> str:
    if report.pages_ok is None:
        pages = "AC-12-5 页数: 未检查（没有大纲页数）"
    elif report.pages_ok:
        pages = f"AC-12-5 页数: 通过（幻灯片 {report.slides}，大纲 {report.outline}）"
    else:
        pages = f"AC-12-5 页数: 失败（幻灯片 {report.slides}，大纲 {report.outline}）"
    fit = (
        f"AC-12-10 文本框: 通过（检查 {len(report.boxes)} 个）"
        if report.fit_ok
        else f"AC-12-10 文本框: 失败（检查 {len(report.boxes)} 个，超出 {len(report.issues)} 个）"
    )
    lines = [pages, fit]
    if report.assumed_default_font_boxes:
        lines.append(f"注: {report.assumed_default_font_boxes} 个文本框有未写明的字号，按 18pt 估算")
    for box in report.issues:
        if box.line_height_emu is not None:
            detail = f"估算 {box.lines} 行 × 行高 {_emu(box.line_height_emu)} = {_emu(box.estimated_emu)}"
        else:
            detail = f"估算 {box.lines} 行，合计 {_emu(box.estimated_emu)}，段前段后 {_emu(box.spacing_emu)}"
        lines.append(f"  第 {box.slide} 页 [{box.shape}]: {detail}，大于内容区 {_emu(box.content_emu)}，框高 {_emu(box.box_emu)}")
    return "\n".join(lines)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="pptx_check", description="AC-12-5 页数与 AC-12-10 文本框高度")
    parser.add_argument("pptx", nargs="?", type=Path)
    parser.add_argument("--outline-count", type=int)
    parser.add_argument("--outline", type=Path, help="页面数组，或带 outline 数组的 JSON")
    parser.add_argument("--self-test", action="store_true")
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args(argv)
    if args.self_test:
        self_test()
        print("self-test PASS")
        return 0
    if args.pptx is None:
        parser.error("需要 pptx 路径")
    if (args.outline_count is None) == (args.outline is None):
        parser.error("需要且只能传一个：--outline-count 或 --outline")
    try:
        outline = args.outline_count if args.outline is None else load_outline_count(args.outline)
        report = check_pptx(args.pptx, outline)
    except ValueError as exc:
        print(str(exc), file=sys.stderr)
        return 2
    if args.json:
        payload = asdict(report)
        payload.update(ok=report.ok, pages_ok=report.pages_ok, fit_ok=report.fit_ok)
        payload["issues"] = [asdict(box) for box in report.issues]
        print(json.dumps(payload, ensure_ascii=False, indent=2))
    else:
        print(format_report(report))
    return 0 if report.ok else 1


def self_test() -> None:
    """示例页覆盖页数一致、刚好放下、差 1 EMU 溢出、折行、双倍行距和大纲 JSON。"""
    emu = DEFAULT_FONT_EMU

    def new():
        presentation = Presentation()
        presentation.slide_width = Emu(12192000)
        presentation.slide_height = Emu(6858000)
        return presentation

    def add_slide(presentation):
        return presentation.slides.add_slide(presentation.slide_layouts[6])

    def add_box(target, text, width, height, pt=18, spacing=None, before=None):
        shape = target.shapes.add_textbox(Emu(0), Emu(0), Emu(width), Emu(height))
        frame = shape.text_frame
        frame.word_wrap = True
        frame.margin_left = frame.margin_right = frame.margin_top = frame.margin_bottom = Emu(0)
        frame.clear()
        for index, line in enumerate(text.split("\n") if text else [""]):
            paragraph = frame.paragraphs[0] if index == 0 else frame.add_paragraph()
            if spacing is not None:
                paragraph.line_spacing = spacing
            if before is not None:
                paragraph.space_before = before
            if not line:
                continue
            run = paragraph.add_run()
            run.text = line
            if pt is not None:
                run.font.size = Pt(pt)
                run.font.name = "Noto Sans CJK SC"
        return shape

    def save(presentation, folder: Path, name: str) -> Path:
        path = folder / name
        presentation.save(path)
        return path

    with tempfile.TemporaryDirectory() as tmp:
        folder = Path(tmp)
        fitting = new()
        for title in ("示例标题", "要点甲", "要点乙"):
            add_box(add_slide(fitting), title, emu * 8, emu * 2)
        fit_path = save(fitting, folder, "fit.pptx")
        fit = check_pptx(fit_path, 3)
        assert fit.ok and fit.slides == 3 and len(fit.boxes) == 3, format_report(fit)
        assert check_pptx(fit_path, 4).pages_ok is False

        exact = new()
        add_box(add_slide(exact), "中", emu, emu, spacing=1.0)
        exact_report = check_pptx(save(exact, folder, "exact.pptx"), 1)
        assert exact_report.ok and exact_report.boxes[0].estimated_emu == exact_report.boxes[0].content_emu == emu

        short = new()
        add_box(add_slide(short), "中", emu, emu - 1)
        short_path = save(short, folder, "short.pptx")
        short_report = check_pptx(short_path, 1)
        assert not short_report.fit_ok
        assert short_report.issues[0].estimated_emu == emu and short_report.issues[0].content_emu == emu - 1

        wrapped = new()
        add_box(add_slide(wrapped), "中中", emu, emu * 2)
        wrapped_report = check_pptx(save(wrapped, folder, "wrap.pptx"), 1)
        assert wrapped_report.ok and wrapped_report.boxes[0].lines == 2 and wrapped_report.boxes[0].estimated_emu == emu * 2

        doubled = new()
        add_box(add_slide(doubled), "中", emu, emu, spacing=2.0)
        assert check_pptx(save(doubled, folder, "double.pptx"), 1).issues[0].estimated_emu == emu * 2

        spaced = new()
        add_box(add_slide(spaced), "中", emu, emu, before=Pt(18))
        spaced_report = check_pptx(save(spaced, folder, "spaced.pptx"), 1)
        assert spaced_report.issues[0].estimated_emu == emu * 2 and spaced_report.issues[0].spacing_emu == emu

        table_deck = new()
        table_slide = add_slide(table_deck)
        graphic = table_slide.shapes.add_table(1, 1, Emu(0), Emu(0), Emu(emu), Emu(emu))
        graphic.table.columns[0].width = graphic.table.rows[0].height = Emu(emu)
        cell = graphic.table.cell(0, 0)
        cell.margin_left = cell.margin_right = cell.margin_top = cell.margin_bottom = Emu(0)
        cell.text_frame.word_wrap = True
        cell.text_frame.clear()
        run = cell.text_frame.paragraphs[0].add_run()
        run.text, run.font.size, run.font.name = "表", Pt(18), "Noto Sans CJK SC"
        table_report = check_pptx(save(table_deck, folder, "table.pptx"), 1)
        assert table_report.ok and table_report.boxes[0].estimated_emu == emu, format_report(table_report)

        outline = folder / "outline.json"
        page = {"title": "示例标题", "points": ["要点甲", "要点乙"]}
        outline.write_text(json.dumps({"outline": [page, page, page]}, ensure_ascii=False), encoding="utf-8")
        pages = folder / "pages.json"
        pages.write_text(json.dumps([page]), encoding="utf-8")
        assert load_outline_count(outline) == 3 and load_outline_count(pages) == 1
        sink = io.StringIO()
        with contextlib.redirect_stdout(sink):
            assert main([str(fit_path), "--outline", str(outline)]) == 0
            assert main([str(fit_path), "--outline-count", "2"]) == 1
            assert main([str(short_path), "--outline-count", "1"]) == 1


if __name__ == "__main__":
    sys.exit(main())
