# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (c) 2026 Adrien Conrath

"""Require each selected historical transport case to run exactly once."""
import os
import re
import sys
import xml.etree.ElementTree as ET
from pathlib import Path

ios = os.environ["PLATFORM"] == "ios"
version = os.environ["RELEASE"]
pattern = r"^    func (test\w+)\(" if ios else r"^    @Test\s+fun (\w+)\("


def names(path):
    return re.findall(pattern, Path(path).read_text(), re.MULTILINE)


expected = names(sys.argv[1])
counts = {"v0.7.0": (8, 10), "v0.7.8": (9, 11), "v0.8.0": (16, 19), "v0.8.1": (16, 19)}
if len(expected) != counts[version][0 if ios else 1] or len(set(expected)) != len(expected):
    sys.exit("Unexpected historical case inventory")
if not ios and version == "v0.7.8" and os.environ["DIRECTION"] == "older-gateway":
    # The current task fixture configures the Lab, which was added in 0.8.
    expected.remove("widget_task_reads_and_completion_round_trip")
actual = names(sys.argv[2])
if any(actual.count(name) != 1 for name in expected):
    sys.exit("Requested historical case missing or duplicated in phone source")
if len(sys.argv) == 4:
    suite = ET.parse(sys.argv[3]).getroot()
    if sorted(case.attrib["name"] for case in suite.findall("testcase")) != sorted(expected):
        sys.exit("Android case inventory mismatch")
    if int(suite.attrib["tests"]) != len(expected) or any(
        int(suite.attrib[key]) for key in ("errors", "failures", "skipped")
    ):
        sys.exit("Android cases did not all pass")
    print(f"Verified {len(expected)} live Android tests")
else:
    print(*expected, sep="\n")
