import csv
import json
import os
import pathlib
import subprocess
import sys
import tempfile
import unittest
from openpyxl import Workbook

class RollTest(unittest.TestCase):
    def run_parser(self, path, fmt):
        return subprocess.run([sys.executable, "-I", "workers/parse_roll.py", str(path), fmt, "3"], capture_output=True)
    def test_xlsx_source_and_wrong_part(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp)/"roll.xlsx"
            book = Workbook()
            sheet = book.active
            sheet.title = "मतदाता सूची"
            sheet.append(["क्रमांक", "मतदाता का नाम", "भाग संख्या"])
            sheet.append([1, "परीक्षण", 3])
            book.save(path)
            result = self.run_parser(path, "xlsx")
            self.assertEqual(result.returncode, 0)
            self.assertIn("परीक्षण", result.stdout.decode())
            sheet["C2"] = 4
            book.save(path)
            self.assertNotEqual(self.run_parser(path,"xlsx").returncode,0)
    def test_reject_formula_and_invalid_file(self):
        with tempfile.TemporaryDirectory() as tmp:
            path=pathlib.Path(tmp)/"input"
            path.write_text("serial number,voter name\n1,=SUM(A1)\n")
            for fmt in ["csv","xlsx","xls"]:
                self.assertNotEqual(self.run_parser(path,fmt).returncode,0)

    def test_workbook_summary_and_multiple_parts(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp)/"roll.xlsx"
            book = Workbook()
            summary = book.active
            summary.title = "सारांश"
            summary.append(["राज्य", "उत्तर प्रदेश"])
            summary.append(["विधानसभा", "Maharajpur"])
            summary.append(["विधानसभा क्रमांक", 217])
            voters = book.create_sheet("मतदाता सूची")
            voters.append(["क्रमांक", "मतदाता का नाम", "भाग संख्या"])
            voters.append([1, "परीक्षण", 3])
            voters.append([2, "दूसरा", 4])
            book.save(path)
            result = subprocess.run([sys.executable, "-I", "workers/parse_roll.py", str(path), "xlsx", "inspect"], capture_output=True)
            self.assertEqual(result.returncode, 0, result.stderr)
            payload = json.loads(result.stdout)
            self.assertEqual(payload["constituency"], "Maharajpur")
            self.assertEqual(payload["ac_number"], 217)
            self.assertEqual(payload["rows"], 2)
            self.assertEqual(sorted(part["part_no"] for part in payload["parts"]), [3, 4])

    def test_app_ready_partition_and_exclusion_report(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp) / "upload"
            book = Workbook()
            sheet = book.active
            sheet.title = "Voter_List"
            sheet.append(["भाग सं. (Part No)", "क्र.सं. (Serial No)", "नाम (Voter Name Hindi)",
                          "नाम (Voter Name English)", "संबंधी का नाम (Relative Name Hindi)",
                          "संबंधी का नाम (Relative Name English)", "वार्ड (Ward)", "समर्थन स्थिति (Support Status)"])
            sheet.append([5, 1, "परीक्षण", "Test", "संबंधी", "Relative", "2", "excluded"])
            sheet.append([6, 1, "अन्य"])
            sheet.append([5, 1, "दूसरा"])
            sheet.append([5, 2])
            families = book.create_sheet("Families")
            families.append(["भाग सं. (Part No)", "परिवार आईडी (Family ID)"])
            families.append([5, "fixture"])
            summary = book.create_sheet("Part_Summary")
            summary.append(["कुल मतदाता", "भाग सं. (Part No)", "महिला (Female)", "मतदान केंद्र (Polling Station)", "फाइल का नाम"])
            summary.append([3, 5, 2, "Station A", "part-5.pdf"])
            book.save(path)
            result = subprocess.run([sys.executable,"-I","workers/parse_roll.py",str(path),"xlsx","partition"],capture_output=True,check=True)
            result = json.loads(result.stdout)
            self.assertEqual(result["rows"], 2)
            self.assertEqual(result["excluded"], 2)
            self.assertEqual(result["parts"][0]["workbook_summary"], {"families": 1, "registered": 3, "female": 2, "station":"Station A", "source_file":"part-5.pdf"})
            self.assertEqual(result["parts"][1]["workbook_summary"], {"families": 0})
            first = json.loads((path.parent / "part-5.jsonl").read_text())
            self.assertEqual(first["relation_name_en"], "Relative")
            self.assertEqual(first["ward"], "2")
            self.assertNotIn("excluded", first.values())

if __name__ == "__main__":
    unittest.main()
