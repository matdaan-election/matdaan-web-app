"""Read a bounded upload and stream validated source rows to the staging process."""
import contextlib
import hashlib
from collections import OrderedDict, deque
import csv
import json
import pathlib
import re
import sqlite3
import tempfile
import sys
import unicodedata
import zipfile
from xml.parsers import expat

MAX_ROWS = 350000
MAX_BYTES = 64 * 1024 * 1024
ALIASES = {
    "sr_no": ["serial number", "sr no", "sr_no", "क्रम संख्या", "क्रमांक", "क्र सं", "क्र.सं.", "क्र.सं"],
    "epic_no": ["epic", "epic no", "epic number", "epic_no", "ईपिक संख्या", "मतदाता पहचान पत्र संख्या", "मतदाता पहचान पत्र सं.", "मतदाता पहचान पत्र सं. (EPIC)"],
    "name_hi": ["name_hi", "name hindi", "मतदाता का नाम", "मतदाता नाम", "नाम"],
    "name_en": ["name_en", "name english", "voter name english", "मतदाता का नाम (English)"],
    "name_source": ["voter name", "name"],
    "relation_type": ["relation type", "संबंध", "संबंध प्रकार", "सम्बन्ध का प्रकार", "सम्बन्ध प्रकार"],
    "relation_name_hi": ["relation_name_hi", "संबंधी का नाम", "रिश्तेदार का नाम"],
    "relation_name_en": ["relation_name_en", "संबंधी का नाम (English)", "रिश्तेदार का नाम (English)"],
    "relative_source": ["relative name", "relation name"],
    "house_no": ["house no", "house number", "मकान संख्या", "मकान नंबर"],
    "age": ["age", "उम्र", "आयु"],
    "age_group": ["age group", "आयु वर्ग"],
    "gender": ["gender", "लिंग"],
    "section": ["section", "अनुभाग"],
    "address": ["address", "residential address", "voter address", "पता", "मतदाता का पता"],
    "page_no": ["page no", "page number", "पृष्ठ संख्या", "पृष्ठ सं.", "पृष्ठ सं"],
    "photo_status": ["photo status", "फोटो स्थिति"],
    "part_no": ["part no", "part number", "भाग संख्या"],
    "constituency": ["constituency", "vidhan sabha", "विधानसभा"],
    "state": ["state", "राज्य"],
    "lok_sabha": ["lok sabha", "लोकसभा"],
    "polling_station_name": ["polling station", "polling station name", "मतदान स्थल का नाम", "मतदान केंद्र"],
    "polling_station_address": ["polling station address", "polling address", "मतदान स्थल का पता"],
}
META = ("constituency", "state", "lok_sabha", "polling_station_name", "polling_station_address")
def clean_header(value):
    return " ".join(unicodedata.normalize("NFC", str(value)).lower().replace(".", "").strip().split())
HEADERS = {clean_header(title): key for key, aliases in ALIASES.items() for title in aliases}

# The App Ready workbook uses bilingual labels. Resolve the exact English
# suffix first to keep Hindi and English name columns distinct.
APP_READY = {
    "part no":"part_no", "serial no":"sr_no", "epic no":"epic_no",
    "voter name hindi":"name_hi", "voter name english":"name_en",
    "relative name hindi":"relation_name_hi", "relative name english":"relation_name_en",
    "relation":"relation_type", "age":"age", "age group":"age_group", "gender":"gender",
    "house no":"house_no", "address / section":"section", "page no":"page_no",
    "booth / polling station":"polling_station_name", "ward":"ward",
    "prabhag":"prabhag", "gat":"gat", "village":"village", "society / colony":"colony"
}
def column_key(value):
    label = clean_header(value)
    suffix = re.search(r"\(([^()]*)\)$", label)
    return APP_READY.get(suffix[1], HEADERS.get(label)) if suffix else HEADERS.get(label)

def pick_sheet(names):
    for candidate in ("Voter_List", "मतदाता सूची", "Voter List", "Voters"):
        if candidate in names:
            return candidate
    for name in names:
        if "मतदाता" in name or "voter" in name.lower():
            return name
    if len(names) == 1:
        return names[0]
    return None

