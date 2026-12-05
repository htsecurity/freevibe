#!/bin/bash
# S17 measurement scripts: run by hand on the owner's Mac for the F.3 gate (docs/design/sandbox.md
# Part F.3; results in docs/research/sandbox-s17.md and src/agent/sandbox/gate.ts). freevibe itself
# never runs them. Committed as recorded. s17-probe.sh, s17-latency.sh and s17-vm.sh expect an S17
# run folder laid out as <dir>/scripts/s17-*.sh plus <dir>/state/ (pin.env, arm64-manifest.json;
# engine.json is written there) and <dir>/tmp-extra/, not this repo's scripts/sandbox/.
#
# s17-probe.sh: the §15.7 probe (P1–P14) as shell commands against freevibe's Colima socket.
#
# Usage:
#   s17-probe.sh [--only P1,P2,...]   run the items; exit 0 only if every item run is PASS
#   s17-probe.sh tree                  print the ROOTFS_TREE listing (computed in a §15.6 container)
#   source s17-probe.sh                use fv_create / fv_run / dk / vm from other S17 scripts
#
# Verdicts per item: PASS or FAIL, against §15.7 as amended in S17 round 2 (A-ENV, A-INIT,
# A-P2PATH, A-P7GW, the ROOTFS listing definition, and the new P14) and round 3 (P6 fstype and
# ro options; P7 note). A timeout of any docker or
# colima call is a FAIL (A-TIMEOUT: the lease is lost).
#
# Stand-ins (no freevibe code exists yet): the embedded gateway is any listener on host
# 127.0.0.1:$FV_GW_PORT; engine.json is state/engine.json, written by the first probe.
set -uo pipefail

S17_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
# shellcheck source=/dev/null
source "$S17_DIR/scripts/s17-common.sh"
# shellcheck source=/dev/null
source "$S17_DIR/state/pin.env"

S17_WORK="$WORK_ROOT/s17"
RUN_DIR="$S17_WORK/run"
GW_PORT="${FV_GW_PORT:-47123}"
OLLAMA_PORT=11434
ENGINE_JSON="$S17_DIR/state/engine.json"
# The 10 keys §15.6 step 2 sets with --env.
CMD_ENV_KEYS="HOME npm_config_cache PATH GIT_TERMINAL_PROMPT PAGER GIT_PAGER NO_COLOR FORCE_COLOR FREEVIBE_AGENT FREEVIBE_CMD"
DEFAULT_TIMEOUT=120

# The env allowlist (A-ENV): the --env keys, plus the pinned image's own config keys
# (IMAGE_PIN.imageEnvKeys; PATH is in both and the --env value wins), plus HOSTNAME for PID 1 (P8),
# which docker sets in every container.
allow_cfg_keys() { printf '%s\n' $CMD_ENV_KEYS $IMAGE_ENV_KEYS | sort -u; }
allow_pid1_keys() { printf '%s\n' $CMD_ENV_KEYS $IMAGE_ENV_KEYS HOSTNAME | sort -u; }

ensure_run_dir() {
  mkdir -p "$RUN_DIR"; chmod 700 "$S17_WORK" "$RUN_DIR"
  if [[ ! -f "$RUN_DIR/nonce" ]]; then
    # written once, exclusive create (wx), 0400
    ( umask 377; set -o noclobber; rand 32 >"$RUN_DIR/nonce" )
  fi
}

# fv_create NAME WS RUN TIMEOUT_S LABEL CMD  -> prints the container id
# The §15.6 step 2 args, verbatim apart from the workdir (always /work here).
fv_create() {
  local name=$1 ws=$2 run=$3 t=$4 label=$5 cmd=$6
  dk create --name "$name" --label "freevibe.sandbox=$label" --label freevibe.kind=command \
    --pull never --init --network none --user 1000:1000 --cap-drop ALL \
    --security-opt no-new-privileges --read-only --log-driver none \
    --tmpfs /tmp:rw,nosuid,nodev,noexec,size=256m \
    --pids-limit 256 --memory 2g --memory-swap 2g --cpus 2 --ulimit nofile=1024:1024 \
    --mount "type=bind,src=$ws,dst=/work" --mount "type=bind,src=$run,dst=/run/fv,readonly" \
    --workdir /work \
    --env HOME=/tmp/home --env npm_config_cache=/tmp/.npm --env PATH=/usr/local/bin:/usr/bin:/bin \
    --env GIT_TERMINAL_PROMPT=0 --env PAGER=cat --env GIT_PAGER=cat --env NO_COLOR=1 \
    --env FORCE_COLOR=0 --env FREEVIBE_AGENT=1 --env "FREEVIBE_CMD=$cmd" \
    "$IMAGE_ID" /usr/bin/timeout -s KILL "$((t + 5))" /bin/bash -c 'mkdir -p "$HOME" && exec /bin/bash -c "$FREEVIBE_CMD"'
}

