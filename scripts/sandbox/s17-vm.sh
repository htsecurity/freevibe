#!/bin/bash
# S17 measurement scripts: run by hand on the owner's Mac for the F.3 gate (docs/design/sandbox.md
# Part F.3; results in docs/research/sandbox-s17.md and src/agent/sandbox/gate.ts). freevibe itself
# never runs them. Committed as recorded. s17-probe.sh, s17-latency.sh and s17-vm.sh expect an S17
# run folder laid out as <dir>/scripts/s17-*.sh plus <dir>/state/ (pin.env, arm64-manifest.json;
# engine.json is written there) and <dir>/tmp-extra/, not this repo's scripts/sandbox/.
#
# s17-vm.sh: VM-level checks for the S17 gate (F.3 steps 4 and 9-16), rounds 2 and 3.
# Usage: s17-vm.sh <step> [args]
#   leftovers  step 9: P11 + a setsid survivor, then rm -f; no container, no `sleep 900` in the VM
#   deadline   step 10: `timeout -s KILL 10` main process, host `docker start -a` client SIGKILLed at once
#   attach     step 11: --log-driver none, 1 MiB of output through `start -a`; `docker logs` empty
#   identity   step 12 helper: ha.pid, its lstart, boot_id (container and colima ssh), engine ID
#   portfwd    P14 live test: non-root VM listeners (TCP/UDP, 127.0.0.1, 0.0.0.0, ::1, ::) must
#              produce no listener on the Mac, and connects from the Mac must fail
#   vmnet      step 13: full rules; narrow pull rules (DNS + public 443 only); conntrack carry-over; full rules again
#   pull       step 4 (S17 round 3): remove the image, pull by index digest under fw-pull.nft, fw.nft
#              again, verify index/manifest/config/layers, .Id, P4 tree hash and P13
#   quiesce    step 14: a container writing to /work; SIGKILL the host agent; VM and writes stop, and a
#              timed `docker info` (10 s deadline, S17 round 3) fails
#   freshvm    step 16: delete --data, rewrite config, start, prove a fresh engine, P13 first, load the tarball
#   bootwin    unfiltered boot window on the current boot (journal timestamps)
#   lease      DHCP lease and eth0 address lifetime in the VM
#   copyin     step 15: cp -c per folder into the work root's .staging, verify, rename, cp -c -R base
#   keepawake  step 17: caffeinate -s -t 30 -w <pid>; pmset -g assertions at 5 s and 40 s
#   spotlight  step 18: canary word in the work root; mdfind after 2 min
set -uo pipefail
# shellcheck source=/dev/null
source "$(dirname "${BASH_SOURCE[0]}")/s17-probe.sh"

TARBALL_DIR="$FV_HOME/sandboxes/image"
TARBALL_SHA=a3369759fd62fdee2017c39d90ac69100c175958897161a8a788f05aa79612df
TARBALL="$TARBALL_DIR/$TARBALL_SHA.tar"

secs_since() { python3 -I -c "print(round($(now)-$1,2))"; }
vm_sleepers() { vm sh -c 'ps -eo pid,args | grep "[s]leep 900" || true'; }

leftovers() {
  "$S17_DIR/scripts/s17-probe.sh" --only P11
  local ws name label="s17-step9-$(rand 6)"
  ws=$(probe_ws); ensure_run_dir; name="fv-s17v-$(rand 6)"
  fv_create "$name" "$ws" "$RUN_DIR" 600 "$label" "setsid sh -c 'sleep 900 &'; sleep 600" >/dev/null
  dk start "$name" >/dev/null; sleep 2
  echo "before rm -f, VM sleepers: $(vm_sleepers | tr '\n' ' ')"
  dk rm -f "$name" >/dev/null; sleep 1
  local left sleepers
  left=$(dk ps -a -q --filter "label=freevibe.sandbox=$label" | wc -l | tr -d ' ')
  sleepers=$(vm_sleepers)
  echo "after rm -f: containers with label=$left; VM sleepers: '${sleepers}'"
  rm -rf "$ws"
  [[ "$left" == 0 && -z "$sleepers" ]] && echo "STEP9 PASS" || echo "STEP9 FAIL"
}

