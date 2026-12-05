#!/bin/bash
# S17 measurement scripts: run by hand on the owner's Mac for the F.3 gate (docs/design/sandbox.md
# Part F.3; results in docs/research/sandbox-s17.md and src/agent/sandbox/gate.ts). freevibe itself
# never runs them. Committed as recorded. s17-probe.sh, s17-latency.sh and s17-vm.sh expect an S17
# run folder laid out as <dir>/scripts/s17-*.sh plus <dir>/state/ (pin.env, arm64-manifest.json;
# engine.json is written there) and <dir>/tmp-extra/, not this repo's scripts/sandbox/.
#
# s17-colima.sh: freevibe's dedicated Colima profile for the S17 gate (design §15.6).
#
# Usage: s17-colima.sh <command> [args]
#   write-config [extra-mount...]  write colima.yaml (mounts, dns, nftables provision) and Lima's override.yaml
#   start [extra-mount...]         write-config, then colima start -p freevibe with the §15.6 args
#   start-plain                    colima start -p freevibe (saved config; step 20 cold start)
#   stop | stop-force              colima stop -p freevibe [--force]
#   delete-data                    colima delete -p freevibe -f --data (fresh VM, A-DELETE)
#   legacy-delete-data             the same, for the round-1 profile under ~/.colima (one-off migration)
#   recover                        after a host-agent death: kill freevibe's orphaned ssh mux, stop --force
#   fw-pull | fw-close | fw-status VM firewall: narrow pull rules (C8 only), full rules, list
#   snapshot <label>               user-visible side effects: contexts, config hashes, colima list
#
# S17_FIX=0 writes the round-1 configuration (no override.yaml, host resolver on) for the
# negative control of P14; the default is the round-2 configuration.
#
# Every colima and docker call runs with the env §15.6 prescribes ({PATH: fixed, HOME,
# DOCKER_CONFIG: ~/.freevibe/sandboxes/docker-config}) plus COLIMA_HOME=~/.freevibe/colima
# (A-HOME), under a hard timeout (A-TIMEOUT, run_t in s17-common.sh).
set -euo pipefail
# shellcheck source=/dev/null
source "$(dirname "${BASH_SOURCE[0]}")/s17-common.sh"

S17_FIX="${S17_FIX:-1}"
# Fixed resolver for the C8 pull window (A-DNS): the host agent's DNS server is off.
FV_RESOLVERS="1.1.1.1, 1.0.0.1"

ensure_dirs() {
  mkdir -p "$WORK_ROOT" "$DOCKER_CFG" "$CONFIG_DIR" "$(dirname "$LIMA_OVERRIDE")"
  chmod 700 "$WORK_ROOT" "$FV_HOME" "$FV_HOME/sandboxes" "$DOCKER_CFG" "$FV_COLIMA_HOME"
}

# Full rules, installed on every boot (S17 round 2, A-FW2):
# - output: loopback, and replies on connections the host opened (Lima's SSH): `ct direction reply`.
#   A connection the VM itself opened during a pull window is NOT accepted once these rules are
#   back, so nothing opened in the window outlives it.
# - forward: nothing (freevibe's containers use --network none; a bridged container must not egress).
FW_RULES='table inet freevibe
delete table inet freevibe
table inet freevibe {
  chain output {
    type filter hook output priority filter - 10; policy drop;
    oifname "lo" accept
    ct direction reply ct state established,related accept
  }
  chain forward {
    type filter hook forward priority filter - 10; policy drop;
  }
}'

# Pull rules (C8 window only, A-LIFT): the full rules plus DNS to the fixed resolvers and TCP 443
# to public IPv4 addresses. Every non-public range is dropped first, 192.168.5.0/24 (the host
# gateway and Lima's network) included. Swapped in and out atomically with one `nft -f`.
FW_PULL_RULES='table inet freevibe
delete table inet freevibe
table inet freevibe {
  set resolvers4 {
    type ipv4_addr
    elements = { '"$FV_RESOLVERS"' }
  }
  set nonpublic4 {
    type ipv4_addr
    flags interval
    elements = { 0.0.0.0/8, 10.0.0.0/8, 100.64.0.0/10, 127.0.0.0/8, 169.254.0.0/16, 172.16.0.0/12, 192.0.0.0/24, 192.0.2.0/24, 192.168.0.0/16, 198.18.0.0/15, 198.51.100.0/24, 203.0.113.0/24, 224.0.0.0/3 }
  }
  chain output {
    type filter hook output priority filter - 10; policy drop;
    oifname "lo" accept
    ct direction reply ct state established,related accept
    ip daddr @nonpublic4 drop
    ip daddr @resolvers4 meta l4proto { tcp, udp } th dport 53 accept
    meta nfproto ipv4 tcp dport 443 accept
  }
  chain forward {
    type filter hook forward priority filter - 10; policy drop;
  }
}'