def tracked_rows(rows, sheet, total=None):
    if "--progress" not in sys.argv[4:]:
        yield from rows
        return
    count = 0
    def notify():
        print(json.dumps({"sheet": sheet, "read": count, "total": total}), file=sys.stderr, flush=True)
    notify()
    for count, row in enumerate(rows, 1):
        if count % 2000 == 0:
            notify()
        yield row
    notify()

class UseStandardReader(Exception):
    """The sheet uses a feature that needs openpyxl's full cell decoder."""


def inline_rows(archive, sheet):
    pending = deque()
    row = None
    row_number = 0
    previous = 0
    column = -1
    kind = None
    text_parts = []
    collecting = False
    in_data = False
    formula = False
    coord = re.compile(r"([A-Z]{1,3})([0-9]+)\Z")
    index_cache = {}

    def begin(name, attrs):
        nonlocal row, row_number, column, kind, collecting, in_data, formula
        if name == "sheetData":
            in_data = True
        if not in_data:
            return
        if name == "row":
            row_number = int(attrs.get("r", previous + 1))
            if not previous < row_number <= 350010:
                raise ValueError("Invalid worksheet row")
            row = []
        elif name == "c" and row is not None:
            ref = coord.fullmatch(attrs.get("r", ""))
            if not ref or int(ref[2]) != row_number:
                raise UseStandardReader()
            letters = ref[1]
            if letters not in index_cache:
                index = 0
                for char in letters:
                    index = index * 26 + ord(char) - 64
                index_cache[letters] = index - 1
            column = index_cache[letters]
            if not len(row) <= column < 100:
                raise UseStandardReader()
            kind = attrs.get("t", "n")
            if kind not in ("n", "inlineStr", "str"):
                raise UseStandardReader()
            text_parts.clear()
            formula = False
        elif kind is not None:
            if name == "f":
                formula = True
            elif name in ("rPh", "extLst"):
                raise UseStandardReader()
            elif name in ("t", "v"):
                collecting = True

    def chars(value):
        if collecting:
            text_parts.append(value)

    def end(name):
        nonlocal row, kind, collecting, previous, in_data
        if name in ("t", "v"):
            collecting = False
        elif name == "c" and kind is not None:
            value = "".join(text_parts)
            if formula:
                value = "="
            elif kind == "n" and value:
                value = float(value) if any(c in value for c in ".Ee") else int(value)
            row.extend([None] * (column - len(row)))
            row.append(value if value != "" else None)
            kind = None
        elif name == "row" and row is not None:
            pending.append((row_number - previous - 1, row))
            previous = row_number
            row = None
        elif name == "sheetData":
            in_data = False

    def reject_doctype(*_args):
        raise ValueError("Unsupported XML document type")

    parser = expat.ParserCreate()
    parser.buffer_text = True
    parser.StartDoctypeDeclHandler = reject_doctype
    parser.StartElementHandler = begin
    parser.EndElementHandler = end
    parser.CharacterDataHandler = chars
    yielded = 0
    try:
        with archive.open(sheet._worksheet_path) as stream:
            while True:
                block = stream.read(128 * 1024)
                parser.Parse(block, not block)
                while pending:
                    blanks, values = pending.popleft()
                    for _ in range(blanks):
                        yielded += 1
                        yield ()
                    yielded += 1
                    yield values
                if not block:
                    break
        if yielded == 0 and sheet.max_row:
            raise UseStandardReader()
    except UseStandardReader:
        yield from sheet.iter_rows(min_row=yielded + 1, values_only=True)

