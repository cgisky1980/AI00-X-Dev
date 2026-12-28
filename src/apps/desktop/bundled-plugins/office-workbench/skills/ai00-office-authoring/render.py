# /// script
# requires-python = ">=3.10"
# dependencies = ["python-docx==1.2.0", "XlsxWriter==3.2.9", "python-pptx==1.0.2"]
# ///

"""Render a project-owned JSON source to an editable Office file."""

import argparse
import json
import shutil
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile

from docx import Document
from pptx import Presentation
from pptx.util import Inches, Pt
from xlsxwriter import Workbook


def word(data, path):
    doc = Document()
    doc.add_heading(data["title"], 0)
    for section in data["sections"]:
        doc.add_heading(section["heading"], level=1)
        for paragraph in section.get("paragraphs", []):
            doc.add_paragraph(paragraph)
        for bullet in section.get("bullets", []):
            doc.add_paragraph(bullet, style="List Bullet")
    doc.save(path)


def excel(data, path):
    if not data["sheets"]:
        raise ValueError("At least one worksheet is required")
    with Workbook(path, {"strings_to_formulas": False, "strings_to_urls": False}) as book:
        header = book.add_format({"bold": True, "bottom": 1})
        for spec in data["sheets"]:
            sheet = book.add_worksheet(spec["name"])
            sheet.freeze_panes(1, 0)
            if sheet.write_row(0, 0, spec["headers"], header) != 0:
                raise ValueError("Worksheet headers exceed Excel limits")
            for row_index, row in enumerate(spec["rows"], 1):
                for column, cell in enumerate(row):
                    if isinstance(cell, dict):
                        formula = cell["formula"]
                        if not formula.startswith("="):
                            raise ValueError("Excel formulas must start with '='")
                        status = sheet.write_formula(row_index, column, formula, None, cell.get("value", 0))
                    else:
                        status = sheet.write(row_index, column, cell)
                    if status != 0:
                        raise ValueError(f"Unable to write cell at row {row_index + 1}, column {column + 1}")
            sheet.autofit(320)


def powerpoint(data, path):
    if not data["slides"]:
        raise ValueError("At least one slide is required")
    deck = Presentation()
    deck.slide_width = Inches(13.3333)
    deck.slide_height = Inches(7.5)
    for spec in data["slides"]:
        slide = deck.slides.add_slide(deck.slide_layouts[5])
        slide.shapes.title.text = spec["title"]
        box = slide.shapes.add_textbox(Inches(0.83), Inches(2), Inches(11.67), Inches(4.8))
        frame = box.text_frame
        frame.word_wrap = True
        for index, line in enumerate(spec.get("body", [])):
            paragraph = frame.add_paragraph() if index else frame.paragraphs[0]
            paragraph.text = line
            paragraph.font.size = Pt(26)
            paragraph.space_after = Pt(14)
        if spec.get("notes"):
            slide.notes_slide.notes_text_frame.text = spec["notes"]
    deck.save(path)


EXPORTERS = {
    ".docx": (word, "word/document.xml"),
    ".xlsx": (excel, "xl/workbook.xml"),
    ".pptx": (powerpoint, "ppt/presentation.xml"),
}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    project = Path.cwd()
    source = args.source.resolve()
    output = args.output.resolve()
    suffix = output.suffix.lower()
    if not source.is_relative_to(project / "work") or source.suffix.lower() != ".json":
        parser.error("source must be a JSON file under work/")
    if not output.is_relative_to(project / "outputs") or suffix not in EXPORTERS:
        parser.error("output must be a .docx, .xlsx or .pptx under outputs/")
    if output.exists():
        parser.error("output already exists; choose a new version")
    data = json.loads(source.read_text(encoding="utf-8-sig"))
    render, main_part = EXPORTERS[suffix]
    output.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=output.parent) as scratch:
        staged = Path(scratch) / output.name
        render(data, staged)
        with ZipFile(staged) as archive:
            if main_part not in archive.namelist() or archive.testzip():
                raise ValueError("Invalid Office archive")
        with staged.open("rb") as original, output.open("xb") as destination:
            try:
                shutil.copyfileobj(original, destination)
            except OSError:
                destination.close()
                output.unlink()
                raise
    print(output.relative_to(project))


if __name__ == "__main__":
    main()
