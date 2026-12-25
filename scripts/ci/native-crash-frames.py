# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (c) 2026 Adrien Conrath

"""Say which file, or which kind of memory, a core's crashing thread was running.

native-crash-stacks.sh sources this into gdb after loading a core. A backtrace
frame shows `?? ()` both when its library has no symbols and when its address
belongs to no file at all. In a Node process on x64 the second case covers two
kinds of code: V8's builtins, which V8 copies out of the node binary into
anonymous memory near its generated code, and the JavaScript V8 compiled at run
time. gdb cannot unwind through either, so the frames after one are stack
values rather than return addresses. This prints, for the crashing thread:

  - the signal, its si_code and the address the faulting access touched;
  - the instructions at the faulting pc and the general registers;
  - each frame's pc as mapped file + offset with the nearest symbol, as the
    V8 builtin whose copy holds it, or as anonymous code or data memory;
  - the words on the stack that point into executable memory, which are the
    likely return addresses even where the unwinder lost its way.

It only reads the core. Any error is printed and leaves gdb's other output
intact.
"""

import bisect
import re
import struct

FRAMES = 16
STACK_WORDS = 1024
STACK_HITS = 40
PAGE = 4096
# The node binary's own copy of V8's builtins, which V8 copies at startup.
BLOB_CODE = "v8_Default_embedded_blob_code_"
BLOB_CODE_SIZE = "v8_Default_embedded_blob_code_size_"

SI_CODES = {
    0: "SI_USER: sent by kill()",
    -6: "SI_TKILL: sent by tkill()/raise()",
    1: "SEGV_MAPERR: the address is not mapped",
    2: "SEGV_ACCERR: the mapping does not allow this access",
    128: "SI_KERNEL: a general protection fault, such as a jump or access to a non-canonical address; si_addr is not the address",
}

MAPPING = re.compile(
    r"^\s*(0x[0-9a-f]+)\s+(0x[0-9a-f]+)\s+0x[0-9a-f]+\s+(0x[0-9a-f]+)\s+(?:[rwxsp-]{4}\s+)?(\S.*)$"
)
SEGMENT = re.compile(r"(0x[0-9a-f]+)->(0x[0-9a-f]+) at 0x[0-9a-f]+: load\S*\s+(.*)$")


def blob_page_offset(blob, page):
    """The offset of the page-aligned page of `blob` whose bytes equal `page`.

    V8 copies its builtins page-aligned and byte for byte, so a page of the
    copy equals the page at the same offset in the binary. Returns None when no
    page matches, or when more than one does and the copy is ambiguous.
    """
    found = None
    for offset in range(0, len(blob), PAGE):
        length = min(PAGE, len(blob) - offset, len(page))
        if length < 256:
            break
        if blob[offset : offset + length] == page[:length]:
            if found is not None:
                return None
            found = offset
    return found


def parse_mappings(text):
    mappings = []
    for line in text.splitlines():
        match = MAPPING.match(line)
        if match:
            start, end, offset = (int(match.group(i), 16) for i in (1, 2, 3))
            mappings.append((start, end, offset, match.group(4).strip()))
    return mappings


def parse_segments(text):
    segments = []
    for line in text.splitlines():
        match = SEGMENT.search(line)
        if match:
            flags = match.group(3).split()
            segments.append((int(match.group(1), 16), int(match.group(2), 16), "CODE" in flags, "READONLY" not in flags))
    return segments


def run(command):
    import gdb

    return gdb.execute(command, to_string=True)


def symbol_at(address):
    try:
        text = run(f"info symbol {address:#x}").strip()
    except Exception:  # noqa: BLE001 - gdb.error; no symbol is not a failure
        return ""
    if not text or text.startswith("No symbol"):
        return ""
    return text.split(" in section ")[0]


