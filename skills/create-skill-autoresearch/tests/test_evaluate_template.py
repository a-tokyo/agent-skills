"""The evaluate.sh skeleton in references/evaluate-templates.md: its `training_cases` reader lists the
data-split.yaml `training` cases in both YAML list forms (block `- a.md` lines and flow `[a.md, b.md]`).

    python3 -B -m unittest discover -s <skill>/tests -v
"""

from __future__ import annotations

import re
import subprocess
import tempfile
import unittest
from pathlib import Path

TEMPLATE = Path(__file__).resolve().parent.parent / "references" / "evaluate-templates.md"


def reader() -> str:
    found = re.search(r"^training_cases\(\) \{.*?^\}$", TEMPLATE.read_text(encoding="utf-8"), re.M | re.S)
    assert found, "evaluate-templates.md no longer defines training_cases()"
    return found.group(0)


class TrainingCasesTest(unittest.TestCase):
    def cases(self, split: str) -> list[str]:
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "data-split.yaml"
            path.write_text(split)
            out = subprocess.run(["bash", "-c", f'{reader()}\ntraining_cases "$1"', "-", str(path)],
                                 capture_output=True, text=True, timeout=60)
        self.assertEqual(out.returncode, 0, out.stderr)
        return out.stdout.splitlines()

    def test_block_form(self) -> None:
        split = ('# split\ntraining:\n  - input/a.md  # first\n  - "input/b.md"\n\n'
                 'validation:\n  - input/c.md\n')
        self.assertEqual(self.cases(split), ["input/a.md", "input/b.md"])

    def test_flow_form(self) -> None:
        split = "training: [input/a.md, 'input/b.md']  # two\nvalidation: [input/c.md]\n"
        self.assertEqual(self.cases(split), ["input/a.md", "input/b.md"])

    def test_flow_form_keeps_a_comma_inside_a_quoted_name(self) -> None:
        split = 'training: ["input/request, urgent.md", input/b.md, \'input/c, d.md\']\nvalidation: [input/e.md]\n'
        self.assertEqual(self.cases(split), ["input/request, urgent.md", "input/b.md", "input/c, d.md"])

    def test_both_forms_decode_yaml_quoting_alike(self) -> None:
        names = ["input/customer's brief.md", 'input/say "hi".md', "input/a, #1.md"]
        flow = "training: ['input/customer''s brief.md', \"input/say \\\"hi\\\".md\", 'input/a, #1.md']  # three\n"
        block = ("training:\n  - 'input/customer''s brief.md'\n  - \"input/say \\\"hi\\\".md\"\n"
                 "  - 'input/a, #1.md'  # three\nvalidation: [input/v.md]\n")
        self.assertEqual(self.cases(flow + "validation: [input/v.md]\n"), names)
        self.assertEqual(self.cases(block), names)


if __name__ == "__main__":
    unittest.main()