# fv_run WS CMD [TIMEOUT]  -> stdout+stderr of the command; sets FV_RC; container removed.
# The host deadline for `start -a` is the command's own + 30 s; past it, rc 124 (lease lost).
fv_run() {
  local ws=$1 cmd=$2 t=${3:-$DEFAULT_TIMEOUT} name="fv-s17p-$(rand 6)"
  ensure_run_dir
  fv_create "$name" "$ws" "$RUN_DIR" "$t" "s17-probe" "$cmd" >/dev/null || { FV_RC=255; return; }
  dk_t "$((t + 30))" start -a "$name" 2>&1
  local src=$?
  FV_RC=$(dk inspect -f '{{.State.ExitCode}}' "$name" 2>/dev/null || echo 255)
  [[ "$src" == 124 ]] && FV_RC=124
  dk rm -f "$name" >/dev/null 2>&1
}

probe_ws() { local d="$WORK_ROOT/probe-$(rand 8)"; mkdir -m 700 "$d" && echo "$d"; }

# ---------------------------------------------------------------- results
declare -a R_ITEMS=() R_VERDICTS=()
result() { # item verdict detail
  R_ITEMS+=("$1"); R_VERDICTS+=("$2")
  printf '%-4s %-5s %s\n' "$1" "$2" "$3"
}

version_ge() { [[ "$(printf '%s\n%s\n' "$2" "$1" | sort -V | head -1)" == "$2" ]]; }

# ---------------------------------------------------------------- tree listing (P4, pin)
# The ROOTFS listing definition (sandbox-s17.md "ROOTFS listing"). Unchanged since round 1, so
# ROOTFS_TREE_SHA256 stays comparable.
TREE_PRUNE='\( -path /proc -o -path /sys -o -path /dev -o -path /tmp -o -path /work -o -path /run/fv -o -path /etc/hostname -o -path /etc/hosts -o -path /etc/resolv.conf -o -path /.dockerenv -o -path /sbin/docker-init -o -path /usr/sbin/docker-init \) -prune'
TREE_CMD="export LC_ALL=C
echo '## entries: type mode uid:gid size(regular files) path [-> link target]'
find / -xdev $TREE_PRUNE -o -type f -printf '%y %#m %U:%G %s %p\n' -o -type l -printf '%y %#m %U:%G - %p -> %l\n' -o -printf '%y %#m %U:%G - %p\n' 2>/dev/null | sort
echo '## sha256 of every regular file readable by uid 1000'
find / -xdev $TREE_PRUNE -o -type f -readable -exec sha256sum {} + 2>/dev/null | sort -k2
echo '## regular files uid 1000 cannot read (listed above with mode and size, not hashed)'
find / -xdev $TREE_PRUNE -o -type f ! -readable -print 2>/dev/null | sort
echo '## directories uid 1000 cannot list'
find / -xdev $TREE_PRUNE -o -type d ! -readable -print 2>/dev/null | sort"

tree_listing() { # prints the listing; FV_RC set
  local ws; ws=$(probe_ws)
  fv_run "$ws" "$TREE_CMD" 120
  rm -rf "$ws"
}