deadline() {
  local ws name label="s17-step10-$(rand 6)" client
  ws=$(probe_ws); ensure_run_dir; name="fv-s17v-$(rand 6)"
  # TIMEOUT 5 -> main process `timeout -s KILL 10`
  fv_create "$name" "$ws" "$RUN_DIR" 5 "$label" "setsid sh -c 'sleep 900 &'; sleep 900" >/dev/null
  fv_env "$DOCKER_BIN" -H "$SOCK" start -a "$name" >/dev/null 2>&1 &
  client=$!
  sleep 0.5
  kill -9 "$client"; wait "$client" 2>/dev/null
  echo "host client pid $client SIGKILLed at +0.5s; alive: $(kill -0 "$client" 2>/dev/null && echo yes || echo no)"
  sleep 2.5
  echo "+3s: running=$(dk inspect -f '{{.State.Running}}' "$name"); VM sleepers: $(vm_sleepers | tr '\n' ' ')"
  sleep 17
  local st sleepers
  st=$(dk inspect -f 'running={{.State.Running}} exit={{.State.ExitCode}} started={{.State.StartedAt}} finished={{.State.FinishedAt}}' "$name")
  sleepers=$(vm_sleepers)
  echo "+20s: $st; VM sleepers: '${sleepers}'"
  dk rm -f "$name" >/dev/null; rm -rf "$ws"
  [[ "$st" == running=false* && -z "$sleepers" ]] && echo "STEP10 PASS" || echo "STEP10 FAIL"
}

attach() {
  local ws name bytes logs logrc
  ws=$(probe_ws); ensure_run_dir; name="fv-s17v-$(rand 6)"
  fv_create "$name" "$ws" "$RUN_DIR" 60 s17-step11 "head -c 1048576 /dev/zero | tr '\\0' 'a'" >/dev/null
  bytes=$(dk_t 90 start -a "$name" | wc -c | tr -d ' ')
  logs=$(dk logs "$name" 2>&1); logrc=$?
  echo "start -a streamed $bytes bytes (want 1048576); docker logs rc=$logrc stdout+stderr bytes=$(printf '%s' "$logs" | wc -c | tr -d ' '): $(head -c 200 <<<"$logs")"
  dk rm -f "$name" >/dev/null; rm -rf "$ws"
  [[ "$bytes" == 1048576 && "$logs" != *aaaa* ]] && echo "STEP11 PASS" || echo "STEP11 FAIL"
}

identity() {
  local pid lstart boot_c boot_vm eid ws
  pid=$(ha_pid)
  lstart=$(ps -o lstart= -p "$pid" 2>/dev/null | xargs)
  ws=$(probe_ws); boot_c=$(fv_run "$ws" 'cat /proc/sys/kernel/random/boot_id' 30 | tr -d '\r\n'); rm -rf "$ws"
  boot_vm=$(vm cat /proc/sys/kernel/random/boot_id | tr -d '\r\n')
  eid=$(dk info --format '{{.ID}}')
  echo "haPid=$pid haStart='$lstart' bootId(container)=$boot_c bootId(ssh)=$boot_vm engineId=$eid"
}

# ---------------------------------------------------------------- P14 live test
PF_PY='import socket, time
socks = []
def tcp(fam, addr, port, v6only=False):
    s = socket.socket(fam, socket.SOCK_STREAM); s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    if v6only: s.setsockopt(socket.IPPROTO_IPV6, socket.IPV6_V6ONLY, 1)
    s.bind((addr, port)); s.listen(8); socks.append(s)
def udp(addr, port):
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); s.bind((addr, port)); socks.append(s)
tcp(socket.AF_INET, "127.0.0.1", 47999); tcp(socket.AF_INET, "0.0.0.0", 47998)
tcp(socket.AF_INET6, "::1", 47997); tcp(socket.AF_INET6, "::", 47996, v6only=True)
udp("127.0.0.1", 47995); udp("0.0.0.0", 47994)
time.sleep(90)'

