#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (c) 2026 Adrien Conrath

"""Reject versioned native dependencies newer than the oldest supported Linux host."""

import os
from pathlib import Path
import re
import subprocess
import sys

# Ubuntu 22.04 and Debian 12 share these floors for the C++ runtime.
LIMITS = {"GLIBC": (2, 35), "GLIBCXX": (3, 4, 30), "CXXABI": (1, 3, 13)}


def check(root):
    count = 0
    failures = []
    for path in root.rglob("*"):
        if path.is_symlink() or not path.is_file():
            continue
        with path.open("rb") as stream:
            if stream.read(4) != b"\x7fELF":
                continue
        count += 1
        report = subprocess.check_output(
            ["readelf", "--wide", "--version-info", str(path)],
            env={**os.environ, "LC_ALL": "C"}, text=True,
        )
        # Only imported versions constrain the host. A library may also
        # export newer symbols of its own.
        needs = report.partition("Version needs section")[2]
        for library, version in re.findall(r"Name: (GLIBCXX|GLIBC|CXXABI)_([0-9.]+)", needs):
            if tuple(map(int, version.split("."))) > LIMITS[library]:
                failures.append(f"{path.relative_to(root)} requires {library}_{version}")
    if not count:
        raise SystemExit("No ELF files found in the staged Linux runtime")
    if failures:
        raise SystemExit("\n".join(sorted(set(failures))))
    print(f"Checked native library requirements in {count} ELF files")


if __name__ == "__main__":
    check(Path(sys.argv[1]).resolve(strict=True))