class Memory:
    def __init__(self):
        import gdb

        self.gdb = gdb
        self.inferior = gdb.selected_inferior()
        self.files = parse_mappings(run("info proc mappings"))
        self.segments = sorted(parse_segments(run("maintenance info sections")))
        self.segment_starts = [segment[0] for segment in self.segments]
        self.blob_start, self.blob = self.embedded_builtins()
        self.copies = {}

    def embedded_builtins(self):
        try:
            start = int(self.gdb.parse_and_eval(f"(unsigned long)&{BLOB_CODE}"))
            size = int(self.gdb.parse_and_eval(f"*(unsigned int *)&{BLOB_CODE_SIZE}"))
            return start, bytes(self.inferior.read_memory(start, size))
        except Exception:  # noqa: BLE001 - not a Node process, or the binary lacks the symbols
            return None, b""

    def segment(self, address):
        index = bisect.bisect_right(self.segment_starts, address) - 1
        if index >= 0:
            start, end, code, writable = self.segments[index]
            if address < end:
                return code, writable
        return None

    def executable(self, address):
        found = self.segment(address)
        return bool(found and found[0])

    def builtin_copy(self, address):
        """The node binary address that the copied builtin code at `address` came from."""
        if not self.blob:
            return None
        page = address & ~(PAGE - 1)
        if page not in self.copies:
            try:
                core_page = bytes(self.inferior.read_memory(page, PAGE))
            except Exception:  # noqa: BLE001 - gdb.MemoryError: the page is not in the core
                core_page = b""
            offset = blob_page_offset(self.blob, core_page) if core_page else None
            self.copies[page] = None if offset is None else self.blob_start + offset
        origin = self.copies[page]
        return None if origin is None else origin + (address - page)

    def describe(self, address):
        for start, end, offset, path in self.files:
            if start <= address < end:
                symbol = symbol_at(address)
                where = f"{path}+{offset + address - start:#x}"
                return f"{where} ({symbol})" if symbol else where
        found = self.segment(address)
        if found is None:
            return "not mapped in the process"
        code, writable = found
        if not code:
            return "anonymous {} data memory, not code".format("writable" if writable else "read-only")
        origin = self.builtin_copy(address)
        if origin is not None:
            symbol = symbol_at(origin) or "no symbol"
            return f"V8 builtin copied into anonymous memory, from {origin:#x} in the executable ({symbol})"
        return "anonymous executable memory, not a copy of a builtin: in Node, code V8 compiled at run time"


def faulting_access(memory):
    print("\n--- faulting access ---")
    try:
        info = memory.gdb.parse_and_eval("$_siginfo")
        signo = int(info["si_signo"])
        code = int(info["si_code"])
        address = int(info["_sifields"]["_sigfault"]["si_addr"]) & ((1 << 64) - 1)
    except Exception as error:  # noqa: BLE001 - gdb.error: the core has no siginfo note
        print(f"no signal information in the core ({error})")
        return
    print(f"signal {signo}, si_code {code} ({SI_CODES.get(code, 'see sigaction(2)')})")
    # A signal sent by a process carries a pid there, not an address.
    if code > 0:
        print(f"si_addr {address:#x}: {memory.describe(address)}")


def instructions(memory):
    print("\n--- instructions at the faulting pc ---")
    print(run("x/8i $pc"), end="")
    print("\n--- registers ---")
    print(run("info registers general"), end="")


def frames(memory):
    print(f"\n--- frames of the crashing thread by mapping (first {FRAMES}) ---")
    frame = memory.gdb.newest_frame()
    level = 0
    while frame is not None and level < FRAMES:
        pc = frame.pc()
        print(f"#{level:<2} {pc:#018x} {memory.describe(pc)}")
        try:
            frame = frame.older()
        except Exception:  # noqa: BLE001 - gdb.error: the unwinder gave up
            break
        level += 1


def stack_return_addresses(memory):
    print(f"\n--- stack words pointing into executable memory (first {STACK_HITS} of {STACK_WORDS} words) ---")
    width = memory.gdb.lookup_type("void").pointer().sizeof
    sp = int(memory.gdb.parse_and_eval("$sp")) & ((1 << 64) - 1)
    words = STACK_WORDS
    data = None
    while words >= 16 and data is None:
        try:
            data = bytes(memory.inferior.read_memory(sp, words * width))
        except Exception:  # noqa: BLE001 - gdb.MemoryError: read past the stack's end
            words //= 2
    if data is None:
        print(f"the stack at {sp:#x} is not in the core")
        return
    fmt = "<Q" if width == 8 else "<I"
    hits = 0
    for index in range(words):
        (value,) = struct.unpack_from(fmt, data, index * width)
        if value and memory.executable(value):
            print(f"sp+{index * width:#06x} {value:#018x} {memory.describe(value)}")
            hits += 1
            if hits >= STACK_HITS:
                break
    if hits == 0:
        print("none")


def main():
    try:
        memory = Memory()
    except Exception as error:  # noqa: BLE001 - gdb's own backtraces still follow
        print(f"\n(the core's memory map could not be read: {error})")
        return
    for section in (faulting_access, instructions, frames, stack_return_addresses):
        try:
            section(memory)
        except Exception as error:  # noqa: BLE001 - one failed section must not hide the rest
            print(f"(this section failed: {error})")


if __name__ == "__main__":
    main()