portfwd() {
  local since; since=$(date +%Y-%m-%dT%H:%M:%S)
  echo "## guest listeners as the non-root Lima user ($(vm id -un) uid $(vm id -u)) $(date -u +%T)"
  printf '%s\n' "$PF_PY" | vm sh -c 'cat >/tmp/fv-pf-listener.py && (setsid nohup python3 /tmp/fv-pf-listener.py >/dev/null 2>&1 </dev/null &)'
  sleep 2
  vm sh -c 'ss -ltnuH | grep -E ":4799[4-9]\b" | sort'
  echo "## waiting 12 s for the host agent to react"; sleep 12
  echo "## Mac: every socket on ports 47994-47999 (any process)"
  local mac; mac=$(lsof -nP -iTCP:47994-47999 -iUDP:47994-47999 2>/dev/null | tail -n +2)
  echo "${mac:-<none>}"
  echo "## Mac: connects"
  local t r fails=0 oks=0
  for t in 127.0.0.1:47999 127.0.0.1:47998 127.0.0.1:47997 127.0.0.1:47996 ::1:47997 ::1:47996; do
    if nc -z -G 2 "${t%:*}" "${t##*:}" 2>/dev/null; then r=OK; oks=$((oks+1)); else r=FAIL; fails=$((fails+1)); fi
    echo "connect $t $r"
  done
  echo "## host agent log lines for these ports since $since"
  grep -h -E '4799[4-9]' "$LIMA_DIR/ha.stderr.log" | python3 -I -c '
import json, sys
since = sys.argv[1]
for l in sys.stdin:
    try: j = json.loads(l)
    except Exception: continue
    if j.get("time", "")[:19] >= since and "msg" in j and "guest agent event" not in j["msg"]: print(j["time"][11:19], j["msg"])
' "$since" | head -20
  echo "## P14 while the listeners are up"
  "$S17_DIR/scripts/s17-probe.sh" --only P14
  local p14=$?
  vm pkill -f '^python3 /tmp/[f]v-pf-listener'; vm rm -f /tmp/fv-pf-listener.py; sleep 1
  echo "guest listeners stopped: $(vm sh -c 'ss -ltnuH | grep -cE ":4799[4-9]\b"' ) left"
  if [[ -z "$mac" && $oks == 0 && $p14 == 0 ]]; then echo "PORTFWD PASS"; else echo "PORTFWD FAIL (mac sockets: $([[ -z "$mac" ]] && echo 0 || wc -l <<<"$mac"), connects ok: $oks, P14 rc $p14)"; fi
}

# ---------------------------------------------------------------- step 13 + narrow lift
vm_connects() { # host:port list; rc 124 = timed out, other non-zero = refused/EPERM
  vm bash -c 'for t in "$@"; do e=$(timeout 3 bash -c "</dev/tcp/${t%:*}/${t#*:}" 2>&1); rc=$?; if [ $rc = 0 ]; then echo "CONNECT $t OK"; else echo "CONNECT $t FAIL rc=$rc ${e##*: }"; fi; done' _ "$@"
}

# One raw UDP DNS query (A registry-1.docker.io) from the VM; dig is not in the VM image.
udp_dns() {
  vm python3 -c 'import socket, sys
q = bytes.fromhex("123401000001000000000000") + b"".join(bytes([len(p)]) + p.encode() for p in "registry-1.docker.io".split(".")) + b"\x00\x00\x01\x00\x01"
s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); s.settimeout(3)
try:
    s.sendto(q, (sys.argv[1], 53)); d = s.recv(512); print("answered,", len(d), "bytes")
except Exception as e: print("no answer:", type(e).__name__, e)' "$1"
}

# The conntrack carry-over test: connections opened during the pull window must not outlive it.
CT_PY='import socket, sys, time, os
host = "registry-1.docker.io"
a = socket.create_connection((host, 443), timeout=5); b = socket.create_connection((host, 443), timeout=5)
print("A,B connected in the window", flush=True)
a.sendall(b"HEAD / HTTP/1.0\r\n\r\n"); a.settimeout(5)
try: d = a.recv(64); print("A (sent in the window): reply", len(d), "bytes", flush=True)
except Exception as e: print("A (sent in the window): no reply", type(e).__name__, flush=True)
t0 = time.time()
while not os.path.exists("/tmp/fv-ct-go") and time.time() - t0 < 60: time.sleep(0.2)
b.settimeout(6)
try:
    b.sendall(b"HEAD / HTTP/1.0\r\n\r\n"); d = b.recv(64)
    print("B (sent after the full rules):", ("reply %d bytes" % len(d)) if d else "EOF, 0 bytes", flush=True)
except Exception as e: print("B (sent after the full rules): no reply", type(e).__name__, flush=True)'

