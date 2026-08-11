from __future__ import annotations

import argparse
import json
import os
import re
import tempfile
import zipfile
from pathlib import Path
from typing import Any
from xml.etree import ElementTree as ET

MAIN_NS = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
REL_NS = "{http://schemas.openxmlformats.org/package/2006/relationships}"
DOC_REL_NS = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}"


def workbook_parts(archive: zipfile.ZipFile) -> tuple[list[str], str, list[str]]:
    shared: list[str] = []
    if "xl/sharedStrings.xml" in archive.namelist():
        root = ET.fromstring(archive.read("xl/sharedStrings.xml"))
        shared = ["".join(node.text or "" for node in item.iter(f"{MAIN_NS}t")) for item in root.findall(f"{MAIN_NS}si")]
    workbook = ET.fromstring(archive.read("xl/workbook.xml"))
    relationships = ET.fromstring(archive.read("xl/_rels/workbook.xml.rels"))
    targets = {item.attrib["Id"]: item.attrib["Target"] for item in relationships.findall(f"{REL_NS}Relationship")}
    sheets: list[str] = []
    sheet_path = ""
    for sheet in workbook.find(f"{MAIN_NS}sheets") or []:
        sheets.append(sheet.attrib["name"])
        if not sheet_path:
            target = targets[sheet.attrib[f"{DOC_REL_NS}id"]].replace("\\", "/")
            sheet_path = target.lstrip("/") if target.startswith("/") else target if target.startswith("xl/") else f"xl/{target.lstrip('./')}"
    if not sheet_path:
        raise RuntimeError("Workbook has no worksheets")
    return shared, sheet_path, sheets


def cell_value(cell: ET.Element, shared: list[str]) -> str:
    value = cell.find(f"{MAIN_NS}v")
    raw = "" if value is None or value.text is None else value.text
    kind = cell.attrib.get("t")
    if kind == "s" and raw:
        return shared[int(raw)]
    if kind == "inlineStr":
        inline = cell.find(f"{MAIN_NS}is")
        return "" if inline is None else "".join(node.text or "" for node in inline.iter(f"{MAIN_NS}t"))
    return raw


def read_rows(filename: Path, row_number: int | None, limit: int, only_blank: bool, after_row: int, require_solution: bool) -> dict[str, Any]:
    with zipfile.ZipFile(filename) as archive:
        shared, sheet_path, sheets = workbook_parts(archive)
        rows: list[dict[str, Any]] = []
        dimension = None
        with archive.open(sheet_path) as stream:
            for _, element in ET.iterparse(stream, events=("end",)):
                tag = element.tag.rsplit("}", 1)[-1]
                if tag == "dimension":
                    dimension = element.attrib.get("ref")
                if tag != "row":
                    continue
                current = int(element.attrib.get("r", "0"))
                if current <= 1 or row_number is not None and current != row_number or row_number is None and current <= after_row:
                    element.clear()
                    continue
                values: dict[str, str] = {}
                for cell in element.findall(f"{MAIN_NS}c"):
                    ref = cell.attrib.get("r", "")
                    column = re.match(r"[A-Z]+", ref)
                    if column and column.group(0) in {"A", "B", "C", "F", "G"}:
                        values[column.group(0)] = cell_value(cell, shared).strip()
                if (not only_blank or not values.get("F", "")) and (not require_solution or values.get("B", "")):
                    rows.append({"row": current, **{column: values.get(column, "") for column in ("A", "B", "C", "F", "G")}})
                element.clear()
                if row_number is not None or len(rows) >= limit:
                    break
    return {"file": str(filename.resolve()), "sheets": sheets, "dimension": dimension, "rows": rows}


def replace_cell(xml: str, row: int, column: str, value: int | None) -> str:
    reference = f"{column}{row}"
    cell_pattern = re.compile(
        rf'<c(?=[^>]*\br="{re.escape(reference)}")[^>]*?/>|<c(?=[^>]*\br="{re.escape(reference)}")[^>]*>.*?</c>',
        re.DOTALL,
    )
    match = cell_pattern.search(xml)
    if match:
        opening = re.match(r"<c([^>]*?)(?:/?>)", match.group(0), re.DOTALL)
        attributes = re.sub(r'\s+t="[^"]*"', "", opening.group(1) if opening else f' r="{reference}"')
        replacement = f"<c{attributes}/>" if value is None else f"<c{attributes}><v>{int(value)}</v></c>"
        return f"{xml[:match.start()]}{replacement}{xml[match.end():]}"
    row_pattern = re.compile(rf'(<row(?=[^>]*\br="{row}")[^>]*>)(.*?)(</row>)', re.DOTALL)
    row_match = row_pattern.search(xml)
    if not row_match:
        raise RuntimeError(f"Worksheet row {row} was not found")
    replacement = f'<c r="{reference}"/>' if value is None else f'<c r="{reference}"><v>{int(value)}</v></c>'
    body = f"{row_match.group(2)}{replacement}"
    return f"{xml[:row_match.start()]}{row_match.group(1)}{body}{row_match.group(3)}{xml[row_match.end():]}"


