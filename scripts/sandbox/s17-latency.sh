#!/bin/bash
# S17 measurement scripts: run by hand on the owner's Mac for the F.3 gate (docs/design/sandbox.md
# Part F.3; results in docs/research/sandbox-s17.md and src/agent/sandbox/gate.ts). freevibe itself
# never runs them. Committed as recorded. s17-probe.sh, s17-latency.sh and s17-vm.sh expect an S17
# run folder laid out as <dir>/scripts/s17-*.sh plus <dir>/state/ (pin.env, arm64-manifest.json;
# engine.json is written there) and <dir>/tmp-extra/, not this repo's scripts/sandbox/.
#
# s17-latency.sh: per-command container latency (F.3 step 7).
# N x (create with the full §15.6 args -> inspect -> start -a -> inspect exit code -> rm -f),
# for `true` and for `node -e 0`. Prints per-run timings, then median and p95 per command and phase.
# Usage: s17-latency.sh [N]   (default 20)
set -uo pipefail
# shellcheck source=/dev/null
source "$(dirname "${BASH_SOURCE[0]}")/s17-probe.sh"

N=${1:-20}
ensure_run_dir
WS="$S17_WORK/latency-ws"; mkdir -p "$WS"; chmod 700 "$WS"
OUT=$(mktemp)

for cmd in 'true' 'node -e 0'; do
  for i in $(seq 1 "$N"); do
    name="fv-s17lat-$(rand 6)"
    t0=$(now)
    fv_create "$name" "$WS" "$RUN_DIR" 120 s17-latency "$cmd" >/dev/null || { echo "create failed"; exit 1; }
    t1=$(now)
    dk inspect "$name" >/dev/null
    t2=$(now)
    dk start -a "$name" >/dev/null 2>&1
    t3=$(now)
    rc=$(dk inspect -f '{{.State.ExitCode}}' "$name")
    dk rm -f "$name" >/dev/null
    t4=$(now)
    echo "$cmd|$i|$rc|$t0|$t1|$t2|$t3|$t4" >>"$OUT"
  done
done

python3 -I - "$OUT" <<'PY'
import sys, statistics
rows = [l.rstrip('\n').split('|') for l in open(sys.argv[1])]
def pct(v, p):
    v = sorted(v); k = (len(v) - 1) * p; f = int(k); c = min(f + 1, len(v) - 1)
    return v[f] + (v[c] - v[f]) * (k - f)
for cmd in dict.fromkeys(r[0] for r in rows):
    rs = [r for r in rows if r[0] == cmd]
    t = [[float(x) for x in r[3:]] for r in rs]
    phases = {
        'create': [a[1] - a[0] for a in t], 'inspect': [a[2] - a[1] for a in t],
        'start -a': [a[3] - a[2] for a in t], 'inspect+rm -f': [a[4] - a[3] for a in t],
        'TOTAL': [a[4] - a[0] for a in t],
    }
    rcs = sorted(set(r[2] for r in rs))
    print(f'## {cmd!r}: n={len(rs)} exit codes={rcs}')
    print('   totals: ' + ' '.join(f'{x:.3f}' for x in phases['TOTAL']))
    for k, v in phases.items():
        print(f'   {k:14s} median {statistics.median(v):.3f}s  p95 {pct(v, .95):.3f}s  min {min(v):.3f}s  max {max(v):.3f}s')
PY
rm -f "$OUT"
rm -rf "$WS"
left=$(dk ps -a -q --filter label=freevibe.sandbox=s17-latency | wc -l | tr -d ' ')
echo "containers left with label s17-latency: $left"
