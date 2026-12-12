#!/usr/bin/env python3
"""Download the Pyodide runtime (CPython compiled to WebAssembly) into vendor/pyodide/.

    python scripts/fetch_pyodide.py

The site serves Pyodide itself instead of loading it from a CDN, so pages keep a strict
Content-Security-Policy and work with no third-party requests. The release and its SHA-256 are
pinned here; the build copies the files it needs into dist/assets/pyodide/. Standard library only.
"""
from __future__ import annotations

import hashlib
import io
import sys
import tarfile
import urllib.request
from pathlib import Path

VERSION = "314.0.8"  # Python 3.14
SHA256 = "ff3e5f9d9bc8e98ff30b99515535fc24d375994f47a978c61975d653e162ca37"
URL = f"https://github.com/pyodide/pyodide/releases/download/{VERSION}/pyodide-core-{VERSION}.tar.bz2"

# What the browser needs: the loader, the Emscripten module, the WebAssembly binary, the
# standard library and the package lock file (loadPyodide reads it even with no packages).
FILES = ["pyodide.mjs", "pyodide.asm.mjs", "pyodide.asm.wasm", "python_stdlib.zip", "pyodide-lock.json"]

ROOT = Path(__file__).resolve().parent.parent
DEST = ROOT / "vendor" / "pyodide"


def main() -> None:
    stamp = DEST / "VERSION"
    if stamp.exists() and stamp.read_text().strip() == VERSION and all((DEST / f).exists() for f in FILES):
        print(f"pyodide {VERSION} already in {DEST.relative_to(ROOT)}/")
        return
    print(f"downloading {URL}")
    data = urllib.request.urlopen(URL, timeout=300).read()
    digest = hashlib.sha256(data).hexdigest()
    if digest != SHA256:
        sys.exit(f"checksum mismatch for pyodide-core-{VERSION}: {digest}")
    DEST.mkdir(parents=True, exist_ok=True)
    with tarfile.open(fileobj=io.BytesIO(data)) as tar:
        for name in FILES:
            member = tar.getmember(f"pyodide/{name}")
            src = tar.extractfile(member)
            assert src is not None
            (DEST / name).write_bytes(src.read())
    stamp.write_text(VERSION + "\n")
    print(f"pyodide {VERSION} ready in {DEST.relative_to(ROOT)}/")


if __name__ == "__main__":
    main()