def read_rows(path, fmt, stack):
    if path.stat().st_size > MAX_BYTES:
        raise ValueError()
    if fmt == "csv":
        source = stack.enter_context(path.open(encoding="utf-8-sig", newline=""))
        return tracked_rows(csv.reader(source, strict=True), "Voter list")
    if fmt == "xlsx":
        import defusedxml
        import openpyxl
        with zipfile.ZipFile(path) as archive:
            entries = archive.infolist()
            if len(entries) > 600 or sum(entry.file_size for entry in entries) > 640 * 1024**2:
                raise ValueError()
            if any(entry.flag_bits & 1 or "vbaproject" in entry.filename.lower() for entry in entries):
                raise ValueError()
        workbook = openpyxl.load_workbook(stack.enter_context(path.open("rb")), read_only=True, data_only=False, keep_links=False)
        stack.callback(workbook.close)
        sheet_name = pick_sheet(workbook.sheetnames)
        sheet = workbook[sheet_name] if sheet_name else None
        if sheet is None or (sheet.max_column or 0) > 100 or (sheet.max_row or 0) > MAX_ROWS + 10:
            raise ValueError()
        rows = sheet.iter_rows(values_only=True)
        # App Ready exports use inline text. Keep openpyxl for shared strings and styled dates.
        if (sheet.title == "Voter_List" and not workbook._date_formats and
                not workbook._timedelta_formats and "xl/sharedStrings.xml" not in workbook._archive.namelist()):
            rows = inline_rows(workbook._archive, sheet)
        return tracked_rows(rows, sheet.title, sheet.max_row)
    if fmt == "xls":
        import xlrd
        with path.open("rb") as fh:
            if fh.read(8) != bytes.fromhex("d0cf11e0a1b11ae1"):
                raise ValueError()
        workbook = xlrd.open_workbook(path, on_demand=True)
        stack.callback(workbook.release_resources)
        sheet_name = pick_sheet(workbook.sheet_names())
        sheet = workbook.sheet_by_name(sheet_name) if sheet_name else None
        if sheet is None or sheet.ncols > 100 or sheet.nrows > MAX_ROWS + 10:
            raise ValueError()
        return tracked_rows((sheet.row_values(i) for i in range(sheet.nrows)), sheet.name, sheet.nrows)
    raise ValueError()

def classify(key):
    low = clean_header(key)
    folded = key.replace(" ", "")
    if "विधानसभाक्रमांक" in folded or "ac number" in low or low in ("ac no", "ac"):
        return "ac_number"
    if "विधानसभा" in folded or "vidhan sabha" in low or low == "constituency":
        return "constituency"
    if key == "राज्य" or low == "state":
        return "state"
    if "लोकसभा" in key or "संसदीय" in key or "lok sabha" in low:
        return "lok_sabha"
    if "जिला" in key or low == "district":
        return "district"
    if "मतदान स्थल का नाम" in key or low == "polling station":
        return "polling_station_name"
    if "मतदान स्थल का पता" in key or "polling address" in low:
        return "polling_station_address"
    if key == "भाग संख्या" or low in ("part no", "part number"):
        return "part_no"
    return None

def absorb_pair(result, key, val):
    field = classify(key)
    if not field or not val or field in result:
        return
    if field == "ac_number":
        digits = "".join(ch for ch in val if ch.isdigit())
        if digits:
            result[field] = int(digits)
        return
    result[field] = val

def absorb_row(result, row):
    cells = []
    for value in row:
        text = "" if value is None else str(value).strip()
        if text:
            cells.append(text)
    if len(cells) >= 2:
        absorb_pair(result, cells[0], cells[1])

def read_summary(path, fmt):
    result = {}
    if fmt == "csv":
        with path.open(encoding="utf-8-sig", newline="") as source:
            for index, row in enumerate(csv.reader(source, strict=True)):
                if index >= 8:
                    break
                absorb_row(result, row)
        return result
    if fmt == "xlsx":
        import openpyxl
        with zipfile.ZipFile(path) as archive:
            entries = archive.infolist()
            if len(entries) > 600 or sum(e.file_size for e in entries) > 640 * 1024**2:
                raise ValueError()
        # The upload is stored without an extension. openpyxl rejects a path it cannot classify.
        handle = path.open("rb")
        try:
            workbook = openpyxl.load_workbook(handle, read_only=True, data_only=False, keep_links=False)
        except Exception:
            handle.close()
            raise
        try:
            names = [name for name in workbook.sheetnames if "सारांश" in name or "summary" in name.lower()]
            picked = pick_sheet(workbook.sheetnames)
            sheets = [workbook[name] for name in names] if names else ([workbook[picked]] if picked else [])
            for sheet in sheets:
                if sheet is None:
                    continue
                for index, row in enumerate(sheet.iter_rows(values_only=True)):
                    if index >= 40 and names:
                        break
                    if index >= 8 and not names:
                        break
                    absorb_row(result, row)
                if names and result.get("constituency"):
                    break
        finally:
            workbook.close()
            handle.close()
        return result
    if fmt == "xls":
        import xlrd
        workbook = xlrd.open_workbook(file_contents=path.read_bytes())
        try:
            names = [name for name in workbook.sheet_names() if "सारांश" in name or "summary" in name.lower()]
            chosen = names or ([pick_sheet(workbook.sheet_names())] if pick_sheet(workbook.sheet_names()) else [])
            for name in chosen:
                sheet = workbook.sheet_by_name(name)
                limit = 40 if names else 8
                for index in range(min(sheet.nrows, limit)):
                    absorb_row(result, sheet.row_values(index))
                if names and result.get("constituency"):
                    break
        finally:
            workbook.release_resources()
    return result