vmnet() {
  echo "## full rules"; vm sudo nft list table inet freevibe
  vm_connects 1.1.1.1:443 "192.168.5.2:$GW_PORT" 192.168.5.2:11434 192.168.5.2:53 192.168.5.2:443
  echo "lima ssh with full rules: $(vm echo ssh-ok)"
  echo "DNS with full rules: $(vm sh -c 'timeout 5 getent hosts registry-1.docker.io >/dev/null && echo resolved || echo "failed rc=$?"')"
  echo "## VM resolver config"; vm sh -c 'resolvectl dns 2>/dev/null | grep -v "^Global: *$"; grep -E "^nameserver" /etc/resolv.conf'
  echo "## narrow pull rules ON $(date -u +%T)"
  local t0; t0=$(now)
  "$S17_DIR/scripts/s17-colima.sh" fw-pull
  vm sudo nft list table inet freevibe
  echo "DNS (fixed resolver): $(vm sh -c 'n=$(timeout 5 getent ahosts registry-1.docker.io | wc -l); [ "$n" -gt 0 ] && echo "resolved ($n entries)" || echo failed')"
  # HTTPS HEAD: only the status line is logged (no headers: docker-ratelimit-source carries the public IP).
  echo "HTTPS HEAD registry-1.docker.io/v2/: $(vm sh -c 'curl -sS -I --max-time 10 https://registry-1.docker.io/v2/ 2>&1 | head -1 | tr -d "\r"')"
  echo "plain HTTP (port 80) to a public address, must be dropped:"; vm_connects 1.1.1.1:80
  echo "host and private addresses, must be dropped:"
  vm_connects "192.168.5.2:$GW_PORT" 192.168.5.2:11434 192.168.5.2:53 192.168.5.2:443 192.168.5.1:443 10.0.0.1:443 172.16.0.1:443 169.254.169.254:443 100.64.0.1:443
  echo "UDP DNS query to the fixed resolver 1.1.1.1 (control, must answer): $(udp_dns 1.1.1.1)"
  echo "UDP DNS query to the host gateway 192.168.5.2, must be dropped: $(udp_dns 192.168.5.2)"
  echo "## negative control: P13 must FAIL in pull mode"
  "$S17_DIR/scripts/s17-probe.sh" --only P13
  echo "## conntrack carry-over: two connections opened in the window"
  vm sh -c 'rm -f /tmp/fv-ct-go /tmp/fv-ct.out'
  printf '%s\n' "$CT_PY" | vm sh -c 'cat >/tmp/fv-ct.py && (setsid nohup python3 /tmp/fv-ct.py >/tmp/fv-ct.out 2>&1 </dev/null &)'
  sleep 4
  "$S17_DIR/scripts/s17-colima.sh" fw-close; echo "full rules re-applied $(date -u +%T); pull window $(secs_since "$t0") s"
  vm sh -c 'touch /tmp/fv-ct-go'; sleep 8
  vm sh -c 'cat /tmp/fv-ct.out; rm -f /tmp/fv-ct.py /tmp/fv-ct-go /tmp/fv-ct.out'
  echo "## full rules again"
  "$S17_DIR/scripts/s17-probe.sh" --only P13
}

# ---------------------------------------------------------------- step 4 (S17 round 3)
# The amended step 4 for real: remove the loaded image (so every layer must come from the registry),
# apply fw-pull.nft, `docker pull <ref>@<index digest>`, re-apply fw.nft at once (a trap re-applies it
# on any exit), then check the pulled content against the pin (state/pin.env and
# state/arm64-manifest.json, read from the registry in round 1), P4 (ID + tree hash) and P13.
# No host-side registry call: the digests are read back from the VM's containerd content store.
PIN_LAYERS=$(jq -r '.layers[].digest' "$S17_DIR/state/arm64-manifest.json" | xargs)
blobs_present() { # "<present>/<pinned>" over the pinned index, arm64 manifest, config and 5 layers
  local ls d n=0 total=0
  ls=$(vm sudo ctr -n moby content ls -q 2>&1)
  for d in "$INDEX_DIGEST" "$ARM64_MANIFEST_DIGEST" "$ARM64_CONFIG_DIGEST" $PIN_LAYERS; do
    total=$((total + 1)); grep -qx "$d" <<<"$ls" && n=$((n + 1))
  done
  echo "$n/$total"
}
blob_sha() { vm sh -c "sudo ctr -n moby content get '$1' | sha256sum | cut -d' ' -f1"; }

