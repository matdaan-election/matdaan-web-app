import csv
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

if __name__ == "__main__":
    unittest.main()