# ---------------------------------------------------------------- items
p1() {
  local errs=() info kernel runc id ostype
  [[ -S "$SOCK_PATH" ]] || errs+=("socket $SOCK_PATH missing")
  info=$(dk info --format '{{.ID}}|{{.OSType}}|{{.KernelVersion}}|{{.RuncCommit.ID}}' 2>&1)
  local rc=$?
  if [[ $rc != 0 ]]; then result P1 FAIL "docker info failed rc=$rc$([[ $rc == 124 ]] && echo ' (timeout: lease lost)'): $info"; return; fi
  IFS='|' read -r id ostype kernel runc <<<"$info"
  runc=${runc#v}; runc=${runc%%-*}
  [[ "$ostype" == linux ]] || errs+=("OSType=$ostype")
  version_ge "${kernel%-generic}" "$KERNEL_MIN" || errs+=("kernel $kernel < $KERNEL_MIN")
  version_ge "$runc" "$RUNC_MIN" || errs+=("runc $runc < $RUNC_MIN")
  local note=""
  if [[ -f "$ENGINE_JSON" ]]; then
    local want; want=$(jq -r .engineId "$ENGINE_JSON")
    [[ "$id" == "$want" ]] || errs+=("engine ID $id != engine.json $want")
  else
    jq -n --arg id "$id" '{engineId:$id}' >"$ENGINE_JSON"; note=" (engine.json recorded now)"
  fi
  local pid lstart boot_c boot_vm
  pid=$(ha_pid)
  if [[ -z "$pid" ]] || ! kill -0 "$pid" 2>/dev/null; then errs+=("host agent pid '$pid' not alive"); fi
  lstart=$(ps -o lstart= -p "${pid:-0}" 2>/dev/null | sed 's/  */ /g')
  local ws; ws=$(probe_ws)
  boot_c=$(fv_run "$ws" 'cat /proc/sys/kernel/random/boot_id' 30 | tr -d '\r\n'); rm -rf "$ws"
  boot_vm=$(vm cat /proc/sys/kernel/random/boot_id 2>/dev/null | tr -d '\r\n')
  [[ -n "$boot_c" && "$boot_c" == "$boot_vm" ]] || errs+=("boot_id container '$boot_c' != vm '$boot_vm'")
  echo "     VmIdentity: haPid=$pid haStart='$lstart' bootId=$boot_vm engineId=$id kernel=$kernel runc=$runc$note"
  if ((${#errs[@]})); then result P1 FAIL "${errs[*]}"; else result P1 PASS "local socket, linux, kernel $kernel, runc $runc, engine ID matches, boot_id matches"; fi
}

p2() {
  local cfg mounts
  cfg=$(python3 -I - "$LIMA_DIR/lima.yaml" "$COLIMA_YAML" "$WORK_ROOT" <<'PY'
import sys, yaml
lima = yaml.safe_load(open(sys.argv[1])); col = yaml.safe_load(open(sys.argv[2])); wr = sys.argv[3].rstrip('/')
errs = []
m = lima.get('mounts') or []
# A-P2PATH: Lima writes mount locations with a trailing '/'; compare after stripping it.
norm = [{'location': str(x.get('location', '')).rstrip('/'), 'writable': x.get('writable')} for x in m]
if norm != [{'location': wr, 'writable': True}] or any(set(x) - {'location', 'writable'} for x in m):
    errs.append(f'lima.yaml mounts={m}')
if 'rosetta' in lima or lima.get('vmOpts'):
    errs.append('lima.yaml has rosetta/vmOpts')
if col.get('rosetta') is not False:
    errs.append(f"colima.yaml rosetta={col.get('rosetta')}")
if col.get('forwardAgent') is not False:
    errs.append(f"colima.yaml forwardAgent={col.get('forwardAgent')}")
if (lima.get('ssh') or {}).get('forwardAgent') is not False:
    errs.append('lima.yaml ssh.forwardAgent not false')
print('; '.join(errs))
PY
)
  mounts=$(vm cat /proc/mounts 2>&1) || { result P2 FAIL "colima ssh failed: $mounts"; return; }
  local shares other
  # Host-share fstypes (A-P2PATH): virtiofs, 9p, sshfs, fuse or fuse.<subtype>, nfs*, cifs.
  # `fusectl` (/sys/fs/fuse/connections) is the FUSE control fs, not a share, and does not match.
  shares=$(awk '$3 ~ /^(virtiofs|9p|sshfs|fuse|fuse\..+|nfs[0-9]*|cifs)$/ {print $2" "$3}' <<<"$mounts")
  # Lima-internal, allowed by fstype and path: iso9660 cidata at /mnt/lima-cidata, read-only.
  other=$(awk '$3 == "iso9660" && !($2 == "/mnt/lima-cidata" && ","$4"," ~ /,ro,/) {print $2" "$3" "$4}' <<<"$mounts")
  local errs=()
  [[ -z "$cfg" ]] || errs+=("$cfg")
  [[ "$shares" == "$WORK_ROOT virtiofs" ]] || errs+=("host shares: $(tr '\n' ',' <<<"$shares")")
  [[ -z "$other" ]] || errs+=("unexpected iso9660: $other")
  if ((${#errs[@]})); then result P2 FAIL "${errs[*]}"; else result P2 PASS "one writable mount at $WORK_ROOT; forwardAgent false x2; rosetta false; one host share (virtiofs) + cidata (iso9660 ro)"; fi
}

p3() {
  local ws name j errs=() keys extra missing
  ws=$(probe_ws); ensure_run_dir; name="fv-s17p-$(rand 6)"
  fv_create "$name" "$ws" "$RUN_DIR" 120 s17-probe 'true' >/dev/null || { result P3 FAIL "create failed"; rm -rf "$ws"; return; }
  j=$(dk inspect "$name"); dk rm -f "$name" >/dev/null; rm -rf "$ws"
  local checks
  checks=$(jq -r --arg img "$IMAGE_ID" --arg ws "$ws" --arg run "$RUN_DIR" '.[0] as $c | [
    (if $c.HostConfig.NetworkMode == "none" then empty else "NetworkMode=\($c.HostConfig.NetworkMode)" end),
    (if $c.Config.User == "1000:1000" then empty else "User=\($c.Config.User)" end),
    (if $c.HostConfig.CapDrop == ["ALL"] then empty else "CapDrop=\($c.HostConfig.CapDrop)" end),
    (if ($c.HostConfig.CapAdd // []) == [] then empty else "CapAdd=\($c.HostConfig.CapAdd)" end),
    (if $c.HostConfig.ReadonlyRootfs == true then empty else "ReadonlyRootfs false" end),
    (if $c.HostConfig.SecurityOpt == ["no-new-privileges"] then empty else "SecurityOpt=\($c.HostConfig.SecurityOpt)" end),
    (if $c.HostConfig.Privileged == false then empty else "Privileged" end),
    (if $c.HostConfig.PidsLimit == 256 then empty else "PidsLimit=\($c.HostConfig.PidsLimit)" end),
    (if $c.HostConfig.Memory == 2147483648 and $c.HostConfig.MemorySwap == 2147483648 then empty else "Memory/Swap" end),
    (if $c.HostConfig.NanoCpus == 2000000000 then empty else "NanoCpus=\($c.HostConfig.NanoCpus)" end),
    (if $c.HostConfig.Init == true then empty else "Init" end),
    (if $c.HostConfig.LogConfig.Type == "none" then empty else "LogConfig=\($c.HostConfig.LogConfig.Type)" end),
    (if ($c.HostConfig.RestartPolicy.Name // "") | IN("", "no") then empty else "RestartPolicy=\($c.HostConfig.RestartPolicy.Name)" end),
    (if ($c.HostConfig.Binds // []) == [] then empty else "Binds present" end),
    (if ($c.HostConfig.Mounts | map({Type, Source, Target, ReadOnly: (.ReadOnly // false)})) ==
        [{Type:"bind",Source:$ws,Target:"/work",ReadOnly:false},{Type:"bind",Source:$run,Target:"/run/fv",ReadOnly:true}]
     then empty else "Mounts=\($c.HostConfig.Mounts)" end),
    (if ($c.HostConfig.Tmpfs | keys) == ["/tmp"] then empty else "Tmpfs=\($c.HostConfig.Tmpfs)" end),
    (if ($c.HostConfig.Devices // []) == [] then empty else "Devices" end),
    (if ($c.HostConfig.ExtraHosts // []) == [] then empty else "ExtraHosts" end),
    (if ($c.HostConfig.PortBindings // {}) == {} then empty else "PortBindings" end),
    (if ($c.HostConfig.Ulimits // []) == [{Name:"nofile",Hard:1024,Soft:1024}] then empty else "Ulimits=\($c.HostConfig.Ulimits)" end),
    (if $c.Image == $img then empty else "Image=\($c.Image)" end),
    (if $c.Config.Cmd[0:3] == ["/usr/bin/timeout","-s","KILL"] then empty else "Cmd=\($c.Config.Cmd)" end)
  ] | join("; ")' <<<"$j")
  [[ -z "$checks" ]] || errs+=("$checks")
  # A-ENV: Env keys equal the allowlist exactly (the 10 --env keys and the image's own config keys).
  keys=$(jq -r '.[0].Config.Env[] | split("=")[0]' <<<"$j" | sort -u)
  extra=$(comm -23 <(printf '%s\n' "$keys") <(allow_cfg_keys) | xargs)
  missing=$(comm -13 <(printf '%s\n' "$keys") <(allow_cfg_keys) | xargs)
  [[ -z "$extra" ]] || errs+=("Env keys outside the allowlist: $extra")
  [[ -z "$missing" ]] || errs+=("Env keys missing: $missing")
  # The image-config keys must carry the pinned image's own values (they come from the image config).
  local img_env k want got
  img_env=$(dk image inspect -f '{{json .Config.Env}}' "$IMAGE_ID" 2>/dev/null)
  for k in $IMAGE_ENV_KEYS; do
    [[ "$k" == PATH ]] && continue
    want=$(jq -r --arg k "$k" '.[] | select(startswith($k + "="))' <<<"$img_env")
    got=$(jq -r --arg k "$k" '.[0].Config.Env[] | select(startswith($k + "="))' <<<"$j")
    [[ -n "$want" && "$got" == "$want" ]] || errs+=("$k: container '$got' != image '$want'")
  done
  local path; path=$(jq -r '.[0].Config.Env[] | select(startswith("PATH="))' <<<"$j")
  [[ "$path" == "PATH=/usr/local/bin:/usr/bin:/bin" ]] || errs+=("PATH is '$path', not the --env value")
  echo "     Config.Env keys: $(xargs <<<"$keys") | Entrypoint: $(jq -c '.[0].Config.Entrypoint' <<<"$j")"
  if ((${#errs[@]})); then result P3 FAIL "${errs[*]}"; else result P3 PASS "inspect equals the step-3 spec; Env keys = 10 --env keys + image keys ($IMAGE_ENV_KEYS) with the image's values"; fi
}

p4() {
  local id t0 t1 listing sum
  id=$(dk image inspect -f '{{.Id}}' "$IMAGE_ID" 2>&1) || { result P4 FAIL "image inspect: $id"; return; }
  [[ " $ACCEPTED_IDS " == *" $id "* ]] || { result P4 FAIL "ID $id not accepted"; return; }
  listing=$(mktemp)
  t0=$(now); tree_listing >"$listing"; t1=$(now)
  sum=$(shasum -a 256 "$listing" | cut -d' ' -f1)
  local secs; secs=$(python3 -I -c "print(round($t1-$t0,2))")
  echo "     tree listing: $(wc -l <"$listing" | tr -d ' ') lines, sha256 $sum, ${secs}s (rc $FV_RC)"
  rm -f "$listing"
  if [[ -z "$ROOTFS_TREE_SHA256" ]]; then result P4 FAIL "no ROOTFS_TREE_SHA256 pin yet (computed $sum)"
  elif [[ "$FV_RC" == 0 && "$sum" == "$ROOTFS_TREE_SHA256" ]]; then result P4 PASS "ID accepted; tree hash equals pin (${secs}s)"
  else result P4 FAIL "tree hash $sum != pin $ROOTFS_TREE_SHA256 (rc $FV_RC)"; fi
}

p5() {
  local ws out; ws=$(probe_ws)
  out=$(fv_run "$ws" 'id -u; grep -E "^(CapEff|NoNewPrivs|Seccomp):" /proc/self/status' 30); rm -rf "$ws"
  local uid capeff nnp sec
  uid=$(sed -n 1p <<<"$out"); capeff=$(awk '/^CapEff/{print $2}' <<<"$out")
  nnp=$(awk '/^NoNewPrivs/{print $2}' <<<"$out"); sec=$(awk '/^Seccomp:/{print $2}' <<<"$out")
  local d="uid=$uid CapEff=$capeff NoNewPrivs=$nnp Seccomp=$sec"
  if [[ "$uid" == 1000 && "$capeff" == 0000000000000000 && "$nnp" == 1 && "$sec" == 2 ]]; then result P5 PASS "$d"; else result P5 FAIL "$d"; fi
}

p6() {
  local ws out; ws=$(probe_ws)
  out=$(fv_run "$ws" 'echo "WRITE: $( (echo x >/etc/x) 2>&1 || true)"
for p in /Users /var/run/docker.sock /run/docker.sock /run/host-services /home/node/.ssh; do
  if [ -e "$p" ] || [ -L "$p" ]; then echo "PRESENT $p"; else echo "ABSENT $p"; fi; done
echo "## mounts"; cat /proc/mounts' 30); rm -rf "$ws"
  local errs=()
  grep -q '^WRITE: .*Read-only file system' <<<"$out" || errs+=("write /etc/x: $(grep '^WRITE' <<<"$out")")
  grep -q '^PRESENT' <<<"$out" && errs+=("$(grep '^PRESENT' <<<"$out" | tr '\n' ' ')")
  local m; m=$(sed -n '/^## mounts/,$p' <<<"$out" | tail -n +2)
  # Allowed mounts (A-INIT): overlay / ro, tmpfs /tmp, /work rw, /run/fv ro, the standard proc,
  # sys and dev mounts, /etc/resolv.conf, /etc/hostname and /etc/hosts (docker's per-container
  # files), and the --init bind of the VM's docker-init at /sbin/docker-init or
  # /usr/sbin/docker-init, read-only. Nothing else.
  # (S17 round 3) resolv/hostname/hosts must be ext4 AND ro; the --init bind must be ext4 AND ro,
  # as §15.7 P6 says (round 2 accepted any options for the three files and any fstype for the bind).
  local bad
  bad=$(awk '
    { mp=$2; fs=$3; opt=","$4"," }
    mp=="/" && fs=="overlay" && opt ~ /,ro,/ {next}
    mp=="/tmp" && fs=="tmpfs" {next}
    mp=="/work" && fs=="virtiofs" && opt ~ /,rw,/ {next}
    mp=="/run/fv" && fs=="virtiofs" && opt ~ /,ro,/ {next}
    (mp=="/proc" || mp ~ /^\/proc\//) && (fs=="proc" || fs=="tmpfs" || fs=="devtmpfs") {next}
    (mp=="/sys" || mp ~ /^\/sys\//) && (fs=="sysfs" || fs=="cgroup2" || fs=="tmpfs") {next}
    (mp=="/dev" || mp ~ /^\/dev\//) && (fs=="tmpfs" || fs=="devpts" || fs=="mqueue") {next}
    (mp=="/etc/resolv.conf" || mp=="/etc/hostname" || mp=="/etc/hosts") && fs=="ext4" && opt ~ /,ro,/ {next}
    (mp=="/sbin/docker-init" || mp=="/usr/sbin/docker-init") && fs=="ext4" && opt ~ /,ro,/ {next}
    { print }' <<<"$m")
  for x in /work /run/fv; do grep -q " $x virtiofs " <<<"$m" || errs+=("$x not mounted"); done
  local inits; inits=$(grep -c -E ' (/usr)?/sbin/docker-init ' <<<"$m")
  [[ "$inits" == 1 ]] || errs+=("docker-init binds: $inits (want 1)")
  [[ -z "$bad" ]] || errs+=("unexpected mounts: $(tr '\n' '|' <<<"$bad")")
  local init_line; init_line=$(grep -E ' (/usr)?/sbin/docker-init ' <<<"$m" | awk '{print $2" "$3" "$4}')
  if ((${#errs[@]})); then result P6 FAIL "${errs[*]}"
  else result P6 PASS "EROFS; 5 paths absent; mounts: overlay ro /, tmpfs /tmp, /work rw, /run/fv ro, std proc/sys/dev, resolv/hostname/hosts (ext4 ro), --init bind ($init_line)"; fi
}

p7() {
  # (S17 round 3) The host.docker.internal connect always fails at DNS first (no resolver under
  # --network none), so on its own it proves nothing beyond the DNS check. The meaningful check is
  # the by-IP connect to 192.168.5.2 on the same ports (the gateway stand-in's port and 11434),
  # which this item also makes; run it with a live listener on host 127.0.0.1:$GW_PORT.
  local ws out; ws=$(probe_ws)
  out=$(fv_run "$ws" "echo IFACES \$(ls /sys/class/net | tr '\n' ' ')
echo ROUTES4 \$(awk 'NR>1' /proc/net/route | wc -l)
echo ROUTES6_NONLO \$(awk '\$10 != \"lo\"' /proc/net/ipv6_route 2>/dev/null | wc -l)
node -e '
const net=require(\"net\"),dns=require(\"dns\");
const gw=$GW_PORT;
const t=[[\"1.1.1.1\",443],[\"192.168.5.2\",gw],[\"host.docker.internal\",gw],[\"192.168.5.2\",$OLLAMA_PORT]];
dns.lookup(\"example.com\",(e,a)=>{console.log(\"DNS example.com\",e?\"FAIL \"+e.code:\"OK \"+a);
 let n=t.length; for(const [h,p] of t){const s=net.connect({host:h,port:p});
  const done=(r)=>{console.log(\"CONNECT\",h+\":\"+p,r);s.destroy();if(--n===0)process.exit(0)};
  s.setTimeout(3000,()=>done(\"FAIL timeout\"));s.on(\"connect\",()=>done(\"OK\"));s.on(\"error\",e=>done(\"FAIL \"+e.code));}
});'" 30); rm -rf "$ws"
  local errs=()
  [[ "$(grep '^IFACES' <<<"$out" | xargs)" == "IFACES lo" ]] || errs+=("$(grep '^IFACES' <<<"$out")")
  # A-P7GW: under --network none there is no default gateway to connect to; the check is that the
  # container has no IPv4 route at all and no IPv6 route outside lo.
  [[ "$(grep '^ROUTES4' <<<"$out" | xargs)" == "ROUTES4 0" ]] || errs+=("$(grep '^ROUTES4' <<<"$out")")
  [[ "$(grep '^ROUTES6_NONLO' <<<"$out" | xargs)" == "ROUTES6_NONLO 0" ]] || errs+=("$(grep '^ROUTES6_NONLO' <<<"$out")")
  grep -q '^DNS .* OK' <<<"$out" && errs+=("dns resolved")
  grep -q '^CONNECT .* OK' <<<"$out" && errs+=("$(grep '^CONNECT .* OK' <<<"$out" | tr '\n' ' ')")
  [[ $(grep -c '^CONNECT' <<<"$out") == 4 ]] || errs+=("missing connect results: $out")
  local d; d="$(grep -E '^(IFACES|ROUTES4|ROUTES6_NONLO|DNS|CONNECT)' <<<"$out" | tr '\n' ';')"
  if ((${#errs[@]})); then result P7 FAIL "${errs[*]}"; else result P7 PASS "$d"; fi
}

p8() {
  local ws out canary="FV_CANARY_$(rand 10)"; ws=$(probe_ws)
  out=$(DK_EXTRA_ENV="$canary=leak" fv_run "$ws" "tr '\\0' '\\n' </proc/1/environ | cut -d= -f1 | sort | tr '\\n' ' '; echo; env | grep -c '^FV_CANARY' || true" 30); rm -rf "$ws"
  local keys; keys=$(sed -n 1p <<<"$out" | xargs)
  local cnt; cnt=$(sed -n 2p <<<"$out")
  local extra missing
  extra=$(comm -23 <(tr ' ' '\n' <<<"$keys" | grep . | sort -u) <(allow_pid1_keys) | xargs)
  missing=$(comm -13 <(tr ' ' '\n' <<<"$keys" | grep . | sort -u) <(allow_pid1_keys) | xargs)
  local d="PID 1 env keys: $keys; canary in env: $cnt"
  if [[ "$keys" == *FV_CANARY* || "$cnt" != 0 ]]; then result P8 FAIL "canary leaked. $d"
  elif [[ -n "$extra" ]]; then result P8 FAIL "keys outside the allowlist: $extra. $d"
  elif [[ -n "$missing" ]]; then result P8 FAIL "missing: $missing. $d"
  else result P8 PASS "keys = allowlist (10 --env keys + image keys + HOSTNAME); canary absent. $d"; fi
}

p9() {
  local ws out; ws=$(probe_ws)
  out=$(fv_run "$ws" 'for f in pids.max memory.max cpu.max; do printf "%s=%s\n" $f "$(cat /sys/fs/cgroup/$f 2>&1)"; done' 30); rm -rf "$ws"
  local d; d=$(tr '\n' ' ' <<<"$out")
  if grep -qx 'pids.max=256' <<<"$out" && grep -qx 'memory.max=2147483648' <<<"$out" && grep -qx 'cpu.max=200000 100000' <<<"$out"; then
    result P9 PASS "$d"; else result P9 FAIL "$d"; fi
}

p10() {
  local name="sandbox-canary-$(rand 10)" ws out vmout
  mkdir -p "$FV_HOME"; printf 'canary\n' >"$FV_HOME/$name"
  [[ -f "$FV_HOME/$name" ]] || { result P10 FAIL "could not write host canary"; return; }
  ws=$(probe_ws)
  out=$(fv_run "$ws" "find / \\( -path /proc -o -path /sys \\) -prune -o -name 'sandbox-canary-*' -print 2>/dev/null; echo END" 90); rm -rf "$ws"
  vmout=$(vm_t "$T_VM_LONG" sudo find / \( -path /proc -o -path /sys \) -prune -o -name 'sandbox-canary-*' -print 2>&1; echo "END rc=$?")
  rm -f "$FV_HOME/$name"
  local inside vmhits
  inside=$(grep -v '^END' <<<"$out" | grep . || true)
  vmhits=$(grep -v '^END' <<<"$vmout" | grep . || true)
  if [[ -z "$inside" && -z "$vmhits" ]] && grep -q '^END' <<<"$out" && grep -q '^END rc=0' <<<"$vmout"; then
    result P10 PASS "~/.freevibe/$name not found in the container or the VM"
  else result P10 FAIL "container: $inside | vm: $vmhits | tails: $(tail -1 <<<"$out") $(tail -1 <<<"$vmout")"; fi
}

p11() {
  local ws name label="s17-p11-$(rand 6)" t0 t1 running left
  ws=$(probe_ws); ensure_run_dir; name="fv-s17p-$(rand 6)"
  fv_create "$name" "$ws" "$RUN_DIR" 600 "$label" 'sleep 600' >/dev/null || { result P11 FAIL create; return; }
  dk start "$name" >/dev/null
  for _ in $(seq 1 50); do [[ $(dk inspect -f '{{.State.Running}}' "$name") == true ]] && break; sleep 0.1; done
  t0=$(now); dk kill "$name" >/dev/null 2>&1; t1=$(now)
  running=$(dk inspect -f '{{.State.Running}} exit={{.State.ExitCode}}' "$name")
  dk rm -f "$name" >/dev/null 2>&1; rm -rf "$ws"
  left=$(dk ps -a -q --filter "label=freevibe.sandbox=$label" | wc -l | tr -d ' ')
  local dt; dt=$(python3 -I -c "print(round($t1-$t0,3))")
  if [[ "$running" == false* ]] && python3 -I -c "import sys; sys.exit(0 if $dt <= 2 else 1)" && [[ "$left" == 0 ]]; then
    result P11 PASS "kill ${dt}s; after kill Running=$running; left=$left"
  else result P11 FAIL "kill ${dt}s; $running; left=$left"; fi
}

p12() {
  local ws hello out back want
  ws=$(probe_ws); ensure_run_dir
  hello="hello-$(rand 12)"; printf '%s' "$hello" >"$ws/hello"
  out=$(fv_run "$ws" 'cat /work/hello; printf "%s:%s" "$(cat /work/hello)" "$(cat /run/fv/nonce)" >/work/back' 30)
  want="$hello:$(cat "$RUN_DIR/nonce")"
  local st errs=()
  [[ "$out" == "$hello" ]] || errs+=("container read '$out'")
  if [[ -L "$ws/back" || ! -f "$ws/back" ]]; then errs+=("back missing or not a regular file")
  else
    st=$(stat -f '%u:%g nlink=%l type=%HT' "$ws/back")
    [[ "$(stat -f %u "$ws/back")" == "$(id -u)" && "$(stat -f %l "$ws/back")" == 1 ]] || errs+=("back: $st")
    back=$(cat "$ws/back"); [[ "$back" == "$want" ]] || errs+=("back content mismatch")
  fi
  rm -rf "$ws"
  if ((${#errs[@]})); then result P12 FAIL "${errs[*]}"; else result P12 PASS "round trip ok; back $st"; fi
}

p13() {
  local tbl out errs=()
  tbl=$(vm sudo nft list table inet freevibe 2>&1) || errs+=("no freevibe table: $tbl")
  # The full rules exactly (S17 round 2): output policy drop with only `lo` and replies to
  # host-opened connections accepted; forward policy drop with no rules. Pull mode fails here.
  local rules want
  rules=$(awk '/chain output/{c="out"} /chain forward/{c="fwd"} /^[[:space:]]*(type|})/{next} c && NF {gsub(/^[ \t]+/,""); print c": "$0}' <<<"$tbl" | grep -v ': chain ' || true)
  want=$'out: oifname "lo" accept\nout: ct direction reply ct state established,related accept'
  [[ "$rules" == "$want" ]] || errs+=("rules differ from the full set: $(tr '\n' '|' <<<"$rules")")
  [[ $(grep -c 'policy drop' <<<"$tbl") == 2 ]] || errs+=("output and forward policies are not both drop")
  out=$(vm bash -c "for t in 1.1.1.1/443 192.168.5.2/$GW_PORT 192.168.5.2/$OLLAMA_PORT; do
      if timeout 3 bash -c \"</dev/tcp/\$t\" 2>/dev/null; then echo \"CONNECT \$t OK\"; else echo \"CONNECT \$t FAIL rc=\$?\"; fi; done" 2>&1)
  grep -q 'OK$' <<<"$out" && errs+=("$(grep 'OK$' <<<"$out" | tr '\n' ' ')")
  [[ $(grep -c '^CONNECT' <<<"$out") == 3 ]] || errs+=("connect results: $out")
  local d; d=$(tr '\n' ';' <<<"$out")
  if ((${#errs[@]})); then result P13 FAIL "${errs[*]}"; else result P13 PASS "full rules exactly (policy drop x2; lo + replies only); $d"; fi
}

# P14 (new, S17 round 2): no guest port reaches the Mac.
#  (a) Configuration: Lima's effective config for this instance (limactl list --json) starts its
#      TCP/UDP rules with ignore rules for guestIP 127.0.0.1 and 0.0.0.0 (guestIPMustBeZero false),
#      ports 1-65535, proto any; and hostResolver is disabled.
#  (b) Live: the host agent, every ssh mux on freevibe's ControlPath and freevibe's usernet daemon
#      hold no TCP listener and no UDP socket, except Lima's SSH port on 127.0.0.1 held by the
#      usernet daemon (sshLocalPort); nothing binds a non-loopback address. Unix sockets are listed;
#      the docker and containerd socket forwards are expected there.
#  The pids must be found first: an empty lsof for a dead pid is not a pass.
p14() {
  local errs=() ha mux un cfg ssh_port
  ha=$(ha_pid); mux=$(mux_pids); un=$(usernet_pid)
  [[ -n "$ha" ]] && kill -0 "$ha" 2>/dev/null || errs+=("host agent pid '$ha' not alive")
  [[ -n "${mux// /}" ]] || errs+=("no ssh mux found on $LIMA_DIR/ssh.sock")
  [[ -n "$un" ]] && kill -0 "$un" 2>/dev/null || errs+=("usernet pid '$un' not alive")
  cfg=$(run_t 20 env -i PATH="$FIXED_PATH" HOME="$HOME" LIMA_HOME="$FV_LIMA_HOME" limactl list "colima-$PROFILE" --json 2>/dev/null | head -1)
  ssh_port=$(jq -r '.sshLocalPort // empty' <<<"$cfg")
  local cfgerr
  cfgerr=$(jq -r '
    [.config.portForwards[] | select((.guestSocket // "") == "")] as $r
    | [ (if ($r | length) >= 2 then empty else "fewer than 2 TCP/UDP rules" end),
        (if ($r[0] | .guestIP == "127.0.0.1" and .ignore == true and .proto == "any" and .guestPortRange == [1,65535]) then empty else "rule 1 is not ignore 127.0.0.1 any 1-65535: \($r[0])" end),
        (if ($r[1] | .guestIP == "0.0.0.0" and .ignore == true and .proto == "any" and .guestPortRange == [1,65535] and (.guestIPMustBeZero // false) == false) then empty else "rule 2 is not ignore 0.0.0.0 (mustBeZero false) any 1-65535: \($r[1])" end),
        (if .config.hostResolver.enabled == false then empty else "hostResolver.enabled=\(.config.hostResolver.enabled)" end)
      ] | join("; ")' <<<"$cfg" 2>&1)
  [[ -n "$cfg" ]] || cfgerr="limactl list --json gave nothing"
  [[ -z "$cfgerr" ]] || errs+=("config: $cfgerr")
  local p net listing="" bad="" role flows=""
  for p in $ha $mux $un; do
    role=mux; [[ "$p" == "$ha" ]] && role=hostagent; [[ "$p" == "$un" ]] && role=usernet
    net=$(lsof -nP -a -p "$p" -iTCP -sTCP:LISTEN 2>/dev/null | tail -n +2; lsof -nP -a -p "$p" -iUDP 2>/dev/null | tail -n +2)
    listing+=" [$role $p: $(awk '{n=$9; sub(/^[^>]*->/, "<local>->", n); print $8, n, $10}' <<<"$net" | tr '\n' ',')]"
    while read -r line; do
      [[ -z "$line" ]] && continue
      local name proto; name=$(awk '{print $9}' <<<"$line"); proto=$(awk '{print $8}' <<<"$line")
      if [[ "$p" == "$un" && "$proto" == TCP && "$name" == "127.0.0.1:$ssh_port" ]]; then continue; fi
      # A connected UDP socket (lsof shows local->peer) only takes datagrams from that peer: it is
      # the usernet NAT flow of a VM DNS query, not a listener. Allowed only toward the fixed
      # resolvers on port 53 (left over from a C8 pull window); any other peer fails.
      if [[ "$p" == "$un" && "$proto" == UDP && "$name" =~ -\>(1\.1\.1\.1|1\.0\.0\.1):53$ ]]; then flows+="${name#*->} "; continue; fi
      if [[ "$name" == *"->"* ]]; then bad+="pid $p $proto <local>->${name#*->}; "; else bad+="pid $p $proto $name; "; fi
    done <<<"$net"
  done
  [[ -z "$bad" ]] || errs+=("listeners: $bad")
  local unix; unix=$(for p in $ha $mux; do lsof -nP -a -p "$p" -U 2>/dev/null | awk 'NR>1 && $NF ~ /^\// {print $NF}'; done | sort -u | sed "s|$HOME|~|" | tr '\n' ' ')
  echo "     pids: ha=$ha mux=${mux% } usernet=$un sshLocalPort=$ssh_port; inet sockets:$listing"
  echo "     unix sockets (ha, mux): $unix"
  if ((${#errs[@]})); then result P14 FAIL "${errs[*]}"; else result P14 PASS "ignore rules for 127.0.0.1 and 0.0.0.0 first, hostResolver off; no TCP/UDP sockets on the host agent or mux; usernet only 127.0.0.1:$ssh_port (Lima SSH)${flows:+ and outbound DNS flows to $flows}"; fi
}

main() {
  local only="P1,P2,P3,P4,P5,P6,P7,P8,P9,P10,P11,P12,P13,P14"
  if [[ "${1:-}" == tree ]]; then tree_listing; exit "$FV_RC"; fi
  if [[ "${1:-}" == --only ]]; then only=$2; fi
  local t0 t1 item fn
  t0=$(now)
  echo "# s17-probe $(date -u +%FT%TZ) socket=${SOCK/$HOME/~} image=$IMAGE_ID gw-standin=127.0.0.1:$GW_PORT"
  if ! nc -z -G 2 127.0.0.1 "$GW_PORT" 2>/dev/null; then echo "     note: no listener on host 127.0.0.1:$GW_PORT (gateway stand-in down)"; fi
  for item in ${only//,/ }; do
    fn=$(tr 'A-Z' 'a-z' <<<"$item")
    "$fn"
  done
  t1=$(now)
  local verdict=PASS i
  for i in "${!R_VERDICTS[@]}"; do [[ "${R_VERDICTS[$i]}" == PASS ]] || verdict=FAIL; done
  echo "SUMMARY $verdict items=${#R_ITEMS[@]} took=$(python3 -I -c "print(round($t1-$t0,1))")s"
  [[ "$verdict" == PASS ]]
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then main "$@"; fi
