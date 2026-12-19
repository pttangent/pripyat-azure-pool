#!/bin/sh
set -eu
D=iterations/radius/rebake
S=iterations/surfaces
python3 encode_cpu.py "$D"
node "$D/build.cjs"
test "$(wc -c < "$D/index.html")" -lt 2250000
EDGES=1 node capture-local.cjs "$D/index.html" "$S/cpu"
WEATHER=1 node capture-local.cjs "$D/index.html" "$S/cpu-wet"
python3 material_control.py "$D" "$S/cpu-ref.html"
EDGES=1 node capture-local.cjs "$S/cpu-ref.html" "$S/cpu-ref"