def decode_row(columns, row):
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
    return data

def parse(rows, part_no, capture=None, issue=None):
    columns = None
    for line, row in enumerate(rows, 1):
        if line > MAX_ROWS + 10 or len(row) > 100:
            raise ValueError()
        if columns is None:
            keys = [column_key(v) for v in row]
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
        try:
            data = decode_row(columns, row)
        except ValueError:
            if issue is None:
                raise
            issue(line, "invalid cell")
            continue
        for key in META:
            if key in data:
                if capture is not None and not capture.get(key):
                    capture[key] = data[key]
                if key not in ("polling_station_name", "polling_station_address"):
                    data.pop(key)
        row_part = data.pop("part_no", None)
        if not data.get("sr_no") or not (data.get("name_hi") or data.get("name_en")):
            if issue is None:
                raise ValueError()
            issue(line, "missing serial or voter name")
            continue
        if "part_no" in columns and row_part is None and issue is not None:
            issue(line, "missing polling part")
            continue
        if capture is not None:
            capture["source_line"] = line
        if part_no:
            if (row_part if row_part is not None else part_no) != part_no:
                raise ValueError()
        else:
            data["part_no"] = row_part or 1
        yield data
    if columns is None:
        raise ValueError()

SUMMARY_COLUMNS = {
    "कुल मतदाता": "registered", "पुरुष (Male)": "male", "महिला (Female)": "female",
    "अन्य (Other)": "other", "18-25 आयु": "age_18_25", "26-40 आयु": "age_26_40",
    "41-60 आयु": "age_41_60", "61+ आयु": "age_61_plus",
}

def workbook_totals(path, parts):
    """Read auxiliary sheet totals for parts present in the validated roll."""
    import openpyxl
    totals = {part: {} for part in parts}
    with path.open("rb") as handle, contextlib.ExitStack() as stack:
        book = openpyxl.load_workbook(handle, read_only=True, data_only=True, keep_links=False)
        stack.callback(book.close)
        for title in ("Part_Summary", "Families"):
            if title not in book.sheetnames:
                continue
            sheet = book[title]
            if (sheet.max_row or 0) > MAX_ROWS + 10 or (sheet.max_column or 0) > 100:
                raise ValueError()
            rows = tracked_rows(sheet.values, title, sheet.max_row)
            headers = next(rows, ())
            indices = {str(name).strip(): i for i, name in enumerate(headers)}
            part_col = next((i for i, name in enumerate(headers) if column_key(name) == "part_no"), None)
            if part_col is None:
                continue
            family_col = indices.get("परिवार आईडी (Family ID)")
            if title == "Families":
                if family_col is None:
                    continue
                for counts in totals.values():
                    counts["families"] = 0
            for row in rows:
                part = str(row[part_col]).strip()
                if not part.isdecimal() or int(part) not in totals:
                    continue
                counts = totals[int(part)]
                if title == "Families":
                    if row[family_col] not in (None, ""):
                        counts["families"] += 1
                else:
                    for header, field in (("फाइल का नाम", "source_file"), ("मतदान केंद्र (Polling Station)", "station")):
                        if header in indices:
                            value = row[indices[header]]
                            if isinstance(value, str) and 0 < len(value.strip()) <= 512:
                                counts[field] = value.strip()
                    for header, field in SUMMARY_COLUMNS.items():
                        if header in indices:
                            value = row[indices[header]]
                            if type(value) is int and value >= 0:
                                counts[field] = value
    return totals