# Lima's per-home override (A-PORTFWD): no guest port is ever forwarded to the Mac, whatever
# address it binds, TCP or UDP; and the host agent's DNS server is off (A-DNS). Unix-socket
# forwards (docker.sock, containerd.sock) are separate rules and are kept.
OVERRIDE_YAML='# Written by freevibe (S17 round 2). Do not edit: freevibe rewrites it before every start.
# Lima reads this file for every instance under this Colima home, which holds only freevibe.
portForwards:
  - guestIP: 127.0.0.1
    guestPortRange: [1, 65535]
    proto: any
    ignore: true
  - guestIP: 0.0.0.0
    guestIPMustBeZero: false
    guestPortRange: [1, 65535]
    proto: any
    ignore: true
hostResolver:
  enabled: false
'

write_config() {
  ensure_dirs
  local mounts="  - location: $WORK_ROOT
    writable: true"
  local m
  for m in "$@"; do
    mounts="$mounts
  - location: $m
    writable: true"
  done
  local rules_indented pull_indented fw_script dns
  rules_indented=$(printf '%s\n' "$FW_RULES" | sed 's/^/      /')
  pull_indented=$(printf '%s\n' "$FW_PULL_RULES" | sed 's/^/      /')
  fw_script="    script: |
      #!/bin/sh
      set -eu
      if ! command -v nft >/dev/null 2>&1; then
        echo \"freevibe-fw: nft is not installed; VM egress is NOT filtered\" >&2
        exit 1
      fi
      mkdir -p /etc/freevibe
      cat >/etc/freevibe/fw.nft <<'EOF'
$rules_indented
      EOF
      cat >/etc/freevibe/fw-pull.nft <<'EOF'
$pull_indented
      EOF
      nft -f /etc/freevibe/fw.nft
      cat >/etc/systemd/system/freevibe-fw.service <<'EOF'
      [Unit]
      Description=freevibe VM firewall, applied before any network comes up
      DefaultDependencies=no
      After=local-fs.target
      Before=network-pre.target
      Wants=network-pre.target
      [Service]
      Type=oneshot
      RemainAfterExit=yes
      ExecStart=/usr/sbin/nft -f /etc/freevibe/fw.nft
      ExecStart=/bin/echo freevibe-fw: applied by freevibe-fw.service
      [Install]
      WantedBy=sysinit.target
      EOF
      systemctl enable freevibe-fw.service >/dev/null 2>&1 || echo \"freevibe-fw: could not enable freevibe-fw.service\" >&2
      echo \"freevibe-fw: applied\""
  if [[ "$S17_FIX" == 1 ]]; then dns="[$FV_RESOLVERS]"; else dns=null; fi
  # Three entries with the same script (A-BOOTGAP, S17 round 2). The script also installs
  # freevibe-fw.service (Before=network-pre.target), so every boot after the first is filtered
  # before systemd-networkd starts. On the first boot of a fresh VM:
  #  - mode boot: cloud-init bootcmd (measured: runs in cloud-init.service, about 1.7 s after DHCP,
  #    before dockerd; Lima's template comment says cloud-init-local, the journal says otherwise);
  #  - mode dependency: inside boot.Linux/30-install-packages.sh, before Lima's own apt step;
  #  - mode system: the design's entry (§15.6), re-applies the same table later in boot.
  cat >"$COLIMA_YAML.tmp" <<YAML
# Written by freevibe (S17 round 2). Do not edit: freevibe rewrites it before every start.
cpu: 2
disk: 20
memory: 3
arch: aarch64
runtime: docker
modelRunner: docker
hostname: colima-$PROFILE
kubernetes:
  enabled: false
  version: v1.35.0+k3s1
  k3sArgs:
    - --disable=traefik
  port: 0
autoActivate: false
network:
  address: false
  mode: shared
  interface: en0
  preferredRoute: false
  dns: $dns
  dnsHosts: {}
  hostAddresses: false
  gatewayAddress: 192.168.5.2
forwardAgent: false
docker: {}
vmType: vz
portForwarder: none
rosetta: false
binfmt: true
nestedVirtualization: false
mountType: virtiofs
mountInotify: false
cpuType: ""
provision:
  - mode: boot
$fw_script
  - mode: dependency
$fw_script
  - mode: system
$fw_script
sshConfig: false
sshPort: 0
mounts:
$mounts
diskImage: $CACHED_IMAGE
forceDiskImage: false
rootDisk: 20
env: {}
YAML
  mv "$COLIMA_YAML.tmp" "$COLIMA_YAML"
  if [[ "$S17_FIX" == 1 ]]; then
    printf '%s' "$OVERRIDE_YAML" >"$LIMA_OVERRIDE.tmp" && mv "$LIMA_OVERRIDE.tmp" "$LIMA_OVERRIDE"
  else
    rm -f "$LIMA_OVERRIDE"
  fi
}

