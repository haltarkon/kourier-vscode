# SPDX-License-Identifier: AGPL-3.0-only
# Decode check of src/qr.ts: renders the matrices of scripts/qr-dump.mjs and decodes them with
# OpenCV. Usage: python3 -I scripts/qr-check.py <tsc out dir containing src/qr.js>
import json
import os
import subprocess
import sys

import cv2
import numpy as np

QUIET = 4


def render(rows, px):
    n = len(rows)
    img = np.full(((n + 2 * QUIET) * px,) * 2, 255, dtype=np.uint8)
    for y, row in enumerate(rows):
        for x, c in enumerate(row):
            if c == "1":
                oy, ox = (y + QUIET) * px, (x + QUIET) * px
                img[oy:oy + px, ox:ox + px] = 0
    return img


def decode(rows):
    """Returns (text, detector) trying growing module sizes; text None on failure."""
    plain = cv2.QRCodeDetector()
    aruco = cv2.QRCodeDetectorAruco() if hasattr(cv2, "QRCodeDetectorAruco") else None
    for px in (5, 8, 12):
        img = render(rows, px)
        text, _, _ = plain.detectAndDecode(img)
        if text:
            return text, f"plain@{px}"
        if aruco is not None:
            text, _, _ = aruco.detectAndDecode(img)
            if text:
                return text, f"aruco@{px}"
    return None, None


def main():
    out = sys.argv[1]
    here = os.path.dirname(os.path.abspath(__file__))
    dump = subprocess.run(["node", os.path.join(here, "qr-dump.mjs"), out], capture_output=True, text=True, check=True)
    cases = json.loads(dump.stdout)
    ok = 0
    failed = []
    used = {}
    for c in cases:
        text, how = decode(c["rows"])
        if text == c["text"]:
            ok += 1
            used[how.split("@")[0]] = used.get(how.split("@")[0], 0) + 1
        else:
            failed.append((c["name"], c["version"], "no decode" if text is None else "text differs"))
    print(f"cases: {len(cases)}  decoded OK: {ok}  failed: {len(failed)}  detectors: {used}")
    for name, v, why in failed:
        print(f"  FAIL {name} (v{v}): {why}")
    sys.exit(1 if failed else 0)


main()
