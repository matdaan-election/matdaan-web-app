"""Read a bounded upload and stream validated source rows to the staging process."""
import contextlib
import csv
import json
import pathlib
import sys
import unicodedata
import zipfile

MAX_ROWS = 50000
MAX_BYTES = 12 * 1024 * 1024
ALIASES = {
    "sr_no": ["serial number", "sr no", "sr_no", "क्रम संख्या", "क्रमांक", "क्र सं"],
    "epic_no": ["epic", "epic no", "epic number", "epic_no", "ईपिक संख्या", "मतदाता पहचान पत्र संख्या"],
    "name_hi": ["name_hi", "name hindi", "मतदाता का नाम", "मतदाता नाम", "नाम"],
    "name_en": ["name_en", "name english", "voter name english"],
    "name_source": ["voter name", "name"],
    "relation_type": ["relation type", "संबंध", "सम्बन्ध का प्रकार"],
    "relation_name_hi": ["relation_name_hi", "संबंधी का नाम", "रिश्तेदार का नाम"],
    "relation_name_en": ["relation_name_en"],
    "relative_source": ["relative name", "relation name"],
    "house_no": ["house no", "house number", "मकान संख्या", "मकान नंबर"],
    "age": ["age", "उम्र", "आयु"],
    "gender": ["gender", "लिंग"],
    "section": ["section", "अनुभाग"],
    "page_no": ["page no", "page number", "पृष्ठ संख्या"],
    "photo_status": ["photo status", "फोटो स्थिति"],
    "part_no": ["part no", "part number", "भाग संख्या"],
}
def clean_header(value):
    return " ".join(unicodedata.normalize("NFC", str(value)).lower().replace(".", "").strip().split())
HEADERS = {clean_header(title): key for key, aliases in ALIASES.items() for title in aliases}

def read_rows(path, fmt, stack):
    if path.stat().st_size > MAX_BYTES:
        raise ValueError()
    if fmt == "csv":
        source = stack.enter_context(path.open(encoding="utf-8-sig", newline=""))
        return csv.reader(source, strict=True)
    if fmt == "xlsx":
        import defusedxml
        import openpyxl
        with zipfile.ZipFile(path) as archive:
            entries = archive.infolist()
            if len(entries) > 600 or sum(entry.file_size for entry in entries) > 64 * 1024**2:
                raise ValueError()
            if any(entry.flag_bits & 1 or "vbaproject" in entry.filename.lower() for entry in entries):
                raise ValueError()
        workbook = openpyxl.load_workbook(stack.enter_context(path.open("rb")), read_only=True, data_only=False, keep_links=False)
        stack.callback(workbook.close)
        sheet = next((workbook[s] for s in ["मतदाता सूची", "Voter List", "Voters"] if s in workbook.sheetnames), None)
        if sheet is None or (sheet.max_column or 0) > 100 or (sheet.max_row or 0) > MAX_ROWS + 10:
            raise ValueError()
        return sheet.iter_rows(values_only=True)
    if fmt == "xls":
        import xlrd
        with path.open("rb") as fh:
            if fh.read(8) != bytes.fromhex("d0cf11e0a1b11ae1"):
                raise ValueError()
        workbook = xlrd.open_workbook(path, on_demand=True)
        stack.callback(workbook.release_resources)
        sheet = next((workbook.sheet_by_name(s) for s in ["मतदाता सूची", "Voter List", "Voters"] if s in workbook.sheet_names()), None)
        if sheet is None or sheet.ncols > 100 or sheet.nrows > MAX_ROWS + 10:
            raise ValueError()
        return (sheet.row_values(i) for i in range(sheet.nrows))
    raise ValueError()

def parse(rows, part_no):
    columns = None
    for line, row in enumerate(rows, 1):
        if line > MAX_ROWS + 10 or len(row) > 100:
            raise ValueError()
        if columns is None:
            keys = [HEADERS.get(clean_header(v)) for v in row]
            if "sr_no" in keys and any(k in keys for k in ("name_en", "name_hi", "name_source")):
                known = [k for k in keys if k]
                if len(set(known)) != len(known):
                    raise ValueError()
                columns = keys
            elif line >= 10:
                raise ValueError()
            continue
        if not any(v is not None and str(v).strip() for v in row):
            continue
        data = {}
        for key, value in zip(columns, row):
            if key is None or value is None or value == "":
                continue
            if isinstance(value, float) and value.is_integer():
                value = int(value)
            value = str(value)
            if len(value) > 512 or value.lstrip().startswith("=") or "\x00" in value:
                raise ValueError()
            if key in ("age", "sr_no", "page_no", "part_no"):
                value = int(value)
                if value < 1 or (key == "age" and value > 125):
                    raise ValueError()
            if key in ("name_source", "relative_source"):
                suffix = "hi" if any("ऀ" <= c <= "ॿ" for c in value) else "en"
                key = ("name_" if key == "name_source" else "relation_name_") + suffix
            if key in data:
                raise ValueError()
            data[key] = value
        if data.pop("part_no", part_no) != part_no or not data.get("sr_no") or not (data.get("name_hi") or data.get("name_en")):
            raise ValueError()
        yield data
    if columns is None:
        raise ValueError()

if __name__ == "__main__":
    try:
        with contextlib.ExitStack() as stack:
            for record in parse(read_rows(pathlib.Path(sys.argv[1]), sys.argv[2], stack), int(sys.argv[3])):
                print(json.dumps(record, ensure_ascii=False))
    except Exception:
        sys.exit(2)
