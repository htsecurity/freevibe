#!/bin/bash
# S17 measurement scripts: run by hand on the owner's Mac for the F.3 gate (docs/design/sandbox.md
# Part F.3; results in docs/research/sandbox-s17.md and src/agent/sandbox/gate.ts). freevibe itself
# never runs them. Committed as recorded. s17-probe.sh, s17-latency.sh and s17-vm.sh expect an S17
# run folder laid out as <dir>/scripts/s17-*.sh plus <dir>/state/ (pin.env, arm64-manifest.json;
# engine.json is written there) and <dir>/tmp-extra/, not this repo's scripts/sandbox/.
#
# s17-common.sh: shared paths, scrubbed env and hard timeouts for the S17 scripts (sourced, not run).
#
# S17 round 2 (amendment A-HOME): freevibe's Colima profile lives under its OWN Colima home,
# COLIMA_HOME=~/.freevibe/colima, so Lima's per-home override file
# ($COLIMA_HOME/_lima/_config/override.yaml) applies to freevibe's VM only. The user's ~/.colima
# (the `default` profile, its user-v2 network, its ssh_config) is never read or written.
#
# A-TIMEOUT: every docker / colima call goes through run_t, which runs the command in its own
# process group and SIGKILLs the whole group when the deadline passes (rc 124). A timeout is
# treated like any other failure: the lease is lost.

PROFILE=freevibe
WORK_ROOT="$HOME/.freevibe-work"
FV_HOME="$HOME/.freevibe"
FV_COLIMA_HOME="$FV_HOME/colima"
FV_LIMA_HOME="$FV_COLIMA_HOME/_lima"
DOCKER_CFG="$FV_HOME/sandboxes/docker-config"
FIXED_PATH=/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin
COLIMA_BIN=/opt/homebrew/bin/colima
DOCKER_BIN=/opt/homebrew/bin/docker
CONFIG_DIR="$FV_COLIMA_HOME/$PROFILE"
COLIMA_YAML="$CONFIG_DIR/colima.yaml"
LIMA_DIR="$FV_LIMA_HOME/colima-$PROFILE"
LIMA_OVERRIDE="$FV_LIMA_HOME/_config/override.yaml"
SOCK_PATH="$CONFIG_DIR/docker.sock"
SOCK="unix://$SOCK_PATH"
CACHED_IMAGE="$HOME/Library/Caches/colima/caches/b0992ab88f5a3c0c436bbb3065c01466f20dc1dd0eb0a60299d410176f21a1c3"

# Deadlines in seconds (A-TIMEOUT). Measured worst cases in S17: start 21.6 s, stop 2.2 s,
# load 2.4 s, docker info < 0.1 s, P10's VM find about 3 s.
T_DOCKER=30        # info, inspect, ps, create, kill, rm, image inspect
T_DOCKER_QUIESCE=10 # (S17 round 3) step 14 only: the timed `docker info` after the host agent is killed
T_DOCKER_LOAD=120  # docker load of the ~84 MB tarball
T_DOCKER_PULL=300  # (S17 round 3) step 4 / C8 only: docker pull of the ~81 MB image by index digest
T_COLIMA_START=180
T_COLIMA_STOP=60
T_COLIMA_DELETE=60
T_VM=60            # colima ssh one-shots
T_VM_LONG=180      # colima ssh with a whole-disk find (P10)

# run_t SECS CMD...: CMD in its own process group; SIGKILL to the group at the deadline.
# Exit code: CMD's own, or 124 on timeout (like coreutils timeout). No dependency beyond perl.
run_t() {
  local secs=$1; shift
  /usr/bin/perl -e '
    my $t = shift @ARGV;
    my $pid = fork();
    die "fork: $!" unless defined $pid;
    if ($pid == 0) { setpgrp(0, 0); exec { $ARGV[0] } @ARGV or exit 127; }
    $SIG{ALRM} = sub { kill "KILL", -$pid; waitpid($pid, 0); exit 124; };
    for my $s (qw(TERM INT HUP)) { $SIG{$s} = sub { kill "KILL", -$pid; waitpid($pid, 0); exit 143; }; }
    alarm $t;
    waitpid($pid, 0);
    my $st = $?;
    alarm 0;
    exit(($st & 127) ? 128 + ($st & 127) : ($st >> 8));
  ' "$secs" "$@"
}

# The env §15.6 prescribes for every freevibe spawn, plus freevibe's own Colima home.
fv_env() {
  env -i PATH="$FIXED_PATH" HOME="$HOME" DOCKER_CONFIG="$DOCKER_CFG" COLIMA_HOME="$FV_COLIMA_HOME" \
    ${DK_EXTRA_ENV:-} "$@"
}
# Guard (S17 round 2): if COLIMA_HOME does not exist, colima 0.10.3 silently falls back to the
# user's ~/.colima (measured: `colima list` then showed the user's `default`). Never call colima
# for freevibe unless freevibe's home exists.
colima_t() {
  local t=$1; shift
  [[ -d "$FV_COLIMA_HOME" && ! -L "$FV_COLIMA_HOME" ]] || { echo "refused: $FV_COLIMA_HOME missing (colima would fall back to ~/.colima)" >&2; return 125; }
  run_t "$t" env -i PATH="$FIXED_PATH" HOME="$HOME" DOCKER_CONFIG="$DOCKER_CFG" COLIMA_HOME="$FV_COLIMA_HOME" "$COLIMA_BIN" "$@"; }
dk_t() { local t=$1; shift; run_t "$t" env -i PATH="$FIXED_PATH" HOME="$HOME" DOCKER_CONFIG="$DOCKER_CFG" COLIMA_HOME="$FV_COLIMA_HOME" ${DK_EXTRA_ENV:-} "$DOCKER_BIN" -H "$SOCK" "$@"; }
dk() { dk_t "$T_DOCKER" "$@"; }
vm_t() { local t=$1; shift; colima_t "$t" ssh -p "$PROFILE" -- "$@"; }
vm() { vm_t "$T_VM" "$@"; }

now() { /usr/bin/python3 -I -c 'import time;print(f"{time.time():.3f}")' 2>/dev/null || python3 -I -c 'import time;print(f"{time.time():.3f}")'; }
rand() { LC_ALL=C tr -dc 'a-z0-9' </dev/urandom | head -c "${1:-8}"; }

# Host-side processes of freevibe's VM (used by P14, quiesce and the recovery).
ha_pid() { cat "$LIMA_DIR/ha.pid" 2>/dev/null; }
# Lima's ssh ControlMaster renames itself "ssh: <ControlPath> [mux]"; match only freevibe's path.
mux_pids() { pgrep -f "^ssh: $LIMA_DIR/ssh.sock \[mux\]" 2>/dev/null | tr '\n' ' '; }
usernet_pid() { cat "$FV_LIMA_HOME/_networks/user-v2/usernet_user-v2.pid" 2>/dev/null; }