def update_workbook(filename: Path, updates_file: Path, output: Path | None) -> dict[str, Any]:
    updates = json.loads(updates_file.read_text(encoding="utf-8-sig"))
    if not isinstance(updates, list):
        raise RuntimeError("Updates JSON must be an array")
    target = output or filename
    target.parent.mkdir(parents=True, exist_ok=True)
    descriptor, temporary_name = tempfile.mkstemp(prefix=f".{target.stem}-", suffix=target.suffix, dir=target.parent)
    os.close(descriptor)
    temporary = Path(temporary_name)
    try:
        with zipfile.ZipFile(filename) as source:
            _, sheet_path, sheets = workbook_parts(source)
            sheet_xml = source.read(sheet_path).decode("utf-8")
            for update in updates:
                row = int(update["row"])
                stored = int(update["stored"])
                if stored not in (0, 1):
                    raise RuntimeError(f"Invalid stored flag for row {row}")
                sun = update.get("sun")
                if stored and (sun is None or int(sun) < 0):
                    raise RuntimeError(f"Stored row {row} requires a non-negative sun value")
                sheet_xml = replace_cell(sheet_xml, row, "F", stored)
                sheet_xml = replace_cell(sheet_xml, row, "G", int(sun) if stored else None)
            with zipfile.ZipFile(temporary, "w") as destination:
                for info in source.infolist():
                    data = sheet_xml.encode("utf-8") if info.filename == sheet_path else source.read(info.filename)
                    destination.writestr(info, data)
        with zipfile.ZipFile(temporary) as check:
            bad = check.testzip()
            if bad:
                raise RuntimeError(f"Corrupt ZIP entry after update: {bad}")
            _, _, output_sheets = workbook_parts(check)
            if output_sheets != sheets:
                raise RuntimeError("Worksheet names changed during update")
        os.replace(temporary, target)
    finally:
        temporary.unlink(missing_ok=True)
    return {"file": str(target.resolve()), "updated": len(updates), "sheets": sheets}


def validate_workbook(filename: Path) -> dict[str, Any]:
    with zipfile.ZipFile(filename) as archive:
        bad = archive.testzip()
        shared, sheet_path, sheets = workbook_parts(archive)
        count = 0
        with archive.open(sheet_path) as stream:
            for _, element in ET.iterparse(stream, events=("end",)):
                if element.tag == f"{MAIN_NS}row":
                    count += 1
                    element.clear()
    return {"file": str(filename.resolve()), "ok": bad is None, "badEntry": bad, "sheets": sheets, "rowsIncludingHeader": count, "sharedStrings": len(shared)}


def main() -> None:
    parser = argparse.ArgumentParser()
    commands = parser.add_subparsers(dest="command", required=True)
    read = commands.add_parser("read")
    read.add_argument("workbook", type=Path)
    read.add_argument("--row", type=int)
    read.add_argument("--limit", type=int, default=1)
    read.add_argument("--all", action="store_true")
    read.add_argument("--after-row", type=int, default=1)
    read.add_argument("--require-solution", action="store_true")
    update = commands.add_parser("update")
    update.add_argument("workbook", type=Path)
    update.add_argument("updates", type=Path)
    update.add_argument("--output", type=Path)
    validate = commands.add_parser("validate")
    validate.add_argument("workbook", type=Path)
    arguments = parser.parse_args()
    if arguments.command == "read":
        result = read_rows(arguments.workbook, arguments.row, max(1, arguments.limit), not arguments.all, max(1, arguments.after_row), arguments.require_solution)
    elif arguments.command == "update":
        result = update_workbook(arguments.workbook, arguments.updates, arguments.output)
    else:
        result = validate_workbook(arguments.workbook)
    print(json.dumps(result, ensure_ascii=True))


if __name__ == "__main__":
    main()
