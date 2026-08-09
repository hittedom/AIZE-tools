import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path
from xml.sax.saxutils import escape

HEADERS = ["记录时间", "无尽关数", "原始行", "单路阵型（1→5列）", "算血结果", "尝试候选", "失败原因", "LLM 状态"]


def main():
    source = Path(sys.argv[1])
    output = Path(sys.argv[2])
    records = []
    if source.exists():
        records = [json.loads(line) for line in source.read_text(encoding="utf-8").splitlines() if line.strip()]
    template = Path(os.environ.get("AIZE_XLSX_TEMPLATE", r"C:\Users\hit\.agents\skills\minimax-skills\skills\minimax-xlsx\templates\minimal_xlsx"))
    packer = Path(os.environ.get("AIZE_XLSX_PACKER", r"C:\Users\hit\.agents\skills\minimax-skills\skills\minimax-xlsx\scripts\xlsx_pack.py"))
    if not template.exists() or not packer.exists():
        raise RuntimeError("Set AIZE_XLSX_TEMPLATE and AIZE_XLSX_PACKER to the MiniMax XLSX skill paths")
    with tempfile.TemporaryDirectory(prefix="aize-xlsx-") as temp_dir:
        work = Path(temp_dir) / "workbook"
        shutil.copytree(template, work)
        strings = HEADERS[:]
        rows = []
        for record in records:
            failures = [attempt.get("failures", []) for attempt in record.get("attempts", []) if attempt.get("failures")]
            values = [
                record.get("createdAt", ""),
                str(record.get("endlessRound", "")),
                str(record.get("sourceRow", "")),
                " ".join(record.get("row", [])),
                json.dumps(record.get("calculation", {}), ensure_ascii=False, separators=(",", ":")),
                json.dumps(record.get("attempts", []), ensure_ascii=False, separators=(",", ":")),
                json.dumps(failures, ensure_ascii=False, separators=(",", ":")),
                record.get("llmStatus", "")
            ]
            rows.append(values)
            strings.extend(values)
        index = {value: position for position, value in enumerate(strings)}
        shared = "".join(f"<si><t xml:space=\"preserve\">{escape(value)}</t></si>" for value in strings)
        (work / "xl" / "sharedStrings.xml").write_text(
            f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="{len(strings)}" uniqueCount="{len(strings)}">{shared}</sst>',
            encoding="utf-8"
        )
        sheet_rows = [xml_row(1, HEADERS, index, 4)]
        sheet_rows.extend(xml_row(row_number, values, index, 12 if row_number % 2 == 0 else 0) for row_number, values in enumerate(rows, start=2))
        last_row = max(1, len(rows) + 1)
        widths = [22, 12, 10, 28, 45, 55, 45, 24]
        cols = "".join(f'<col min="{i}" max="{i}" width="{width}" customWidth="1"/>' for i, width in enumerate(widths, start=1))
        worksheet = f'''<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <dimension ref="A1:H{last_row}"/>
  <sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>
  <cols>{cols}</cols>
  <sheetData>{''.join(sheet_rows)}</sheetData>
  <autoFilter ref="A1:H{last_row}"/>
</worksheet>'''
        (work / "xl" / "worksheets" / "sheet1.xml").write_text(worksheet, encoding="utf-8")
        workbook = (work / "xl" / "workbook.xml").read_text(encoding="utf-8")
        workbook = workbook.replace('name="Sheet1"', 'name="待人工复核"')
        (work / "xl" / "workbook.xml").write_text(workbook, encoding="utf-8")
        output.parent.mkdir(parents=True, exist_ok=True)
        environment = {**os.environ, "PYTHONIOENCODING": "utf-8"}
        subprocess.run([sys.executable, str(packer), str(work), str(output)], check=True, env=environment)


def xml_row(number, values, index, style):
    cells = []
    for column, value in enumerate(values, start=1):
        ref = f"{column_name(column)}{number}"
        cells.append(f'<c r="{ref}" t="s" s="{style}"><v>{index[value]}</v></c>')
    return f'<row r="{number}">{"".join(cells)}</row>'


def column_name(number):
    result = ""
    while number:
        number, remainder = divmod(number - 1, 26)
        result = chr(65 + remainder) + result
    return result


if __name__ == "__main__":
    main()