def inspect(path, fmt, partition=False):
    if path.stat().st_size > MAX_BYTES:
        raise ValueError()
    summary = read_summary(path, fmt)
    capture, counts, groups = {}, {}, {}
    handles = OrderedDict()
    total = 0
    issues, examples = {}, []
    def issue(line, reason):
        issues[reason] = issues.get(reason, 0) + 1
        if len(examples) < 10:
            examples.append(line)
    try:
        with contextlib.ExitStack() as stack:
            scratch = stack.enter_context(tempfile.TemporaryDirectory())
            seen = sqlite3.connect(str(pathlib.Path(scratch) / "keys.db"))
            stack.callback(seen.close)
            seen.execute("CREATE TABLE seen (part INTEGER, serial INTEGER, epic TEXT, PRIMARY KEY(part, serial), UNIQUE(part, epic))")
            for record in parse(read_rows(path, fmt, stack), 0, capture, issue):
                try:
                    seen.execute("INSERT INTO seen VALUES(?,?,?)", (record["part_no"],record["sr_no"],record.get("epic_no")))
                except sqlite3.IntegrityError:
                    issue(capture["source_line"], "repeated serial or EPIC within part")
                    continue
                total += 1
                part = int(record.pop("part_no"))
                counts[part] = counts.get(part, 0) + 1
                if not partition:
                    continue
                if part not in groups:
                    if len(groups) >= 2000:
                        raise ValueError()
                    groups[part] = {"digest": hashlib.sha256(), "name": "", "address": ""}
                group = groups[part]
                for field, key in (("polling_station_name","name"), ("polling_station_address","address")):
                    value = record.pop(field, "")
                    if value and not group[key]:
                        group[key] = value
                line = (json.dumps(record,ensure_ascii=False)+"\n").encode()
                group["digest"].update(line)
                if part not in handles:
                    if len(handles) >= 12:
                        handles.popitem(last=False)[1].close()
                    handles[part] = (path.parent / f"part-{part}.jsonl").open("ab")
                handles.move_to_end(part)
                handles[part].write(line)
    finally:
        for handle in handles.values():
            handle.close()
    for key, value in capture.items():
        summary.setdefault(key, value)
    if not total:
        raise ValueError()
    sources = {part: part for part in counts}
    sole = list(counts)
    if len(sole) == 1 and sole[0] == 1 and summary.get("part_no"):
        digits = "".join(ch for ch in str(summary["part_no"]) if ch.isdigit())
        if digits and int(digits) not in (0, 1):
            counts[int(digits)] = counts.pop(1)
            sources[int(digits)] = 1
    totals = workbook_totals(path, counts) if partition and fmt == "xlsx" else {}
    return {
        "state": summary.get("state") or "",
        "district": summary.get("district") or "",
        "constituency": summary.get("constituency") or "",
        "lok_sabha": summary.get("lok_sabha") or "",
        "ac_number": summary.get("ac_number") or None,
        "part_no": summary.get("part_no") or "",
        "polling_station_name": summary.get("polling_station_name") or "",
        "polling_station_address": summary.get("polling_station_address") or "",
        "rows": total,
        "excluded": sum(issues.values()), "issues": issues, "example_rows": examples,
        "parts": [{"part_no": part, "count": counts[part], **({
            "workbook_summary": totals.get(part, {}), "source_part": sources[part], "digest": groups[sources[part]]["digest"].hexdigest(),
            "name":groups[sources[part]]["name"], "address":groups[sources[part]]["address"]
        } if partition else {})} for part in sorted(counts)],
    }

if __name__ == "__main__":
    try:
        source = pathlib.Path(sys.argv[1])
        fmt = sys.argv[2]
        mode = sys.argv[3]
        if mode in ("inspect", "partition"):
            print(json.dumps(inspect(source, fmt, mode == "partition"), ensure_ascii=False))
        else:
            with contextlib.ExitStack() as stack:
                for record in parse(read_rows(source, fmt, stack), int(mode)):
                    print(json.dumps(record, ensure_ascii=False))
    except Exception:
        sys.exit(2)