pull() {
  local t0 tp t_pull t_win prc crc out id man_d cfg_d idx_sha man_sha cfg_sha layers probe_rc sha errs=()
  echo "## step 4 (S17 round 3) $(date -u +%FT%TZ)"
  echo "engine: $(dk info --format 'id={{.ID}} server={{.ServerVersion}} store={{json .DriverStatus}}')"
  echo "## make the pull real: remove the image docker load put there"
  if dk image inspect "$IMAGE_ID" >/dev/null 2>&1; then dk image rm "$IMAGE_ID"; fi
  sleep 2
  echo "images: $(dk images -a -q | wc -l | tr -d ' '); containers: $(dk ps -a -q | wc -l | tr -d ' '); pinned blobs in the content store: $(blobs_present)"
  echo "## full rules before the window"; "$S17_DIR/scripts/s17-probe.sh" --only P13
  echo "## pull window: fw-pull.nft on $(date -u +%T)"
  t0=$(now)
  if ! "$S17_DIR/scripts/s17-colima.sh" fw-pull; then
    "$S17_DIR/scripts/s17-colima.sh" fw-close; echo "STEP4 FAIL: fw-pull.nft did not apply"; return 1
  fi
  trap '"$S17_DIR/scripts/s17-colima.sh" fw-close; trap - EXIT' EXIT
  vm sudo nft list table inet freevibe
  tp=$(now)
  out=$(dk_t "$T_DOCKER_PULL" pull "$IMAGE_REF@$INDEX_DIGEST" 2>&1); prc=$?
  t_pull=$(secs_since "$tp")
  "$S17_DIR/scripts/s17-colima.sh" fw-close; crc=$?
  t_win=$(secs_since "$t0"); trap - EXIT
  printf '%s\n' "$out"
  echo "pull rc=$prc in ${t_pull}s (deadline ${T_DOCKER_PULL}s); full rules re-applied rc=$crc at $(date -u +%T); window ${t_win}s"
  echo "layers reported 'Pull complete': $(grep -c 'Pull complete' <<<"$out"); 'Already exists': $(grep -c 'Already exists' <<<"$out")"
  [[ "$prc" == 0 ]] || errs+=("pull rc $prc")
  [[ "$crc" == 0 ]] || errs+=("fw-close rc $crc")
  echo "## verify against the pin"
  echo "image inspect: $(dk image inspect -f 'Id={{.Id}} RepoDigests={{json .RepoDigests}} RepoTags={{json .RepoTags}} {{.Os}}/{{.Architecture}}{{with .Variant}}/{{.}}{{end}} Size={{.Size}}' "$IMAGE_ID" 2>&1)"
  id=$(dk image inspect -f '{{.Id}}' "$IMAGE_ID" 2>&1)
  [[ "$id" == "$INDEX_DIGEST" ]] || errs+=(".Id $id != index digest")
  [[ " $ACCEPTED_IDS " == *" $id "* ]] || errs+=(".Id not in acceptedIds")
  echo "pinned blobs in the content store: $(blobs_present)"
  idx_sha=sha256:$(blob_sha "$INDEX_DIGEST")
  man_d=$(vm sudo ctr -n moby content get "$INDEX_DIGEST" | jq -r '.manifests[] | select(.platform.os == "linux" and .platform.architecture == "arm64") | .digest')
  man_sha=sha256:$(blob_sha "$man_d")
  cfg_d=$(vm sudo ctr -n moby content get "$man_d" | jq -r '.config.digest')
  cfg_sha=sha256:$(blob_sha "$cfg_d")
  layers=$(vm sudo ctr -n moby content get "$man_d" | jq -r '.layers[].digest' | xargs)
  echo "index blob:    sha256 $idx_sha; pin $INDEX_DIGEST"
  echo "arm64 entry:   $man_d (blob sha256 $man_sha); pin $ARM64_MANIFEST_DIGEST"
  echo "config:        $cfg_d (blob sha256 $cfg_sha); pin $ARM64_CONFIG_DIGEST"
  echo "layers:        $( [[ "$layers" == "$PIN_LAYERS" ]] && echo "the 5 pinned layer digests, in order" || echo "DIFFER: $layers")"
  [[ "$idx_sha" == "$INDEX_DIGEST" ]] || errs+=("index blob hash")
  [[ "$man_d" == "$ARM64_MANIFEST_DIGEST" && "$man_sha" == "$man_d" ]] || errs+=("arm64 manifest")
  [[ "$cfg_d" == "$ARM64_CONFIG_DIGEST" && "$cfg_sha" == "$cfg_d" ]] || errs+=("config")
  [[ "$layers" == "$PIN_LAYERS" ]] || errs+=("layers")
  echo "## P4 (ID accepted + ROOTFS tree hash) and P13 (full rules) after the window"
  "$S17_DIR/scripts/s17-probe.sh" --only P4,P13; probe_rc=$?
  [[ "$probe_rc" == 0 ]] || errs+=("P4/P13")
  echo "## informative: docker save of the pulled image vs the Prepare tarball"
  mkdir -p "$S17_WORK"; chmod 700 "$S17_WORK"
  dk_t "$T_DOCKER_LOAD" save -o "$S17_WORK/save-check.tar" "$INDEX_DIGEST"
  sha=$(shasum -a 256 "$S17_WORK/save-check.tar" | cut -d' ' -f1); rm -f "$S17_WORK/save-check.tar"
  echo "save sha256 $sha: $([[ "$sha" == "$TARBALL_SHA" ]] && echo "equals" || echo "differs from") the tarball name"
  if ((${#errs[@]})); then echo "STEP4 FAIL: ${errs[*]}"; return 1; fi
  echo "STEP4 PASS (pull ${t_pull}s, window ${t_win}s)"
}

# ---------------------------------------------------------------- step 14
quiesce() {
  local ws name pid cmdline before after1 after2 t0 rc out dt
  ws=$(probe_ws); ensure_run_dir; name="fv-s17v-$(rand 6)"
  fv_create "$name" "$ws" "$RUN_DIR" 600 s17-step14 'i=0; while true; do i=$((i+1)); echo $i >> /work/tick; sleep 0.2; done' >/dev/null
  dk start "$name" >/dev/null; sleep 2
  pid=$(ha_pid); cmdline=$(ps -o args= -p "$pid" | sed "s|$HOME|~|g")
  echo "ha pid $pid: $cmdline"
  echo "mux pids: $(mux_pids); usernet pid: $(usernet_pid)"
  echo "VZ XPC processes before: $(pgrep -f 'com.apple.Virtualization.VirtualMachine' | wc -l | tr -d ' ') (the default profile is Stopped, so all are freevibe's)"
  [[ "$cmdline" == *"hostagent"*"colima-freevibe"* ]] || { echo "STEP14 ABORT: pid is not freevibe's host agent"; return 1; }
  before=$(wc -l <"$ws/tick" | tr -d ' ')
  echo "ticks before kill: $before; kill -9 $pid at $(date -u +%T)"
  kill -9 "$pid"; sleep 3
  after1=$(wc -l <"$ws/tick" | tr -d ' '); sleep 3; after2=$(wc -l <"$ws/tick" | tr -d ' ')
  echo "ticks +3s: $after1, +6s: $after2"
  echo "host agent alive: $(kill -0 "$pid" 2>/dev/null && echo yes || echo no)"
  local xpc; xpc=$(pgrep -f 'com.apple.Virtualization.VirtualMachine' | wc -l | tr -d ' ')
  echo "VZ XPC processes after: $xpc; orphaned mux: '$(mux_pids)'"
  # A-TIMEOUT: the socket must fail. (S17 round 3) This one call has a 10 s deadline
  # (T_DOCKER_QUIESCE; round 2 used 8 s); every other docker call keeps T_DOCKER = 30 s. A hang ends
  # at the deadline with rc 124, which counts. The kill-and-reap after the deadline takes a few tens
  # of ms (verifier: rc 124 after 10.06 s), so up to 1 s past the deadline is allowed.
  t0=$(now); out=$(dk_t "$T_DOCKER_QUIESCE" info --format '{{.ID}}' 2>&1); rc=$?; dt=$(secs_since "$t0")
  echo "timed docker info (deadline ${T_DOCKER_QUIESCE}s): rc=$rc after ${dt}s$([[ $rc == 124 ]] && echo ' (deadline hit: counts as lease lost)'): $(head -c 160 <<<"$out")"
  rm -rf "$ws"
  if [[ "$xpc" == 0 && "$after1" == "$after2" && "$rc" != 0 ]] && python3 -I -c "import sys; sys.exit(0 if $dt <= $T_DOCKER_QUIESCE + 1 else 1)"; then
    echo "STEP14 PASS"
  else echo "STEP14 FAIL"; fi
}

# ---------------------------------------------------------------- step 16
freshvm() {
  local t0 t_del t_start t_sha t_load old_eid eid nc ni sha id rc
  old_eid=$(jq -r .engineId "$ENGINE_JSON" 2>/dev/null)
  echo "## 16a delete --data $(date -u +%T)"
  t0=$(now); "$S17_DIR/scripts/s17-colima.sh" delete-data; rc=$?; t_del=$(secs_since "$t0")
  echo "delete rc=$rc ${t_del}s; left: $(ls -d "$LIMA_DIR" "$CONFIG_DIR" "$FV_LIMA_HOME/_disks/colima-$PROFILE" 2>&1 | sed "s|$HOME|~|g" | tr '\n' ' ')"
  echo "## 16b rewrite colima.yaml + override.yaml, start $(date -u +%T)"
  t0=$(now); "$S17_DIR/scripts/s17-colima.sh" start >/dev/null 2>&1; rc=$?; t_start=$(secs_since "$t0")
  echo "start rc=$rc ${t_start}s"
  eid=$(dk info --format '{{.ID}}'); nc=$(dk ps -a -q | wc -l | tr -d ' '); ni=$(dk images -a -q | wc -l | tr -d ' ')
  echo "fresh engine: id=$eid (previous $old_eid) containers=$nc images=$ni"
  jq -n --arg id "$eid" '{engineId:$id}' >"$ENGINE_JSON"; echo "engine.json rewritten"
  echo "## first probe: P13 (and P14) before anything else"
  "$S17_DIR/scripts/s17-probe.sh" --only P13,P14
  echo "## 16c tarball sha256 + load"
  t0=$(now); sha=$(shasum -a 256 "$TARBALL" | cut -d' ' -f1); t_sha=$(secs_since "$t0")
  echo "tarball sha256 $sha ($([[ "$sha" == "$TARBALL_SHA" ]] && echo match || echo MISMATCH)) ${t_sha}s; size $(stat -f %z "$TARBALL")"
  [[ "$sha" == "$TARBALL_SHA" ]] || { echo "STEP16 FAIL: tarball mismatch, not loaded"; return 1; }
  t0=$(now); dk_t "$T_DOCKER_LOAD" load -i "$TARBALL"; rc=$?; t_load=$(secs_since "$t0")
  id=$(dk image inspect -f '{{.Id}}' "$IMAGE_ID" 2>&1)
  echo "load rc=$rc ${t_load}s; .Id=$id; images now: $(dk images -a -q | wc -l | tr -d ' ')"
  echo "TOTAL fresh VM: $(python3 -I -c "print(round($t_del+$t_start+$t_sha+$t_load,2))") s (delete $t_del + start $t_start + sha $t_sha + load $t_load)"
  if [[ "$eid" != "$old_eid" && "$nc" == 0 && "$ni" == 0 && "$id" == "$IMAGE_ID" ]]; then echo "STEP16 FRESH PASS"; else echo "STEP16 FRESH FAIL"; fi
}

# Unfiltered window on the current boot: when the first rules were applied vs DHCP and docker.
bootwin() {
  vm sh -c 'sudo journalctl -b -o short-precise --no-pager 2>/dev/null | grep -E "freevibe-fw|DHCPv4 address|eth0: Gained carrier|Starting docker.service|Started docker.service|cloud-init-local|Reached target Network is Online|Reached target Preparation for Network" | grep -v -E "pam_|sudo" | head -20'
  echo "## cloud-init bootcmd output"; vm sh -c 'sudo grep -n "freevibe-fw" /var/log/cloud-init-output.log /var/log/cloud-init.log 2>/dev/null | head -6'
}

lease() {
  vm sh -c 'date -u +%T; ip -4 addr show eth0 | grep -E "inet|valid_lft"; sudo cat /run/systemd/netif/leases/* 2>/dev/null | grep -E "LIFETIME|T1|T2"; sudo journalctl -b -u systemd-networkd --no-pager | tail -5'
}

# step 15: copy-in timing and disk use. SRC is a fixture tree (the real freevibe tree is off-limits).
copyin() {
  local src=$1 tag=$2 stage="$S17_WORK/.staging" ws="$S17_WORK/ws" base="$FV_HOME/sandboxes/s17-copyin/base"
  rm -rf "$stage" "$ws" "$base"; mkdir -p "$stage" "$(dirname "$base")"
  local files bytes; files=$(find "$src" -type f | wc -l | tr -d ' '); bytes=$(find "$src" -type f -exec stat -f %z {} + | awk '{s+=$1} END {print s}')
  sync; local df0 t0 t1 t2 t3 df1
  df0=$(df -k "$HOME" | awk 'NR==2{print $4}')
  t0=$(now)
  ( cd "$src" && find . -type d ) | while IFS= read -r d; do
    mkdir -p "$stage/$d"
    find "$src/$d" -maxdepth 1 -type f -print0 | xargs -0 -n 2000 sh -c 'cp -c -p "$@" "$0"' "$stage/$d"
  done
  t1=$(now)
  local bad; bad=$(cd "$src" && find . -type f -print0 | xargs -0 shasum -a 256 | (cd "$stage" && shasum -a 256 -c --quiet - 2>&1) | wc -l | tr -d ' ')
  t2=$(now)
  mv "$stage" "$ws"; cp -c -R "$ws" "$base"
  t3=$(now); sync
  df1=$(df -k "$HOME" | awk 'NR==2{print $4}')
  echo "copyin[$tag]: $files files, $bytes bytes; cp -c per folder $(python3 -I -c "print(round($t1-$t0,3))")s; sha256 verify $(python3 -I -c "print(round($t2-$t1,3))")s (mismatches $bad); rename + cp -c -R base $(python3 -I -c "print(round($t3-$t2,3))")s; free-space delta $(( (df0-df1) ))KiB"
  rm -rf "$ws" "$(dirname "$base")"
}

keepawake() {
  pmset -g batt | head -1
  sleep 600 & local sp=$!
  caffeinate -s -t 30 -w "$sp" & local cp=$!
  sleep 5; echo "+5s: $(pmset -g assertions | grep -E "caffeinate|PreventSystemSleep " | tr -s ' ' | tr '\n' '|')"
  sleep 35; echo "+40s: $(pmset -g assertions | grep -E "caffeinate|PreventSystemSleep " | tr -s ' ' | tr '\n' '|')"
  echo "caffeinate alive at +40s: $(kill -0 "$cp" 2>/dev/null && echo yes || echo no); sleep 600 alive: $(kill -0 "$sp" 2>/dev/null && echo yes || echo no)"
  kill "$sp" "$cp" 2>/dev/null; wait 2>/dev/null
}

spotlight() {
  local word="fvspot$(rand 16)" f="$S17_WORK/fv-spotlight-canary.txt"
  local cword="fvctl$(rand 16)" cf="$S17_DIR/tmp-extra/spotlight-control.txt"
  mkdir -p "$S17_WORK"; printf '%s\n' "$word" >"$f"
  printf '%s\n' "$cword" >"$cf"
  echo "wrote canary + control $(date -u +%T); waiting 120 s"; sleep 120
  local hits chits
  hits=$(mdfind "$word" 2>/dev/null); chits=$(mdfind "$cword" 2>/dev/null)
  echo "mdfind canary (work root) after 120 s: '${hits}'"
  echo "mdfind control (indexed folder) after 120 s: '${chits}'"
  rm -f "$f" "$cf"
  if [[ -z "$hits" && -n "$chits" ]]; then echo "STEP18 PASS"; elif [[ -z "$chits" ]]; then echo "STEP18 INCONCLUSIVE (control not indexed either)"; else echo "STEP18 FAIL"; fi
}

case "${1:-}" in
  leftovers|deadline|attach|identity|portfwd|vmnet|pull|quiesce|freshvm|bootwin|lease|keepawake|spotlight) "$1" ;;
  copyin) shift; copyin "$@" ;;
  *) sed -n '8,26p' "$0"; exit 2 ;;
esac
