"""Independent checks for small synthetic Student Directory downloads only."""
import io
import json
import sys
import zipfile
from xml.etree import ElementTree as ET

archive = zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read(2_000_001)))
entries = archive.infolist()
assert len(entries) <= 32 and len(set(archive.namelist())) == len(entries)
assert sum(e.file_size for e in entries) <= 4_000_000
for entry in entries:
    assert entry.filename.endswith((".xml", ".rels"))
    assert not entry.filename.startswith("/") and ".." not in entry.filename.split("/")
    data = archive.read(entry)
    assert b"<!" not in data and b"\x00" not in data
    assert b'TargetMode="External"' not in data
    ET.fromstring(data)

def xml(path):
    return ET.fromstring(archive.read(path))

ns = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
assert [s.get("name") for s in xml("xl/workbook.xml").iter(ns+"sheet")] == ["Student Directory"]
assert xml("docProps/core.xml").findtext("{http://purl.org/dc/elements/1.1/}creator") == "Captain Campus"
sheet = xml("xl/worksheets/sheet1.xml")
assert sheet.find(".//"+ns+"f") is None
pane = sheet.find(".//"+ns+"pane")
assert pane.get("state") == "frozen" and pane.get("ySplit") == "1"
assert [float(c.get("width")) for c in sheet.iter(ns+"col")] == [32,36,18,16,29,16,32,24,25]
strings = [s.findtext(ns+"t") for s in xml("xl/sharedStrings.xml")]
styles = xml("xl/styles.xml")
formats = {f.get("numFmtId"): f.get("formatCode") for f in styles.iter(ns+"numFmt")}
rows, types = [], {}
for index, row in enumerate(sheet.iter(ns+"row"), 1):
    values = []
    for col, cell in zip("ABCDEFGHI", row, strict=True):
        ref = col + str(index)
        assert cell.get("r") == ref
        style = styles.find(ns+"cellXfs")[int(cell.get("s"))]
        fmt = style.get("numFmtId")
        assert (formats[fmt] == "yyyy-mm-dd hh:mm:ss" if col == "I" else fmt == "49")
        align = style.find(ns+"alignment")
        assert align.get("vertical") == "top" and align.get("wrapText") == "1"
        if index == 1:
            font = styles.find(ns+"fonts")[int(style.get("fontId"))]
            fill = styles.find(ns+"fills")[int(style.get("fillId"))]
            assert font.find(ns+"b") is not None and font.find(ns+"color").get("rgb") == "FFFFFFFF"
            assert fill.find(".//"+ns+"fgColor").get("rgb") == "FF172554"
        value = cell.findtext(ns+"v")
        kind = types[ref] = cell.get("t", "n")
        if value:
            assert kind == "s" or (kind == "n" and col == "I")
            value = strings[int(value)] if kind == "s" else float(value)
        values.append(value)
    rows.append(values)
assert sheet.find(ns+"autoFilter").get("ref") == "A1:I" + str(len(rows))
print(json.dumps(dict(rows=rows, types=types)))