start_args() {
  local a=(start -p "$PROFILE" -V "$WORK_ROOT:w")
  local m
  for m in "$@"; do a+=(-V "$m:w"); done
  a+=(--activate=false --port-forwarder none --cpus 2 --memory 3 --disk 20
      --vm-type vz --mount-type virtiofs -i "$CACHED_IMAGE")
  printf '%s\n' "${a[@]}"
}

cmd_start() {
  write_config "$@"
  local args=() line
  while IFS= read -r line; do args+=("$line"); done < <(start_args "$@")
  echo "+ COLIMA_HOME=~/.freevibe/colima colima ${args[*]}" | sed "s|$HOME|~|g" >&2
  colima_t "$T_COLIMA_START" "${args[@]}"
}

# The round-1 profile lived under ~/.colima. Delete it (and only it) with --data, once.
legacy_delete_data() {
  run_t "$T_COLIMA_DELETE" env -i PATH="$FIXED_PATH" HOME="$HOME" DOCKER_CONFIG="$DOCKER_CFG" \
    "$COLIMA_BIN" delete -p "$PROFILE" -f --data
}

# After a host-agent death the ssh ControlMaster survives and holds docker.sock (S17 step 14).
recover() {
  local p
  p=$(mux_pids)
  echo "orphaned mux pids (freevibe ControlPath only): '${p}'"
  # shellcheck disable=SC2086
  [[ -z "$p" ]] || kill -9 $p
  colima_t "$T_COLIMA_STOP" stop -p "$PROFILE" --force
}

fw_pull() { vm sudo nft -f /etc/freevibe/fw-pull.nft && echo "freevibe-fw: pull rules on (DNS to $FV_RESOLVERS, public TCP 443)"; }
fw_close() { vm sudo nft -f /etc/freevibe/fw.nft && echo "freevibe-fw: full rules re-applied"; }
fw_status() { vm sudo nft list table inet freevibe; }

snapshot() {
  local label="${1:-snapshot}"
  echo "## $label $(date -u +%FT%TZ)"
  run_t 20 docker context ls
  echo "context show: $(run_t 20 docker context show)"
  shasum -a 256 "$HOME/.docker/config.json" "$HOME/.colima/default/colima.yaml" "$HOME/.ssh/config" \
    "$HOME/.colima/ssh_config" "$HOME/.colima/_lima/colima/lima.yaml" "$HOME/.colima/_lima/_config/networks.yaml" 2>&1 | sed "s|$HOME|~|"
  echo "~/.colima/_lima/_config: $(ls "$HOME/.colima/_lima/_config" | tr '\n' ' ')"
  echo "~/.docker/contexts/meta: $(ls "$HOME/.docker/contexts/meta/" | tr '\n' ' ')"
  echo "freevibe docker-config contexts: $(ls "$DOCKER_CFG/contexts/meta/" 2>/dev/null | tr '\n' ' ')"
  stat -f '%m %z %N' "$HOME/.colima/_lima/_disks/colima/datadisk" "$HOME/.colima/_lima/colima/disk" | sed "s|$HOME|~|"
  echo "\$ colima list (user's ~/.colima)"; run_t 20 "$COLIMA_BIN" list
  echo "\$ colima list (COLIMA_HOME=~/.freevibe/colima)"; colima_t 20 list
}

case "${1:-}" in
  write-config) shift; write_config "$@" ;;
  start) shift; cmd_start "$@" ;;
  start-plain) colima_t "$T_COLIMA_START" start -p "$PROFILE" ;;
  stop) colima_t "$T_COLIMA_STOP" stop -p "$PROFILE" ;;
  stop-force) colima_t "$T_COLIMA_STOP" stop -p "$PROFILE" --force ;;
  delete-data) colima_t "$T_COLIMA_DELETE" delete -p "$PROFILE" -f --data ;;
  legacy-delete-data) legacy_delete_data ;;
  recover) recover ;;
  fw-pull) fw_pull ;;
  fw-close) fw_close ;;
  fw-status) fw_status ;;
  snapshot) shift; snapshot "$@" ;;
  *) sed -n '8,26p' "$0"; exit 2 ;;
esac
