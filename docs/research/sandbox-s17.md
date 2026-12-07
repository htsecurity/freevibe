# S17 gate run on this Mac (2026-12-04)

Design: [`docs/design/sandbox.md`](../design/sandbox.md) §15.2, §15.5–§15.8, §15.10.4, Part F.3 (`sandbox-design.md` below is that file). Scripts: [`scripts/sandbox/`](../../scripts/sandbox/). Machine-readable record: [`sandbox-s17-gate-values.json`](sandbox-s17-gate-values.json), a byte copy of the run's `s17/gate-values.json`; [`src/agent/sandbox/gate.ts`](../../src/agent/sandbox/gate.ts) holds its values. Raw output for every step is in `s17/logs/NN-*.log`. Pins and listings are in `s17/state/`. The logs and `s17/state/` stay in the owner's private run folder and are not committed; the log names below (`r2/09`, `r3/02`, …) refer to them. In this copy the home folder is written `/Users/<user>`.

## Machine and approvals

- **Machine.** macOS 27.0.1 (26A434), arm64, on AC power.
- **Tools.**
  - colima 0.10.3 (`00f6c297`), limactl 2.2.0, docker CLI 29.8.0.
  - In the freevibe VM: Docker Engine 29.5.2, kernel 6.8.0-117-generic, Ubuntu 24.04.4, runc 1.3.5, nftables 1.0.9.
- **Owner approvals (2026-12-04, «VM nueva + descargar Node»):**
  - a new `freevibe` profile with 2 CPUs, 3 GiB and 20 GiB, using the cached image;
  - pull `node:24-bookworm-slim` (linux/arm64) by digest into the freevibe engine;
  - anonymous registry metadata reads;
  - deleting and recreating the profile (step 16).
- **Never done:**
  - The `default` profile was never started, stopped or changed.
  - The user's docker context was not changed.
  - No `pmset sleepnow`, so step 19 was skipped.
  - No AI or paid calls, no brew.
  - `/Users/<user>/proyectosfuturo/freevibe` was not read or written. Step 15 used fixtures instead.
- **Spawn environment.** Every `colima` and `docker` call ran with the env §15.6 prescribes: `env -i PATH=<fixed> HOME=$HOME DOCKER_CONFIG=~/.freevibe/sandboxes/docker-config`, plus `-H unix://$HOME/.colima/freevibe/docker.sock` for docker. So Colima created its `colima-freevibe` context in freevibe's own docker-config dir, never in `~/.docker`.

## Scripts (committed as [`scripts/sandbox/*.sh`](../../scripts/sandbox/))

| Script | What it does |
|---|---|
| [`s17-common.sh`](../../scripts/sandbox/s17-common.sh) | Sourced by the others: freevibe's paths, the scrubbed spawn env and the hard deadlines (`run_t`, `colima_t`, `dk_t`) |
| [`s17-colima.sh`](../../scripts/sandbox/s17-colima.sh) | Writes `~/.freevibe/colima/freevibe/colima.yaml` (round 1: `~/.colima/freevibe/`; A-HOME since round 2) and Lima's `override.yaml`: one writable mount, `portForwarder: none`, `autoActivate: false`, `forwardAgent: false`, `rosetta: false`, and the nftables `provision` (modes `boot`, `dependency` and `system` since round 2, same script; A-BOOTGAP). It also runs `start` / `stop` / `delete [--data]` with the §15.6 args, `fw-open` / `fw-close` / `fw-status`, and `snapshot` (contexts and config hashes). |
| [`s17-probe.sh`](../../scripts/sandbox/s17-probe.sh) | P1–P14 per §15.7 (P14 since round 2) against the freevibe socket; `tree` prints the ROOTFS listing; can be sourced (`fv_create` holds the §15.6 step 2 args verbatim) |
| [`s17-latency.sh`](../../scripts/sandbox/s17-latency.sh) | step 7 |
| [`s17-vm.sh`](../../scripts/sandbox/s17-vm.sh) | Steps 9, 10, 11, 12 (`identity`), 13, 14, 15 (`copyin`), 17, 18, and the DHCP `lease` watch. (S17 round 3) Also step 4 (`pull`). |

**Stand-ins**, because no freevibe code exists yet:
- **Embedded gateway.** A throwaway listener, `nc -lk 127.0.0.1 47123`.
- **`engine.json`.** It is `s17/state/engine.json`, written by the first probe.

Times: "UTC" is marked; log lines from `colima`/`journalctl` and file mtimes are local time (CET, UTC+1).

## Result

(Round 1. Round 2 at the end of this file supersedes it: `UNATTENDED_GATE_PASSED = true` under the amended rule. (S17 round 3) Round 3 re-ran step 4 for real under the pull rules and keeps `true`; see "Round 3" at the end.)

**`UNATTENDED_GATE_PASSED = false`.** The F.3 gate needs steps 2, 3, 4, 5, 8, 9, 10, 12, 13 and 14 to pass. Two of them fail strictly:
- **Step 8**: P3, P6 and P8 are AMEND (the design's own §15.6 args produce a container that the literal §15.7 wording rejects). P6 alone decides it: the `--init` bind of `/usr/sbin/docker-init` is a mount outside P6's list.
- **Step 14**: quiescence is proven (VZ process gone, writes stopped), but the Pass column's "the socket fails" was not observed: the docker call hung until killed by hand, and no erroring call was logged.

The gate would pass once §15.6/§15.7 adopt A-ENV and A-INIT (step 8 re-run) and A-TIMEOUT (step 14 re-run with a timed docker call that must fail). Independently of the gate rule, the port-forwarding finding (A-PORTFWD) should block grade `auto` until fixed.

| step | verdict | key numbers |
|---|---|---|
| 1 work root | done | 0700, `.metadata_never_index`, tmutil excluded |
| 2 create, no download | PASS | 21.78 s, cache unchanged |
| 3 P2 by hand | PASS | one virtiofs share + cidata |
| 4 pin + pull | PASS (adapted: direct pull) | pull 5.5 s; `.Id` = index digest |
| 5 contexts | PASS | unchanged after start, stop, restart, final stop |
| 6 `--mount` unshared | PASS | rc 125 |
| 7 latency | PASS | `true` 0.187 / 0.200 s; `node -e 0` 0.193 / 0.202 s (median / p95) |
| 8 probe | **FAIL strict** (AMEND P3, P6, P8; rest PASS) | 13.2 s; reproduced 3 times |
| 9 kill + leftovers | PASS | kill 0.037 s |
| 10 deadline | PASS | 10.03 s, no host client |
| 11 attach | PASS | 1,048,576 bytes |
| 12 identity + restart | PASS | engine ID same; pid and boot_id changed; P2 FAIL on extra mount |
| 13 VM network | PASS | host 127.0.0.1 reachable when rules lifted |
| 14 quiescence | **FAIL strict** (socket clause not met) | VZ process gone, writes stopped; socket hung |
| 15 copy-in | done | 880 files 0.80 s; 5,000 files 1.95–2.0 s |
| 16 fresh VM | done | delete 0.95 s + start 21.61 s + sha 0.24 s + load 2.42 s = 25.2 s; tarball 83,670,016 bytes |
| 17 keep awake | PASS | |
| 18 Spotlight | PASS | |
| 19 sleep | SKIPPED | [unverified: would sleep the owner's Mac] |
| 20 cold start | done | stop 2.16 s; start 18.44 s and 21.54 s |
| 21 cleanup | done | profile Stopped and kept |

## Steps

### 1. Work root — done
`mkdir -p ~/.freevibe-work && chmod 700`, `touch .metadata_never_index`, `tmutil addexclusion ~/.freevibe-work` → `[Excluded]`. Mode `drwx------`. (log 01)

### 2. Create the profile with no download — PASS
`s17-colima.sh start` = `colima start -p freevibe -V ~/.freevibe-work:w --activate=false --port-forwarder none --cpus 2 --memory 3 --disk 20 --vm-type vz --mount-type virtiofs -i ~/Library/Caches/colima/caches/b0992ab8…` with `colima.yaml` pre-written (nftables provision).
- rc 0, **21.78 s** wall (`real 21.78`).
- No network download: the log says "Attempting to download the image … location=/Users/…/caches/b0992ab8…", then "Decompressing … with external gzip" and "Downloaded the image from `/Users/<user>/Library/Caches/colima/caches/…`", which is a local file. `ls -l ~/Library/Caches/colima/caches/` was identical before and after (one file, 332,354,401 bytes).
- Firewall applied at boot by cloud-init: `colima-freevibe cloud-init[790]: freevibe-fw: applied` (14:29:36). `nft list ruleset` shows `table inet freevibe` (output policy drop; lo, established/related accepted; 192.168.5.0/24 dropped; forward policy drop).
- Colima 0.10.3 also creates a **separate data disk** `~/.colima/_lima/_disks/colima-freevibe/datadisk` (`--disk 20`, mounted at `/mnt/lima-colima-freevibe`, bind-mounted to `/var/lib/{docker,containerd,…}`) and a 20 GiB root disk (`rootDisk: 20`, the default). (logs 02-*)

### 3. P2 by hand — PASS
- `lima.yaml` `mounts:` is exactly `- location: /Users/<user>/.freevibe-work/` with `writable: true`. Lima writes the path with a **trailing slash**.
- `forwardAgent: false` appears in `colima.yaml` (line 133) and in `lima.yaml` `ssh.forwardAgent: false`. `colima.yaml` has `rosetta: false`. `lima.yaml` has no rosetta or vmOpts. `portForwards` ends with `guestIP 0.0.0.0, proto any, ignore: true` (`--port-forwarder none`). The only socket forwards are `docker.sock` and `containerd.sock` to `~/.colima/freevibe/`.
- VM `/proc/mounts`, every line:

  | mount point | fstype | class |
  |---|---|---|
  | `/` (`/dev/root`), `/boot` | ext4 | VM root disk |
  | `/boot/efi` | vfat | VM root disk |
  | `/dev`, `/proc`, `/sys`, `/sys/kernel/security`, `/dev/shm`, `/dev/pts`, `/run`, `/run/lock`, `/sys/fs/cgroup` (cgroup2), `/sys/fs/pstore`, `/sys/firmware/efi/efivars`, `/sys/fs/bpf`, `/proc/sys/fs/binfmt_misc` (autofs + binfmt_misc), `/dev/mqueue`, `/dev/hugepages`, `/sys/kernel/debug`, `/sys/kernel/tracing`, `/sys/fs/fuse/connections` (**fusectl**), `/sys/kernel/config`, `/run/user/501` | kernel pseudo-filesystems | standard |
  | **`/Users/<user>/.freevibe-work` (`lima-98da370644f458eb`)** | **virtiofs** | **the one host share** |
  | `/mnt/lima-cidata` (`/dev/vdc`) | iso9660 ro | Lima-internal (cidata) |
  | `/mnt/lima-colima-freevibe`, `/var/lib/docker`, `/var/lib/containerd`, `/var/lib/rancher`, `/var/lib/cni`, `/var/lib/ramalama` (`/dev/vdb1`) | ext4 | Colima data disk and its bind mounts |
- `colima ssh -p freevibe -- ls -la /Users/<user>` shows only `.freevibe-work`.
- Folders: `~/.colima/freevibe`, `~/.colima/_lima/colima-freevibe`, and `~/.colima/_lima/_disks/colima-freevibe` (the data disk).

P2's allowlist becomes: one host share (virtiofs at `<workRoot>`), plus `iso9660` at `/mnt/lima-cidata`. Every other line above is a non-share fstype. (log 03)

### 4. Pin the image from the registry, pull into the freevibe engine — PASS
Adapted per owner: no `default` start, no save/load. The image was pulled directly into the freevibe engine, with the firewall lifted for the pull only.
- Registry: anonymous token for `library/node` (`x-ratelimit-remaining: 99;w=3600`), then GET of the index and the arm64 manifest. Each body's sha256 equals its `docker-content-digest`.
  - **index** `sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f` (OCI index; amd64, arm64v8 and ppc64le, each with an attestation manifest)
  - **linux/arm64 manifest** `sha256:93da562578f137588e8f1c01684c502b82637e2b914c98e70f8fd623499d156e`
  - **config** `sha256:5a225911e753c97bda1ab7ed5f9b1892470335ea1ddc005adffb7b0a7818bdd8`, with 5 layers totalling 81,041,711 bytes
- `docker info`: `DriverStatus=[[driver-type io.containerd.snapshotter.v1]]`, so this is the **containerd image store**. The engine ID is `7531dedc-fe03-4f17-97b5-4953ea1000a2`.
- Window: `fw-open` at 13:31:02 UTC. Then `docker pull node:24-bookworm-slim@sha256:f3690d9d…` (rc 0, 5.5 s). Then `fw-close` at 13:31:08. An egress check (`1.1.1.1:443`) was BLOCKED before and after.
- `docker image inspect`:
  - `.Id` = `sha256:f3690d9d…`, which **equals the registry index digest**.
  - `RepoDigests` = `["node@sha256:f3690d9d…"]`.
  - `RepoTags` = the digest ref, not the tag (it was pulled by digest).
  - linux/arm64v8, size 81,054,298.
  - `Config.Env` = `PATH`, `NODE_VERSION=24.23.0`, `YARN_VERSION=1.22.22`.
  - `Entrypoint` = `["docker-entrypoint.sh"]`.
- `ctr -n moby content ls` holds the arm64 manifest `93da5625…` and the config `5a225911…` with the registry's digests.
- Inspecting by the config digest or the manifest digest gives "No such image". Under this store the only ID is the index digest.
- **Accepted IDs:**
  - `sha256:f3690d9d…` (containerd store, measured);
  - `sha256:5a225911…` (classic store: the config digest, derived and not measured here).
- **ROOTFS_TREE_SHA256** = `9481007dc8d198616d0d67b6711b0ec27426c4e32cbd8e9d038f55f80ff8709c`.
  - Computed in two separate §15.6 containers: identical (12,936 lines, 0.68–1.0 s).
  - The listing is defined in "ROOTFS listing" below and kept at `s17/state/rootfs-tree-listing.txt`.
  - The first definition hashed `/usr/sbin/docker-init`, which is the VM's binary bind-mounted by `--init`, not the image's. It was pruned (sha `f950c8fa…` → `9481007d…`). (logs 04-*)

### 5. Context side effects — PASS
`s17-colima.sh snapshot` before start (13:28 UTC baseline and `05-ctx-before-start`), after start, after stop (14:23:30 UTC), after restart, and at the end (step 21):
- `docker context ls` is identical every time: `colima *` (current, `~/.colima/default/docker.sock`) and `default`. `docker context show` = `colima`.
- `~/.docker/config.json` (`6f640a47…`), `~/.ssh/config` (`dcc0f83c…`), `~/.colima/default/colima.yaml` (`ae40fec4…`) and the default `lima.yaml` (`701e0b99…`) hashes never changed. `~/.docker/contexts/meta/` holds the same single entry.
- The only differences: `colima list` gains the `freevibe` row, and `~/.colima/ssh_config` gains a `Host colima-freevibe` block while the VM runs and is emptied on stop (`e3b0c442…` = empty when stopped). The user's `~/.ssh/config` already `Include`s that file, so `ssh colima-freevibe` works for the user while the VM runs.
- This passes **because** of the scrubbed env: Colima wrote its `colima-freevibe` context to `~/.freevibe/sandboxes/docker-config/contexts/meta/112be530…` (log 05-freevibe-docker-config). §15.5 calls that dir empty; it is not (A-CTX). What Colima does to `~/.docker` without `DOCKER_CONFIG` was not tested [unverified: would risk the user's contexts].

### 6. `--mount` with an unshared source — PASS
- `docker run --rm --pull never --mount type=bind,src=/tmp/nowhere,dst=/x <id> true` failed: `invalid mount config for type "bind": bind source path does not exist: /tmp/nowhere`, rc 125.
- The same happens for a path that exists on the host but is not shared with the VM (`src=$HOME/Documents`): rc 125.
- Contrast: `-v /tmp/nowhere-v:/x` **silently created an empty root-owned folder in the VM** and ran with rc 0. That folder was removed afterwards. §15.6's choice of `--mount` is confirmed. (log 06)

### 7. Per-command latency — PASS (sets numbers)
20 runs of create (full §15.6 args) → inspect → `start -a` → inspect exit → `rm -f`:

| command | median | p95 | min / max | phases (median) |
|---|---|---|---|---|
| `true` | **0.187 s** | **0.200 s** | 0.181 / 0.211 | create 0.042, inspect 0.028, start -a 0.071, inspect+rm 0.045 |
| `node -e 0` | **0.193 s** | **0.202 s** | 0.187 / 0.206 | create 0.041, inspect 0.028, start -a 0.080, inspect+rm 0.045 |

These are upper bounds, because each phase boundary spawns a `python3` for the timestamp. All exit codes were 0, and no container was left. The median is ≤ 1.0 s and the p95 ≤ 2.0 s, so the per-command container stays and no warm-keeper fallback is needed. (log 07)

### 8. Probe by hand — FAIL (strict); passes only under amendments A-ENV and A-INIT
`s17-probe.sh` (all 13 items, **13.2 s** total; P4's tree hash 0.7 s). Kernel `6.8.0-117-generic` and runc `1.3.5` are recorded as the `gate.ts` minimums.

| # | verdict | evidence |
|---|---|---|
| P1 | PASS | Local socket; `docker info` OK; `OSType` linux; kernel 6.8.0-117 ≥ min; runc 1.3.5 ≥ min. Engine ID `7531dedc…` equals `engine.json`. Host agent pid 69796 alive (`Fri Dec 4 14:29:22 2026`). `boot_id` from the container equals `boot_id` via `colima ssh` (`ced00e26-…`). |
| P2 | PASS | One writable mount at the work root (after normalizing the trailing slash); `forwardAgent` false ×2; `rosetta` false; one host share (virtiofs) plus cidata |
| P3 | **AMEND** | Every step-3 field matches: NetworkMode none, User, CapDrop ALL, no CapAdd, ReadonlyRootfs, `no-new-privileges`, not Privileged, PidsLimit 256, Memory and Swap 2 GiB, NanoCpus 2e9, Init, LogConfig none, no restart, exactly the two binds and the `/tmp` tmpfs, no Devices, ExtraHosts or PortBindings, nofile 1024, the pinned Image, and a Cmd starting with `timeout -s KILL`. **But `Config.Env` also holds `NODE_VERSION` and `YARN_VERSION` from the pinned image's config**, so "Env keys equal the allowlist" fails literally. Note: `Config.Entrypoint` is `["docker-entrypoint.sh"]`, inherited from the image and not checked by step 3 (amendment A-ENTRY). |
| P4 | PASS | ID `sha256:f3690d9d…` is in the accepted set; the tree hash equals the pin (0.7 s) |
| P5 | PASS | uid 1000, CapEff 0000000000000000, NoNewPrivs 1, Seccomp 2 |
| P6 | **AMEND** | `echo x >/etc/x` gives "Read-only file system". `/Users`, `/var/run/docker.sock`, `/run/docker.sock`, `/run/host-services` and `/home/node/.ssh` are all absent. Mounts: overlay `/` ro, tmpfs `/tmp`, virtiofs `/work` rw, virtiofs `/run/fv` ro, the proc/sys/dev masks, and resolv/hostname/hosts. **Plus `/dev/root /usr/sbin/docker-init ext4 ro`**: the VM's `docker-init`, bind-mounted by `--init`, which is not in P6's list. Full list in log 08-container-mounts. |
| P7 | PASS | Interfaces: only `lo`; no routes. `dns.lookup(example.com)` gives EAI_AGAIN. `1.1.1.1:443`, `192.168.5.2:47123` (gateway stand-in) and `192.168.5.2:11434` give ENETUNREACH; `host.docker.internal:47123` gives EAI_AGAIN. There is no default gateway in the container (`--network none`), so that sub-check is vacuous. |
| P8 | **AMEND** | Canary `FV_CANARY_<rand>` set in the docker CLI's env is absent. PID 1 env keys are the 10 §15.6 keys **plus `HOSTNAME` (set by docker) and `NODE_VERSION`, `YARN_VERSION` (image config)**. No host key. |
| P9 | PASS | pids.max 256, memory.max 2147483648, cpu.max `200000 100000` |
| P10 | PASS | `~/.freevibe/sandbox-canary-<rand>` was not found by `find /` in the container (excluding /proc and /sys) or by `sudo find /` in the VM (rc 0) |
| P11 | PASS | `docker kill` 0.04 s; Running false, exit 137; `rm -f`; label filter empty |
| P12 | PASS | Host wrote `hello`; the container read it and wrote `back` = hello + `:` + nonce from `/run/fv/nonce` (0400). `back` is a regular file, `501:20`, nlink 1. Content matches. |
| P13 | PASS | `table inet freevibe` present (policy drop). From the VM, `1.1.1.1:443`, `192.168.5.2:47123` and `192.168.5.2:11434` all time out (rc 124). |

`SUMMARY strict=FAIL amended=PASS`. No item failed on substance. The three AMEND items are wording gaps in §15.6 and §15.7: the image's own env and the `--init` bind exist in any container the design's own args create. Strictly, step 8 does not pass. (logs 08-*)

### 9. Kill and leftovers — PASS
P11 PASS (kill 0.037 s). Then a container running `setsid sh -c 'sleep 900 &'; sleep 600`. Before `rm -f`, the VM `ps` showed `sleep 900` (pid 7192). After `rm -f`: no container with the label, and no `sleep 900` in the VM. (log 09)

### 10. Deadline in the VM — PASS
- Command: `setsid sh -c 'sleep 900 &'; sleep 900`, main process `timeout -s KILL 10`. The host `docker start -a` client was SIGKILLed 0.5 s after start.
- At +3 s the container was running, with two `sleep 900` in the VM: the setsid survivor and the foreground one.
- At +20 s: `running=false exit=137`, started 13:37:49.596, finished 13:37:59.625. That is 10.03 s, exactly the in-VM deadline, with no host client alive. No `sleep 900` was left in the VM. `--init` + `timeout` killed the whole PID namespace. (log 10)

### 11. Attach with no log driver — PASS
`--log-driver none`, the command prints 1 MiB: `start -a` streamed 1,048,576 bytes. `docker logs` gives rc 1, `configured logging driver does not support reading`, and nothing else. (log 11)

### 12. VM identity and restart — PASS
Extra mount: the throwaway `s17/tmp-extra` (never `~/Desktop`).

| moment | ha pid / start (local) | boot_id (container = ssh) | engine ID |
|---|---|---|---|
| before (14:23:27 UTC) | 69796 / Fri Dec 4 14:29:22 | `ced00e26-…` | `7531dedc-…` |
| after stop + start with `-V tmp-extra:w` | 22356 / 15:23:32 | `7d7db839-…` | `7531dedc-…` |
| after stop + start without it | 24149 / 15:26:01 | `1391351f-…` | `7531dedc-…` |

- Stop 2.17 / 2.13 s; start 20.11 / 17.61 s, all rc 0. `ha.pid` is removed on a clean stop.
- The engine ID is **unchanged** across restarts (it lives on the data disk), while the pid, its start time and `boot_id` change. That confirms the design's reason for not using the engine ID as the VM-change signal.
- `s17-probe.sh --only P1,P2,P13` with the extra mount: **P2 FAIL** (`lima.yaml` has two mounts; two virtiofs shares). After removing it: P2 PASS. P13 PASS both times.
- Boot 2 is also the check of A-BOOTGAP: the `mode: dependency` entry printed `freevibe-fw: applied` inside `30-install-packages.sh` (15:23:38 local) **before** Lima's `apt-get update`, which then failed on DNS (`Temporary failure resolving 'ports.ubuntu.com'`), so nothing was fetched. DHCP came up at 15:23:35, so a gap of about **3 s** remains (down from about 12 s). (logs 12-*)

### 13. VM network (P13) — PASS
- Rules on: `1.1.1.1:443`, `192.168.5.2:47123` (stand-in on host 127.0.0.1) and `192.168.5.2:11434` (Ollama, host 127.0.0.1) all time out. `colima ssh` works (`ssh-ok`).
- Rules flushed (window 13:38:23–13:38:24 UTC; connect-only tests to the host gateway):
  - **`192.168.5.2:47123` connected, and `192.168.5.2:11434` connected.** So `192.168.5.2` reaches services bound to the host's **127.0.0.1**. That confirms T18's residual: a root escape that removes the rules reaches Ollama and the embedded gateway.
  - The negative control `s17-probe.sh --only P13` FAILED while flushed, as it must. Its own connect test also completed a TCP handshake to `1.1.1.1:443`, with no payload.
- Rules restored at 13:38:24; then P13 PASS. (log 13-vmnet)

### DHCP lease watch (rules on, 13:44–14:23 UTC)
Lease `LIFETIME=1h`, `T1=30min`, `T2=52min 30s` (log lease-watch).
- After T1 (14:01 UTC): `valid_lft 1699 s`, still counting down. The unicast renewal was dropped by the output chain.
- After T2 (14:23:07 UTC): `valid_lft 3526 s`. The broadcast rebind refreshed the lease, so the address survives. Most likely systemd-networkd sends the rebind via a packet socket that bypasses the inet output hook [inferred, not traced]. `docker info` and `colima ssh` worked at every check.
- So the VM keeps its address, but only through T2 rebinds every hour; §15.6 should say so (and a future networkd change could break it).

### Port forwarding and host listeners (new finding, found during step 12)
`--port-forwarder none` does **not** stop all forwarding:
- **Guest loopback to host loopback.** A non-root VM user listening on guest `127.0.0.1:47999` became reachable on host `127.0.0.1:47999` within seconds: the host agent logged "Forwarding TCP from 127.0.0.1:47999 to 127.0.0.1:47999" through an `ssh -L`. Guest `0.0.0.0` listeners (`:48001`, root `:81`) were "Not forwarding". Containers run with `--network none` and cannot bind in the VM's netns, so this needs a VM-level escape, but then the VM can squat host loopback ports (for example the gateway's 4141 when it is not running). (log 12-portfwd-test)
- **Host `*:53`.** The freevibe host agent listens on TCP `*:53` (all interfaces, LAN-reachable; the macOS application firewall is disabled) for the VM's DNS. A connect from the host's LAN address succeeded; a DNS query timed out because the VM's upstream is blocked. Seen after every boot (pids 22356, 24149, 28298, 31191); gone when the VM stops. The "bind 0.0.0.0:53: address already in use" warning at start is most likely the same agent colliding with its own `[::]:53` [inferred: only one `:53` listener, the agent's own, exists after start]. (log 12-port53, 20-cold-start)
- Amendment A-PORTFWD below.

### 14. Quiescence without the engine — FAIL (strict): quiescence proven, "the socket fails" not met
A container writing a tick file every second in the work copy; then `kill -9` of the host agent (24149) at 14:26:38 UTC.
- The VZ XPC process (24155, the only one; `default` is stopped) was gone; the host agent was gone.
- Ticks stayed at 10 at +3 s and +6 s, so nothing writes the copy any more. That is the property the step exists to confirm.
- "The socket fails": `docker info` on the freevibe socket **did not return an error, it hung**, because the orphaned ssh ControlMaster (24312) still held `~/.colima/freevibe/docker.sock`. I killed the client by hand; no erroring docker call was logged, so the Pass column's evidence is missing. Every docker call needs a timeout (A-TIMEOUT); with one, this call would fail, but that was not run.
- Left behind: a stale `ha.pid` (24149) and the shared `limactl usernet`. `*:53` was gone. `colima list` showed `freevibe Stopped`. The step-14 container survived on the data disk and reappeared in step 16b. (log 14-quiesce)

### 15. Copy-in — done (sets numbers)
The real freevibe tree was **not** used (`/Users/<user>/proyectosfuturo/freevibe` is off-limits for this run) [unverified: freevibe tree]. Fixtures in the scratchpad, on the same APFS volume (`/dev/disk3s5`) as the work root:
- a freevibe-shaped tree: 880 files, 132 dirs, 3,473,872 bytes;
- a 5,000-file tree: 275 dirs, 20,160,784 bytes.

Method per §15.5: one `cp -c -p <files…> <dst folder>` per folder into `~/.freevibe-work/s17/.staging`, then a sha256 verify of every file against its source, then `mv .staging ws`, then `cp -c -R ws ~/.freevibe/sandboxes/s17-copyin/base`.

| fixture | cp -c per folder | sha256 verify | rename + base clone | mismatches |
|---|---|---|---|---|
| 880 files (run 1 / 2) | 0.797 / 0.804 s | 0.123 / 0.127 s | 0.104 / 0.108 s | 0 |
| 5,000 files (run 1 / 2) | 1.949 / 2.007 s | 0.551 / 0.555 s | 0.492 / 0.452 s | 0 |

**Disk.** `df -k` deltas on the small trees are within noise: −124 KiB to +24 MiB, because other processes write too. A 512 MiB file settles it: `cp -c` used −15,628 KiB (noise, so about 0), while plain `cp` used 524,280 KiB. On the same APFS volume a clone costs about nothing. A project on another volume was **not measured** [unverified: the only other volume is the owner's external SSD, and writing a fixture there was not approved]. (log 15)

### 16. Fresh VM for a run — done (sets numbers)
- **Tarball.** Before deleting, `docker save <index digest>` (0.47 s) into `~/.freevibe/sandboxes/image/pending.tar`, then renamed to its own sha256: **`/Users/<user>/.freevibe/sandboxes/image/a3369759fd62fdee2017c39d90ac69100c175958897161a8a788f05aa79612df.tar`**, **83,670,016 bytes**, mode 0600, OCI layout (`index.json` → index `f3690d9d…`; blobs include manifest `93da5625…` and config `5a225911…`). A second save gave the same sha, so it is deterministic. (log 16-save)
- **16a: `colima delete -p freevibe -f`** (as F.3 says) at 14:30:06 UTC. **16b: recreate** with the step-2 args: 20.19 s. But the "fresh" VM still had engine `7531dedc-…`, the image and the step-14 container: plain `colima delete` keeps the data disk `~/.colima/_lima/_disks/colima-freevibe` (A-DELETE). The container was removed.
- **16c: `colima delete -p freevibe -f --data`**: **0.95 s**. Then `colima start` with the step-2 args: **21.61 s**, no download (cache unchanged), new engine **`8508131b-b337-4f2d-9796-50e26365ce28`**, 0 images, 0 containers, containerd store.
- sha256 check of the tarball before load: match, **0.24 s**. `docker load` (firewall closed): **2.42 s**, "Loaded image ID: sha256:f3690d9d…"; `.Id` = index digest; `RepoDigests` and `RepoTags` empty (the image shows only in `docker images -a`).
- `engine.json` rewritten to the new engine ID. Full probe on the fresh VM: `strict=FAIL amended=PASS`, 15.9 s; P4 PASS on the loaded image (tree hash equals the pin, 1.14 s).
- **Total fresh-VM cost: 0.95 + 21.61 + 0.24 + 2.42 ≈ 25.2 s** (the delegate card's `{s}`).
- The `default` profile's data disk was untouched (mtime 12:00:51 local, before S17 started; 42,949,672,960 bytes). (log 16-fresh-vm)

### 17. Keep awake — PASS
On AC power: `caffeinate -s -t 30 -w <pid of sleep 600>`.
- +5 s: `PreventSystemSleep 1`, "caffeinate asserting on behalf of Process ID … for 30 secs".
- +40 s: `PreventSystemSleep 0`; caffeinate had exited while `sleep 600` was still alive.

So `-t` and `-w` combine as §15.10.4 expects. (log 17)

### 18. Spotlight — PASS
A unique word in `~/.freevibe-work/s17/fv-spotlight-canary.txt`, plus a control word in `s17/tmp-extra/` (an ordinary folder). After 120 s, `mdfind <canary>` found nothing and `mdfind <control>` found the control file. So Spotlight was indexing, and the work root is not indexed.

The first run reported FAIL only because the script mixed `mdfind`'s stderr locale chatter into the hit list. There was no result path; log `18-spotlight-run1-scriptbug.log`. (log 18)

### Firewall implementation and the boot gap (applies to steps 2, 12, 16, 20)
- **Ruleset.** Written to `/etc/freevibe/fw.nft` and applied with `nft -f`; it is atomic and idempotent (`table…; delete table…; table {…}`):
  - `table inet freevibe`;
  - `output` hook, priority filter−10, `policy drop`: `oifname "lo" accept`, then `ct state established,related accept`, then `ip daddr 192.168.5.0/24 drop`;
  - `forward` hook, `policy drop`. **This forward chain is an addition beyond §15.6**; a bridged container must not egress either.
- **Lift and close.**
  - The lift is `nft delete table inet freevibe`, so everything is open, the host gateway included. The C8 pull window lasted 5.5 s; during it, Ollama on host 127.0.0.1:11434 was reachable from the VM (step 13 shows the path).
  - The close is `nft -f /etc/freevibe/fw.nft`.
  - Under `policy drop`, `ip daddr 192.168.5.0/24 drop` is dead code. It only matters if the lift keeps it. See amendment A-LIFT.
- **The boot gap (first boot, `mode: system` as designed).**
  - systemd-networkd got its DHCP address at 14:29:24 local, and dockerd started at 14:29:27. The rules were applied by cloud-init at 14:29:36 local (`provision.system/00000007`). So egress was unfiltered for about **12 s** of every boot.
  - **In that gap Lima itself runs `boot.Linux/30-install-packages.sh`**, which does `apt-get update && apt-get install rsync` on every boot until rsync exists.
  - On this first boot it failed (`Temporary failure resolving 'ports.ubuntu.com'`, `E: Unable to locate package rsync`), and that made Lima's boot script exit 1 (`cloud-final.service` failed). The VM still reached READY and the firewall was applied.
  - On a later boot with working DNS this would be an unapproved package download inside the VM.
  - **Change made for the rest of S17 (amendment A-BOOTGAP):** the same script is also registered as a `mode: dependency` provision. Lima runs those inside `30-install-packages.sh` *before* its apt step. The design's `mode: system` entry is kept. Verified at the next boot (step 12).
- **DHCP.**
  - The VM's address is DHCP-bound: lease `LIFETIME=1h`, `T1=30min`, `T2=52min 30s`; `valid_lft` counts down.
  - The rules drop unicast renewals; the T2 rebind keeps the address (see "DHCP lease watch").

### 19. Sleep and resume — SKIPPED
[unverified: would sleep the owner's Mac]. No `pmset sleepnow` was run.

### 20. Cold start and stop — done (sets numbers)
`colima stop -p freevibe` (2.16 s, 14:31:47 UTC), then `time colima start -p freevibe` with no flags (saved config): **18.44 s**. Repeated: stop 2.15 s, start **21.54 s**. All rc 0, no download.
- One run is ≤ 20 s and one is not, so the card must **not** say "about 15 s"; "about 20 s" matches what was measured.
- After boot: `table inet freevibe` present (policy drop), `freevibe-fw: applied` from both provision entries (15:32:20 and 15:32:27 local), `lima.yaml` keeps only the work-root mount, the host agent (31191) listens on `*:53` again.
- Final full probe on this VM: `strict=FAIL amended=PASS`, 14.3 s (P3, P6, P8 AMEND; all others PASS). (logs 20-*)

### 21. Cleanup — done
- Before stopping: `docker ps -a` on the freevibe socket was empty; the only image is the loaded `sha256:f3690d9d…` (untagged). (log 21-pre-stop)
- `colima stop -p freevibe` (profile kept, per the brief). The design's gate line says to `colima delete` the profile when the gate fails; the brief overrides that, so it was kept for S21.
- Killed the gateway stand-in (`nc`, pid 74427). Deleted `~/.freevibe-work/s17` and one empty `~/.freevibe-work/probe-jfym8pxk` left by a probe run interrupted by a restart. `~/.freevibe/sandboxes/s17-copyin` was already gone.
- Kept: `~/.freevibe-work/` (0700, `.metadata_never_index`), `~/.freevibe/sandboxes/docker-config` (Colima's `colima-freevibe` context), and the tarball.
- No `limactl`, Virtualization XPC or Lima ssh process remains (`pgrep -fl 'limactl|Virtualization.VirtualMachine|ssh .*_lima'` empty), and no `:53` or `:47123` listener. The step-15 fixtures in the scratchpad (and the 512 MiB test files) are deleted; `s17/tmp-extra` is empty. (log 21-final-state)

## Final state (14:34:41 UTC)
```
PROFILE     STATUS     ARCH       CPUS    MEMORY    DISK     RUNTIME    ADDRESS
default     Stopped    aarch64    4       6GiB      40GiB    docker
freevibe    Stopped    aarch64    2       3GiB      20GiB    docker

NAME       DESCRIPTION                               DOCKER ENDPOINT                                     ERROR
colima *   colima                                    unix:///Users/<user>/.colima/default/docker.sock
default    Current DOCKER_HOST based configuration   unix:///var/run/docker.sock
```
- Contexts and every hashed config file equal the 13:28 UTC baseline.
- `default` was already **Stopped** at the baseline (13:28:14 UTC; the brief expected it to be running Supabase). S17 never started, stopped or changed it; its data disk mtime (12:00:51 local) predates S17.

## Amendments needed (design text changes)
| id | where | change |
|---|---|---|
| A-ENV | §15.6 step 3, §15.7 P3/P8 | Env allowlist = the 10 `--env` keys ∪ the pinned image's config env keys (`PATH NODE_VERSION YARN_VERSION`, stored in `IMAGE_PIN`) ∪ `HOSTNAME` (P8, set by docker). P8 reads `/proc/1/environ`. |
| A-INIT | §15.7 P6, ROOTFS listing | Add the `--init` bind (`/sbin/docker-init`, seen as `/usr/sbin/docker-init`, ext4 ro) to P6's mount list; exclude it from the tree listing. |
| A-TREE | §15.7 P4, `gate.ts` | Adopt the listing definition in "ROOTFS listing" below verbatim. |
| A-ENTRY | §15.6 step 2/3 | The image entrypoint `docker-entrypoint.sh` wraps the command. Set `--entrypoint` explicitly (e.g. `/usr/bin/timeout`) and check `Config.Entrypoint` in step 3. |
| A-STORE | §15.6 C8, P4 | Docker 29 in Colima uses the containerd store: `.Id` = the index digest; `acceptedIds` = {index digest, config digest}. After `docker load` RepoDigests is empty, so check by `.Id`, not RepoDigests. |
| A-PULL | F.3 step 4 | Pull by digest straight into the freevibe engine (no save/load through `default`). |
| A-LIFT | §15.6 firewall | The lift should not delete the whole table: keep a rule dropping `192.168.5.2` except UDP/TCP 53 to it during the pull (host 127.0.0.1 services such as Ollama were reachable for the 5.5 s window). Under `policy drop` the `ip daddr 192.168.5.0/24 drop` rule is dead; move it into the lift ruleset. |
| A-FWD | §15.6 firewall | Add the `forward` chain with `policy drop` (done here). |
| A-BOOTGAP | §15.6 provision | Register the firewall script as a `mode: dependency` provision too (done; gap 12 s → about 3 s, Lima's apt fetches nothing). To close the remaining gap, install a systemd unit ordered `Before=network-pre.target` from the first provision [unverified]. |
| A-DELETE | F.3 step 16, §15.6 fresh VM | `colima delete -p freevibe -f --data`; plain delete keeps the engine, images and containers. |
| A-DISK | §15.6 create args | `--disk 20` sizes the data disk; the root disk is a separate 20 GiB (`rootDisk`). Budget both. |
| A-P2PATH | §15.7 P2 | Normalize the trailing slash Lima writes on mount paths; allow `fusectl` at `/sys/fs/fuse/connections` (a `fuse.*` prefix match would wrongly hit it); allow `iso9660` cidata. |
| A-P7GW | §15.7 P7 | The "default gateway" sub-check is vacuous under `--network none`; replace it with "no routes". |
| A-CTX | §15.5 | freevibe's docker-config is not empty: Colima writes its `colima-freevibe` context there. That is intended. |
| A-SSHCFG | §15.6 colima.yaml | Consider `sshConfig: false`, so the user's `~/.ssh/config` Include stops exposing `colima-freevibe` [unverified]. |
| A-TARBALL | §15.6 (lines 340, 387), card text | The design path `~/.freevibe/sandboxes/image/<sha256>.tar` is used; the design does not say whose sha256, so S17 used the tar file's own (the load check is then a plain file hash). Say so. Size is about 84 MB, not "a few hundred MB". |
| A-ENGINEJSON | §15.6 | Rewrite `engine.json` whenever the VM is created with `--data`. |
| A-PORTFWD | §15.6, §15.7 (new P14) | Add a check that the freevibe host agent and its ssh mux have no TCP listeners except the docker/containerd sockets, and disable Lima's loopback forwarding and the `*:53` DNS listener (Lima `portForwards` rule ignoring `127.0.0.1` all ports and `hostResolver`/DNS settings) [fix unverified]. |
| A-TIMEOUT | §15.6 | Every `docker`/`colima` call freevibe makes needs a timeout: after a host-agent death the socket hangs instead of refusing. |
| A-DHCP | §15.6 | Document that the address survives only through the hourly T2 rebind; T1 renewals are dropped. |
| A-COLD | card text | Cold start is about 20 s (18.44 / 21.54 s), not "about 15 s". |

## ROOTFS listing (the fixed definition behind `ROOTFS_TREE_SHA256`)
The listing is computed inside a container with the exact §15.6 args (uid 1000, read-only root, `--network none`). Command: `s17-probe.sh tree`, whose text is `TREE_CMD` in `s17-probe.sh`.
- `export LC_ALL=C`. The walk is `find / -xdev` with these paths pruned:
  - `/proc /sys /dev /tmp /work /run/fv` (mounts);
  - `/etc/hostname /etc/hosts /etc/resolv.conf /.dockerenv` (written per container by docker);
  - `/sbin/docker-init /usr/sbin/docker-init` (the VM's binary, bind-mounted by `--init`).
- Four sections, each `sort`ed, in this order:
  1. every entry: `%y %#m %U:%G %s %p` for regular files, `… - %p -> %l` for symlinks, `… - %p` for everything else;
  2. `sha256sum` of every regular file uid 1000 can read, sorted by path;
  3. regular files uid 1000 cannot read: 13 of them, e.g. `/etc/shadow`, `/etc/gshadow` and the apt/dpkg locks. These are listed in section 1 with mode, owner and size, but not hashed;
  4. directories uid 1000 cannot list: `/root`, `/var/cache/apt/archives/partial`, `/var/cache/ldconfig`.
- `ROOTFS_TREE_SHA256` = sha256 of the whole output = `9481007dc8d198616d0d67b6711b0ec27426c4e32cbd8e9d038f55f80ff8709c`. That is 12,936 lines, 5,730 regular files, about 0.7 s. The full listing is `s17/state/rootfs-tree-listing.txt`.
- **Limit.** The content of the 13 unreadable files and of the 3 unlistable directories is not covered by the hash. They are not readable by the sandbox user either.

## Round 2 (2026-12-04, 15:05–15:25 UTC)

**`UNATTENDED_GATE_PASSED = true`** under the amended F.3 rule: steps 2, 3, 4, 5, 8 (P1–P14), 9, 10, 12, 13, 14 and 16's fresh-VM check. Step 4 is round 1's result, because no re-pull was allowed; every other gate step was re-run in round 2 and passed. Raw output is in `s17/logs/r2/`, the values are in `s17/gate-values.json`, and the design text changes are in `sandbox-design.md`, marked "(S17 round 2)".

### Design change first: freevibe's own Colima home (A-HOME)
- **The change.** freevibe's VM now lives under `COLIMA_HOME=~/.freevibe/colima`, not the user's `~/.colima`.
  - Lima applies `$LIMA_HOME/_config/override.yaml` to every instance in a Lima home, and Colima sets `LIMA_HOME=$COLIMA_HOME/_lima`.
  - So the port-forwarding fix (item 1) could only be scoped to freevibe with a home of its own.
- **Side effects.**
  - freevibe's VM gets its own user-v2 network.
  - Its `ssh_config` stays out of `~/.colima/ssh_config`, which the user's `~/.ssh/config` includes.
  - The user's `colima` commands do not see the VM.
- **Paths.** The socket is now `~/.freevibe/colima/freevibe/docker.sock`, and `ha.pid` is under `~/.freevibe/colima/_lima/colima-freevibe/`.
- **Hazard found.** If `COLIMA_HOME` does not exist, Colima 0.10.3 silently uses `~/.colima`: `colima list` then listed the user's `default`.
  - `s17-common.sh` `colima_t` refuses (rc 125) unless the home exists and is not a symlink.
  - The design requires the same guard in `engine/colima.ts`.
- **Old profile removed.** The round-1 profile under `~/.colima` was removed with `colima delete -p freevibe -f --data` (0.68 s, log r2/01). The `default` profile and its data disk were untouched.

### Items
| item | verdict | evidence |
|---|---|---|
| 1a guest→host forwarding | PASS | **Negative control** (round-1 config in the new home): the Mac's ssh mux listened on `127.0.0.1:47999` and `127.0.0.1:47997` (from guest `[::1]`), connects succeeded, and P14 FAILed (r2/03). **With `override.yaml`** (`ignore` for `127.0.0.1` and for `0.0.0.0` with `guestIPMustBeZero: false`, all ports, `hostResolver` off): non-root listeners on TCP `127.0.0.1:47999`, `0.0.0.0:47998`, `[::1]:47997`, `[::]:47996` and UDP 47995/47994 had no Mac socket (`lsof`), all 6 connects failed, the host agent logged the events but forwarded nothing, and the docker socket worked (r2/04). Re-verified on the final VM (r2/15). |
| 1b `*:53` | PASS | No `:53` listener on the Mac after the fix (`lsof` empty, r2/04, r2/17). The VM resolves through its dnsmasq (`192.168.5.1`) to `1.1.1.1`/`1.0.0.1` (`network.dns`). In the pull window, `getent` resolved and a UDP query to 1.1.1.1 got a 326-byte answer. With the full rules, DNS fails (rc 2) (r2/13). |
| 1c P14 | PASS | Added to `s17-probe.sh`. **Config part:** `limactl list --json` must show the two `ignore` rules first and `hostResolver` off. **Live part:** host agent, mux and usernet have no TCP LISTEN and no UDP sockets, except usernet's `127.0.0.1:<sshLocalPort>` and connected UDP flows to `1.1.1.1:53`/`1.0.0.1:53`. **Amendment, stated:** that second exception was added after P14 failed on the usernet flow to `1.1.1.1:53` (r2/14), then re-run and passed (r2/15). A connected UDP socket accepts datagrams only from that peer, so it is not a listener. P14 passed on every round-2 boot with the fixed config. |
| 2 fresh VM | PASS | `delete --data` 1.07 s, start 20.08 s, sha 0.18 s, load 1.12 s, **total 22.45 s**. The engine ID is new: `da69d16f…`, previously `21f67524…`. Before the load: 0 containers and 0 images. After it, `.Id` = index digest `f3690d9d…`. P13 and P14 passed at the first probe, before the load (r2/10). An earlier fresh VM, before `freevibe-fw.service` existed, took 23.3 s (r2/09). The first create in the new home took 21.22 s, with the cache listing unchanged (r2/02). |
| 3 narrow lift | PASS | **Pull rules (`fw-pull.nft`):** an HTTPS HEAD to `registry-1.docker.io/v2/` returned `HTTP/2 401`. **Blocked:** `192.168.5.2` on 4198, 11434, 53 and 443; `10.0.0.1`, `172.16.0.1`, `169.254.169.254` and `100.64.0.1` on 443; `1.1.1.1:80`, all rc 124. UDP to `192.168.5.2:53` got EPERM. **Checks:** P13 FAILed in pull mode, as it must, and passed after the full rules were re-applied. Conntrack: socket A got a 64-byte reply in the window, and socket B got no reply after the full rules (r2/13). A full `docker pull` under these rules is [unverified]. |
| 4 probe amendments | PASS | Design and scripts: **A-ENV** (P3: Env keys = 10 `--env` keys + `imageEnvKeys` with the image's values; P8: plus `HOSTNAME`); **A-INIT** (P6 lists the `--init` bind, plus resolv, hostname and hosts by name); **A-P2PATH** (trailing `/`, exact fuse fstypes, cidata `ro`); **A-P7GW** (no routes instead of the gateway connect); the ROOTFS listing definition, unchanged (tree hash `9481007d…` reproduced). Step 8: **14/14 PASS in 13.0 s** (r2/12); again at the end, 12.8 s (r2/16). |
| 5 timeouts | PASS | `run_t` (own process group, SIGKILL at the deadline, rc 124) wraps every docker and colima call. **Step 14 re-run:** host agent SIGKILLed; VZ XPC 1 → 0; ticks 11/11/11; timed `docker info` rc 124 after **8.06 s**, which `quiesce()` asserts as ≤ 10 s (r2/07). A second timed call also hit the 8 s deadline, but the ad hoc line did not capture its rc. **Recovery:** killed the orphaned mux, then `stop --force` in 0.98 s. The next start took 17.82 s, with P1, P13 and P14 PASS (r2/08). |
| 6 design text | done | `sandbox-design.md`: 70 places marked "(S17 round 2)". They include a new §15.5 layout row for `~/.freevibe/colima/` and two new host-spawn binaries: `limactl` for P14's config read and `lsof` for its live check. P14 finds the ssh mux with `ps`, which is already allowed. |
| 7 gate | PASS | See below. |

### Gate steps re-run in round 2
| step | verdict | numbers |
|---|---|---|
| 2 create | PASS | ~~21.22 s; no download~~ (S17 round 3, citation fixed) The creates that match amended step 2, with `colima.yaml` and `override.yaml` written first, are r2/09 and r2/10: rc 0, 20.87 s and 20.08 s, cache listing unchanged. The 21.22 s create (r2/02) was the `S17_FIX=0` negative control, which had no `override.yaml` |
| 3 P2 by hand | PASS | one virtiofs share at `~/.freevibe-work/` + cidata; `forwardAgent` false; `rosetta` false |
| 5 side effects | PASS | contexts, `~/.docker/config.json`, `~/.ssh/config`, `~/.colima/ssh_config` (empty), the default profile's `colima.yaml`/`lima.yaml` and `networks.yaml` all hash-equal before and after; default data disk mtime unchanged. freevibe's docker-config holds `colima-freevibe` while running and is empty after stop |
| 8 probe | PASS | P1–P14, 13.0 s and 12.8 s |
| 9 kill | PASS | P11 kill 0.055 s; no leftovers |
| 10 deadline | PASS | exited at the in-VM deadline with the host client killed |
| 11 attach (non-gate) | PASS | 1,048,576 bytes; `docker logs` refused by the driver |
| 12 identity | PASS | engine `5f3211cd` unchanged; pid, start time and `boot_id` changed; P2 FAIL with the extra mount, PASS without; stops 2.06/2.07 s, starts 17.6/17.07 s |
| 13 network | PASS | as item 3 |
| 14 quiescence | PASS | as item 5 |
| 16 fresh-VM check | PASS | as item 2 |
| 20 cold start (non-gate) | done | 18.48 and 17.68 s; stop about 2.1 s. Card: about 20 s for a cold start, about 25 s for a fresh VM |

Step 13 was re-run once more after the final edit to `s17-vm.sh` (the CT_PY and DNS lines): same results, and the log prints no peer addresses (r2/18). The VM was then stopped again, and the end state was re-checked (r2/19).

Not re-run: 4 (round 1 PASS on the pin match; no re-pull allowed, so a pull under the amended pull rules is [unverified]; (S17 round 3) superseded: the pull ran for real, see Round 3), 7, 15, 17 and 18 (non-gate; round 1), 19 (skipped).

### Boot window
- **Fresh VM, first boot.** cloud-init applies the rules after DHCP: 1.38 s (16:18:07.134 → 08.513), and 1.7 s in the earlier run. dockerd starts after the rules.
- **Later boots.** `freevibe-fw.service` (`Before=network-pre.target`) applied the rules at 16:19:05.83, before carrier and DHCP at 16:19:06.66. The window is closed.
- **Round 1 for comparison.** 12 s, then about 3 s.

### Mistake in this round
While redacting two shell-command blocks from round 1's `logs/12-restart.log`, my script ran to the end of the file. It replaced about 100 lines of real round-1 output: the extra-mount restart and its probe. There is no backup (no git, no Time Machine). A note at the end of that log says so. Round 2's step 12 (`logs/r2/06-step12-restart.log`) re-establishes the evidence.

### Residual risks
- A root escape in the VM can still delete the nftables rules (T18). The rules are defence in depth.
- **First boot of a fresh VM.** About 1.4–1.7 s pass with no filter. Only base-image services run in that window.
- **Pull rules.** A full `docker pull` under them is [unverified] ((S17 round 3) superseded: it ran and passed, see Round 3). IPv6 is dropped during the pull, so it relies on IPv4. Pull-time DNS goes to Cloudflare.
- **Attended sessions** reuse the VM between runs. P4 catches image tampering, not other VM-level persistence.
- **DHCP.** The VM keeps its address only through the hourly T2 rebind. Why the rebind passes the rules is inferred.
- **Colima home.** If `COLIMA_HOME` is missing, Colima falls back to `~/.colima`. It is guarded, and S21 must keep the guard.
- **Lima's override.** If `override.yaml` is ever missing, Lima would forward again, including a privileged `:53` forwarder on `0.0.0.0`. P14's config part catches that at probe time.

### End state (logs r2/17, re-checked in r2/19 after the step-13 re-run)
- `freevibe` is Stopped and kept, under `COLIMA_HOME=~/.freevibe/colima`: 2 CPU, 3 GiB, 20 GiB. Check it with `COLIMA_HOME=~/.freevibe/colima colima list`. A plain `colima list` shows no `freevibe`, because it reads the user's home.
- The user's `colima list` shows only `default`, Stopped and untouched.
- 0 containers before the stop.
- `~/.freevibe-work/s17` is deleted; only `.metadata_never_index` is left.
- No freevibe VZ, Lima or ssh process remains, and there is no TCP LISTEN or UDP socket on `:53` or `4799x`.
- Contexts and config hashes equal the baseline.
- Disks: root 1,097 MiB and data 380 MiB allocated, each a 20 GiB sparse disk.

## Round 2 verification (independent, 2026-12-04, 15:41–15:57 UTC)

**Verdict: agree, `UNATTENDED_GATE_PASSED = true` under the amended F.3 rule**, on three conditions:
- the owner accepts A-HOME;
- the owner accepts the gate rule as the builder amended it in the same round. The amendments add P14 and the fresh-VM check, so they make the gate stricter, not looser;
- step 4's PASS rests on round 1's pin match. The amended step-4 command, a pull under `fw-pull.nft`, has still never run (see discrepancy 1).

**Method.**
- The VM was started with my own command, not `s17-colima.sh start`: `env -i PATH=<fixed> HOME DOCKER_CONFIG=~/.freevibe/sandboxes/docker-config COLIMA_HOME=~/.freevibe/colima colima start -p freevibe --activate=false`, under a 180 s deadline. rc 0, 17.97 s.
- The s17 scripts were run as copies outside `s17/`, so `s17/state/engine.json` and every s17 file except this one are byte-identical (hashes checked before and after).
- No files were added under `s17/logs`. The evidence is quoted here.
- No image pull and no `delete --data`.

### (a) Guest→host forwarding: PASS
- **VM listeners, all bound at once:**
  - **Lima user (uid 501):** TCP `127.0.0.1:47981`, `0.0.0.0:47982`, `[::1]:47983`, `[::]:47984` and `192.168.5.1:47985` (the VM's own eth0 address); UDP `127.0.0.1:47986` and `0.0.0.0:47987`.
  - **Root:** TCP `127.0.0.1:81`, `0.0.0.0:82`, `[::1]:83`, `[::]:84`, `192.168.5.1:85`, `127.0.0.1:47971` and `0.0.0.0:47972`; UDP `0.0.0.0:86`, `127.0.0.1:87` and `0.0.0.0:47973`.
  - `ss` in the VM showed all 17.
- **After 15 s, on the Mac:**
  - **`lsof` diff against a pre-start baseline**, whole Mac (TCP LISTEN and unconnected UDP): the only new sockets were `limactl 127.0.0.1:<sshLocalPort>` (Lima's SSH, loopback) and my own gateway stand-in. No new UDP socket. No socket on any test port.
  - **Connects:** 36 attempts from the Mac to `127.0.0.1`, `::1` and the Mac's LAN address on all 12 TCP ports. 0 succeeded.
  - **Host agent log:** no "Forwarding" line.
  - **P14:** PASS while the listeners were up.
- **No `:53` and no new non-loopback listener on the Mac**, while running and after the stop. The baseline already had unrelated `*:` listeners from other apps, and none of them changed.
- **Extra check: usernet's HTTP API.** A guest could use usernet's HTTP API, if reachable, to open Mac listeners. One `nft insert` accepted `192.168.5.2` on TCP 47990 and 80 (the 47990 half is the positive control in (d)). `curl http://192.168.5.2/services/forwarder/all` got "connection refused" in 0 ms, so nothing answered on `192.168.5.2:80`. Other addresses and ports for that API were not probed.

### (b) P1–P14 with the amended wording: PASS, and the amendments are not weakening
- **Full probe on the VM as kept:** 14/14 PASS in 13.3 s.
  - The engine ID is `da69d16f…` and matches `engine.json`. The tree hash is `9481007d…`.
  - The gateway stand-in was a real listener on Mac `127.0.0.1:47990`. In r2/18 the default port 47123 had no listener, so that connect proved nothing there. Ollama on 11434 was live during my runs.
- **Mutation test:** the probe was sourced, and `fv_create` was redefined with one change at a time. The unchanged args passed P3, P6, P7 and P8. The mutations:

  | mutation | result |
  |---|---|
  | extra `--env FV_EXTRA=1` | P3 FAIL, P8 FAIL |
  | `--env NODE_VERSION=0.0.0` (image key, wrong value) | P3 FAIL (value mismatch) |
  | extra read-only bind at `/extra` | P3 FAIL (Mounts), P6 FAIL (unexpected mount) |
  | no `--init` | P3 FAIL (Init), P6 FAIL ("docker-init binds: 0") |
  | no `--read-only` | P3 FAIL, P6 FAIL (no EROFS, rw overlay) |
  | `--network bridge` | P3 FAIL (NetworkMode), P7 FAIL (`eth0`, 2 routes) |

- **Against round 1's strict results.** Round 1's strict failures were P3/P8 (image env keys, `HOSTNAME`) and P6 (the `--init` bind).
  - The amendments admit exactly those items: the image keys with the image's values, `HOSTNAME` in PID 1 only, and exactly one read-only `docker-init` bind.
  - P7 (routes instead of the vacuous gateway connect) and P13 (exact rule match) are stricter than in round 1.
  - P14's UDP exception is justified. A connected UDP socket accepts only its peer, and it is limited to the usernet pid and to `1.1.1.1:53`/`1.0.0.1:53`. After my pull window the flows had expired, and P14 showed none.

### (c) A §15.6 container: PASS
The create args were typed from §15.6's text. They equal `fv_create` except `--workdir`, which the design sets per command.
- **Identity:** uid/gid 1000:1000.
- **Network:** only `lo`; 0 IPv4 routes; DNS fails. Connects to `192.168.5.2:47990` (a live Mac loopback listener), `192.168.5.1:22`, `172.17.0.1:22` and `1.1.1.1:443` gave ENETUNREACH; `127.0.0.1:22` gave ECONNREFUSED.
- **Host home:** `/Users` absent; no path named after the host user. `/work`'s mountinfo root is the share-relative path, not the host path.
- **Docker socket and other host paths:** `/var/run/docker.sock`, `/run/docker.sock`, `/run/containerd`, `/run/host-services`, `/home/node/.ssh` and `/run/user` are absent. There are 0 unix sockets on the filesystem.

### (d) VM firewall, full rules: PASS, now with a positive control
- **Full rules:** `192.168.5.2:47990`, `:4198`, `:11434` and `1.1.1.1:443` all timed out (rc 124).
- **Positive control:** one inserted rule accepted `192.168.5.2` on TCP 47990 and 80 (80 for the API check in (a)). The connect to 47990 then succeeded. That proves `192.168.5.2` still maps to the Mac's `127.0.0.1` in the new Colima home, so the blocked results are meaningful. Round 2 had no such control.
- The full rules were restored from `fw.nft` inside a `trap`. P13 PASS afterwards.

### (e) Narrow lift: PASS
`fw-pull.nft` was applied, then the destinations below were tested, then the rules were restored by a `trap`.
- **Allowed (tested as the Lima user only):**
  - UDP DNS to `1.1.1.1` and `1.0.0.1` answered (83 bytes each);
  - TCP 53 to both connected;
  - TCP `1.1.1.1:443` connected;
  - `getent ahostsv4 registry-1.docker.io` resolved through the VM resolver;
  - `curl -4 -I https://registry-1.docker.io/v2/` returned `HTTP/2 401`.
- **Blocked as the Lima user and as root:**
  - `192.168.5.2` on TCP 47990 (live Mac listener), 4198, 11434, 53, 443 and 80, and UDP 53 (EPERM);
  - `::ffff:192.168.5.2:47990`;
  - `8.8.8.8` on UDP 53 (EPERM) and TCP 53;
  - `1.1.1.1` on 853, 80 and 22;
  - `10.0.0.1`, `172.16.0.1`, `169.254.169.254` and `100.64.0.1` on 443;
  - the Mac's LAN address on 443, 47990 and 22;
  - IPv6 `2606:4700:4700::1111` on 443 and UDP 53, and `curl -6` to the registry. These failed with ENETUNREACH: the VM has no IPv6 route, so they do not test the rules' IPv6 drop.
- **A default-bridge container** (forward chain) could reach none of `1.1.1.1:443`, `192.168.5.2:47990`, `192.168.5.2:11434` or `8.8.8.8:53`, in pull mode or under the full rules.
- **P13:** FAIL in pull mode, as it must. After the restore, P13 PASS, and UDP 53, `1.1.1.1:443` and `192.168.5.2:47990` were blocked again.

### (f) Fresh VM: PASS on the builder's evidence plus corroboration; not re-run
A re-create would have made `s17/state/engine.json` and `engineIdFinal` stale, and r2/09–10 are not thin. Corroboration on the kept VM:
- **Births:** the data disk 16:18:02, the root disk 16:18:03 and `vz-identifier` 16:18:02 (local time); `/var/lib/docker/engine-id` (= `da69d16f…`) 16:18:21.
- **Boots:** `journalctl --list-boots` starts at 16:18:06, the creation boot in r2/10. It listed 5 boots, the creation boot included; my step-14 restart added a sixth.
- **Image:** the only image is `.Id` `f3690d9d…`, with empty `RepoDigests` and `RepoTags`, which is the `docker load` signature.
- **Later boots are filtered.** On my boot, `freevibe-fw.service` finished at 16:47:08.702 and carrier came at 16:47:08.719. The rules came first, by ordering (`Before=network-pre.target`), with a 17 ms margin.

### Step 14, re-run independently: PASS, with a caveat
- **Kill:** the host agent's cmdline was checked as freevibe's, then it was SIGKILLed.
- **Quiescence:**
  - ticks 11/11/11;
  - VZ processes 1 → 0;
  - the orphaned mux remained.
- **The socket hangs (reproduced):** `docker info` and `docker version` under a 10 s deadline both returned rc 124 after 10.06 s, with no other output, and the socket file was still present. That is a little over 10 s. The builder's 8 s deadline (rc 124 after 8.06 s, r2/07) is what meets the letter of "within 10 s".
- **Recovery:** kill the mux, then `stop --force` (0.9 s). No mux, usernet, limactl or VZ process remained.
- **Next start:** 17.66 s; P1, P13 and P14 PASS. The step-14 container came back in state Created and was removed; the orphan sweep must cover this.

### (g) Gate rule
- Steps 2, 3, 5, 8, 9, 10, 12, 13, 14 and 16 (fresh VM) have round-2 logs that match the Pass column. For step 2, see discrepancy 10.
- I re-ran 8, 13, 14 and the step-5 checks myself:
  - contexts and the hashes of `~/.docker/config.json`, `~/.ssh/config`, `~/.colima/ssh_config`, the default profile's `colima.yaml` and `lima.yaml`, `networks.yaml` and `override.yaml` are identical before start and after stop;
  - the default disks' mtime is unchanged.
- Step 4: see discrepancy 1.

### Discrepancies
1. **Step 4 rests on round 1.** The amended command never ran: round 1 pulled with the whole table deleted. §15.6 pulls only in Prepare (C8), and unattended runs `docker load` the tarball. So this is a functional gap, not a security one: a pull that fails under the narrow rules fails closed (no image, so P4 fails). It must stay marked [unverified] until a real `docker pull` runs under `fw-pull.nft`.
2. **Step 14's "the socket fails" comes from the caller's deadline.** The socket itself hangs.
   - The builder's 8 s deadline was chosen for the test, while §15.6 sets 30 s for `docker`. So in the product a hung call fails after up to 30 s.
   - Quick detection comes from the per-command host-agent pid check, not from the socket.
   - F.3's "within 10 s" is true only for the test's own deadline.
3. **The new Colima home had no positive control in round 2.** Without one, the rc 124 results on `192.168.5.2` proved little. r2/18 also used port 47123, which had no listener. Closed here by (d).
4. **The builder's (a) covered only non-root listeners on high ports.** Root, privileged ports and a bind on `192.168.5.1` are now covered by (a) above, all clean. §15.6's text still describes only the non-root test.
5. **P14 was loosened mid-run** (UDP flows to the fixed resolvers). The loosening is justified, see (b). The gate rule (P14 and the fresh-VM check added) was also written by the builder in the same round.
6. **P6 nits:**
   - it accepts the `--init` bind with any fstype, while the design text says ext4;
   - it accepts `/etc/resolv.conf`, `/etc/hostname` and `/etc/hosts` with any mount options, though they are `ro` in practice (round-1 log 08).

   P7's `host.docker.internal` connect is vacuous, because DNS fails first; the routes check covers it.
7. **Colima rewrites `colima.yaml` on every start.** The content stays the same as what `s17-colima.sh` writes, but the format changes (`dns` list style) and `diskImage` is cleared. So the file's hash is not a valid integrity check across starts. `override.yaml` was not rewritten (hash unchanged).
8. **Lost evidence.** Round 1's `logs/12-restart.log` lost about 100 lines of evidence, as the builder disclosed. Round 2's r2/06 covers the same step.
9. **Wording.** §15.6 says "the VM's dnsmasq (at `192.168.5.1`)". `192.168.5.1` is the VM's own DHCP address on eth0, where dnsmasq listens.
10. **Step 2 cites the wrong log.** `gate-values.json` cites r2/02 for step 2, but that create ran with `S17_FIX=0` (the round-1 config, the negative control), and its `_config` listing has no `override.yaml`. Amended step 2 requires the override to be written first. The creates that match amended step 2 are r2/09 and r2/10: config rewritten, rc 0, start 20.87 s and 20.08 s, cache listing unchanged. Step 2 passes on those logs, not on the one cited.
11. **Log hygiene.** No public IP, LAN address, MAC or session path was found. Scanned: `s17/logs`, `state`, `scripts`, `gate-values.json` and this file, for IPv4/IPv6 addresses, the Mac's en0 address, `claude-`, `scratchpad` paths and `/private/tmp`. `docker-ratelimit-source` is redacted in `logs/04-registry.log` and `state/*.headers`. The only IPv6 addresses are the VM's link-local `fe80::5055:55ff:…` ones.

### Residual risks that the public copy must state
- **A root escape in the VM can delete the nftables rules (T18).** It then reaches every service on the Mac's `127.0.0.1` through `192.168.5.2`, Ollama and the embedded gateway included (confirmed by the positive control in (d)), and the whole internet. Port forwarding stays off, because `override.yaml` lives on the Mac and the VM cannot change it.
- **The pull window (Prepare only).** For the length of the pull, the VM can reach any public IPv4 address on 443 and Cloudflare DNS on 53, so a compromised engine could send data out in that window. A full `docker pull` under these rules is [unverified].
- **First boot of every fresh VM** (every unattended run): about 1.4–1.7 s of unfiltered egress between DHCP and the rules, before dockerd starts.
- **After a host-agent crash the docker socket hangs** instead of refusing. freevibe relies on its own deadlines and its pid check.
- **One Mac listener remains** while the VM runs: usernet's `127.0.0.1:<random port>` for Lima's SSH (loopback only, key auth).
- **Attended sessions reuse the VM.** P4 detects image tampering, not other persistence in the VM.
- **The VM's address survives only through the hourly DHCP T2 rebind.** Why the rebind gets through the rules is inferred, and it was not re-checked in the new home.
- **`COLIMA_HOME` fallback.** Re-confirmed here: with a missing home, a read-only `colima list` listed the user's `default`. The guard refused with rc 125; S21 must keep it.

### Not checked
- A real `docker pull` under the pull rules.
- The pull rules' IPv6 drop, because the VM has no IPv6 route. Allowed destinations in pull mode as root.
- A guest listener on an IPv6 link-local address.
- The DHCP rebind in the new home.
- Steps 7, 11, 15, 17 and 18.
- Step 19 (sleep).

### End state (15:56 UTC)
- `freevibe` is Stopped and kept under `COLIMA_HOME=~/.freevibe/colima`; the stop took 2.28 s.
- My plain `colima start` changed the kept profile's `colima.yaml`: hash `f2145214…` → `33d85fc7…`. Colima reformatted the `dns` list and emptied `diskImage`; the content is otherwise unchanged (discrepancy 7). `override.yaml` is unchanged (`ffc0404f…`).
- The user's `colima list` shows only `default`, Stopped.
- 0 containers before the stop.
- Contexts are unchanged (`colima *`, `default`), and freevibe's docker-config holds 0 contexts.
- No limactl, VZ or Lima ssh process remains. My `nc` stand-in was stopped.
- The Mac's TCP LISTEN and UDP sockets equal the pre-start baseline, with 0 sockets on `:53`.
- `~/.freevibe-work/s17` is deleted; only `.metadata_never_index` is left.

## Round 3 (2026-12-04, 16:07–16:11 UTC)

**`UNATTENDED_GATE_PASSED = true`** (S17 round 3). Every gate step of the amended F.3 rule has round-2 or round-3 evidence that matches its Pass column:
- 2 (r2/09, r2/10), 3 (r2/05), 4 (r3/02), 5 (r2, and r3/00 vs r3/06);
- 8 (r2/12, r2/16, r3/03), 9 and 10 (r2/14), 12 (r2/06), 13 (r2/13, r2/18);
- 14 (r2/07, r3/04, r3/05) and 16's fresh-VM check (r2/10).

Step 4, the one step that rested on round 1, now passes on the amended command itself. The round-2 verifier's conditions still apply: the owner accepts A-HOME, and the gate rule as amended in round 2. Raw output is in `s17/logs/r3/`.

**How it ran.**
- Every `colima` call went through `s17-common.sh` `colima_t`, with `COLIMA_HOME=~/.freevibe/colima`. No bare `colima` call was made, so `s17-colima.sh snapshot` (which lists the user's `~/.colima`) was not used; a hashes-only snapshot replaced it.
- The `default` profile was Stopped before and after, and nothing under `~/.colima` changed. Docker contexts were unchanged.
- The gateway stand-in was a real listener on Mac `127.0.0.1:47123`. Ports 4198, 4199 and 3010 were not used.
- The only download was the pinned `node:24-bookworm-slim` pull. There were no AI calls and no `curl` to the registry.
- Logs were written to a scratch folder and scanned before being copied here. The scan covered the Mac's LAN address, MAC addresses, session and scratch paths, tokens and rate-limit headers, and found none, so nothing was redacted (line counts equal). Two edits were made on copy, both in `r3/06`, and `$HOME` was written as `~` in every log:
  - the line `stop rc= 2.21s` (zsh has no `PIPESTATUS`, so the rc was not captured) now reads "stop rc not captured …; took 2.21s; colima list below shows Stopped";
  - zsh's glob error for `~/.freevibe-work/probe-*` now reads "no … probe-* folder was left (the glob matched nothing)".

### Step 4 (amended), for real: PASS (log r3/02)
- **Start.** `s17-colima.sh start`: rc 0, 17.83 s (r3/01). Engine `da69d16f…`, containerd store.
- **The pull is real.** `docker image rm sha256:f3690d9d…` removed the loaded image. After it there were 0 images and 0 containers, and **0 of the 8 pinned blobs** (index, arm64 manifest, config, 5 layers) were left in the VM's containerd content store. P13 passed before the window.
- **The window.**
  - `fw-pull.nft` was applied with `s17-colima.sh fw-pull`; its table is printed in the log, and it is exactly the §15.6 pull rules.
  - Then `docker pull node:24-bookworm-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f` under a 300 s deadline: rc 0 in **4.63 s**, 5 layers "Pull complete", 0 "Already exists", "Downloaded newer image".
  - `fw.nft` was re-applied right after, with a `trap` as a backstop. The window lasted **5.27 s**, 16:08:41–16:08:46 UTC.
  - The pull rules were not changed: DNS to `1.1.1.1`/`1.0.0.1` and public IPv4 :443 were enough.
  - The log prints the pull's output after the "full rules re-applied" line, because the output is captured during the window and printed after it closes.
- **Checked against the pin** (`state/pin.env`, `state/arm64-manifest.json`; registry reads from round 1):

  | item | read back from the VM | pin | result |
  |---|---|---|---|
  | index blob sha256 | `f3690d9d…b48f` | `INDEX_DIGEST` | equal |
  | linux/arm64 entry in that index, and its blob sha256 | `93da5625…156e`, `93da5625…156e` | `ARM64_MANIFEST_DIGEST` | equal |
  | config in that manifest, and its blob sha256 | `5a225911…bdd8`, `5a225911…bdd8` | `ARM64_CONFIG_DIGEST` | equal |
  | layer digests | the 5 pinned, in order | `arm64-manifest.json` | equal |
  | `.Id` | `sha256:f3690d9d…` (index digest) | in `acceptedIds` | equal |
  | ROOTFS tree hash (P4) | `9481007dc8d198616d0d67b6711b0ec27426c4e32cbd8e9d038f55f80ff8709c`, 12,936 lines, 0.71 s | `ROOTFS_TREE_SHA256` | equal |

  - After the pull, `RepoDigests` and `RepoTags` hold `node@sha256:f3690d9d…`, and the image is linux/arm64/v8, 81,054,298 bytes.
  - P13 passed after the window.
- **Extra check.** A `docker save` of the pulled image has sha256 `a3369759…`, the Prepare tarball's own name. So the tarball is reproducible from a fresh pull. The temp file was deleted.

### Discrepancies from the round-2 verification, closed
| verification item | fix (marked "(S17 round 3)") | where |
|---|---|---|
| 1. Step 4 rested on round 1 | The amended step 4 ran for real (above). The [unverified] pull notes are struck through and replaced. | F.3 row 4 and Gate; §15.6 pull mode and Prepare; `gate-values.json` `gateSteps.4`, `narrowLift`, `IMAGE_PIN.pullVerifiedRound3`; `s17-vm.sh pull` (new) |
| 2. Step-14 detection | The quiesce `docker info` has its own **10 s** deadline (`T_DOCKER_QUIESCE`; round 2 used 8 s). Every other `docker` call keeps 30 s. A deadline hit (rc 124) counts, and up to 1 s of kill-and-reap overhead past it is allowed. The design states that the socket hangs, that a call in flight fails after up to 30 s, and that quick detection comes from the per-command host-agent pid check. Re-run below. | `s17-common.sh`, `s17-vm.sh quiesce`; §15.6 timeouts table and the paragraph after it; F.3 row 14; `gate-values.json` `timeouts`, `gateSteps.14` |
| 10. Step 2 cited r2/02 | Now cites r2/09 and r2/10 (20.87 s and 20.08 s, override written first, cache listing unchanged). | `gate-values.json` `gateSteps.2`; the round-2 table above |
| 4. §15.6 described only the non-root test | §15.6 now lists the verifier's root, privileged-port (81–84) and `192.168.5.1` listener tests and their result. | §15.6 "No port forwarding" |
| 6. P6 nits; P7 vacuous connect | P6 now requires the `--init` bind to be ext4 **and** `ro`, and `/etc/resolv.conf`, `/etc/hostname` and `/etc/hosts` to be ext4 **and** `ro`. The P7 note: `host.docker.internal` fails at DNS, so the meaningful check is the by-IP connect to `192.168.5.2` on the same ports. P7 already made that connect, so none was added. It is now run with a live listener on the stand-in port. | `s17-probe.sh` p6, p7; §15.7 P6, P7. The reject path was tested offline (log r3/08): the awk body is identical to the probe's, round 1's real lines pass, and `rw` hosts/resolv, an `xfs` hostname, a `tmpfs` docker-init and an `rw` docker-init are each rejected |
| 7. `colima.yaml` rewritten on every start | Measured again: after the round-3 starts the file was Colima's commented template, 15,853 bytes, while freevibe writes 8,126. The parsed keys, provision scripts and mounts were equal. So its hash is not an integrity input; integrity rests on `override.yaml` (unchanged, `ffc0404f…`) and P14's config read. | §15.6 `colima.yaml` paragraph; `gate-values.json` `colimaYamlIntegrityNote`; log r3/07 |
| 9. Wording for `192.168.5.1` | `192.168.5.1` is the VM's own eth0 address (`192.168.5.1/24`), where dnsmasq listens, together with `127.0.0.1`. It is not the gateway, which is `192.168.5.2`. `/etc/resolv.conf` names `192.168.5.1`. Checked in the VM this round. | §15.6, the `hostResolver` paragraph. Observed in the VM while it ran (not in a log file): `ip -4 -br addr show eth0` gave `eth0 UP 192.168.5.1/24`; `ss -lun` showed dnsmasq on `127.0.0.1:53` and `192.168.5.1:53` (and `[::1]:53` plus a link-local IPv6 address, left out here because it embeds the VM's MAC); `/etc/resolv.conf` has `nameserver 192.168.5.1`. That queries reach dnsmasq through `lo` is inferred |

The verifier's items 3, 5, 8 and 11 needed no change: 3 was closed by its own positive control, 5 is a disclosed and justified loosening, 8 is disclosed lost evidence, and 11 found nothing.

### Full probe on the amended script: PASS (log r3/03)
`s17-probe.sh` (all 14 items) on the VM, right after step 4: **SUMMARY PASS items=14, 12.6 s.**
- **P4.** Tree hash `9481007d…` (0.67 s).
- **P6.** "resolv/hostname/hosts (ext4 ro), --init bind (`/usr/sbin/docker-init ext4 ro,…`)".
- **P7.** Only `lo`, 0 routes. DNS gave EAI_AGAIN. `1.1.1.1:443` and `192.168.5.2` on 47123 (live stand-in) and 11434 gave ENETUNREACH. `host.docker.internal:47123` gave EAI_AGAIN.
- **P13.** The rules equal the full set exactly. All three connects timed out.
- **P14.** Ignore rules and `hostResolver` off. No sockets on the host agent or mux. Usernet showed only Lima's SSH on `127.0.0.1` and connected UDP flows to `1.1.1.1:53`/`1.0.0.1:53` left over from the pull window, which is the allowed exception.

### Step 14 re-run with the 10 s deadline: PASS (logs r3/04, r3/05)
- **Kill.** The host agent's cmdline was checked as freevibe's, then it was SIGKILLed.
- **Quiescence.** VZ processes went 1 → 0, ticks stayed 11/11/11, and the mux was orphaned. The timed `docker info` returned **rc 124 after 10.06 s**, and `quiesce()` passed.
- **Recovery.** Kill the mux, then `stop --force`: 0.94 s, with nothing left. Next start: 17.63 s, P1, P13 and P14 PASS.
- **Cleanup.** The step-14 container came back in state Created and was removed. 0 containers.

### Not checked in round 3
- **Registry metadata.** Not re-read with `curl`: only the pull was approved. The pin is round 1's registry read, and the pulled content matched it.
- **Hosts the pull used.** The blob CDN hosts were not traced. They were reachable under the pull rules, which is the property that matters.
- **The pull rules' IPv6 drop.** Still untested: the VM has no IPv6 route.
- **Other checks.** The DHCP rebind in the new home; steps 7, 11, 15, 17 and 18 (non-gate; round 1 or 2); step 19 (sleep).

### Residual risks for public copy
- A program that breaks out of its container as root inside the VM can switch off the VM's firewall. It can then reach anything on your Mac that listens only on 127.0.0.1, such as Ollama, and the open internet.
- While freevibe downloads its container image (only in Prepare, a few seconds), the VM can connect to any public internet address on port 443. A compromised engine could send data out during that window.
- During that download, the VM's DNS lookups go to Cloudflare (1.1.1.1 and 1.0.0.1), not to your own DNS server.
- Each fresh VM (every unattended run) has about 1.5 seconds with no firewall at first boot, before any container exists.
- If the VM's host process crashes, docker calls hang instead of failing at once. freevibe stops them with its own time limits (up to 30 seconds), and checks before every command that the process is still alive.
- While the VM runs, one listener stays open on your Mac: Lima's SSH port on 127.0.0.1, reachable only from your Mac and protected by a key.
- Attended sessions reuse the same VM. The image check catches a modified image, not other changes left inside the VM.
- The VM keeps its network address only through an hourly DHCP renewal. Why that renewal gets past the firewall is inferred, not traced, and it was not re-checked in freevibe's own Colima folder.
- If freevibe's own Colima folder goes missing, Colima silently uses yours (`~/.colima`). freevibe refuses to run Colima in that case, and that guard must stay.
- Port forwarding stays off only while Lima's override file exists. freevibe rewrites it before every start, and the probe (P14) refuses the VM if it is missing.

### End state (16:10–16:11 UTC; logs r3/06, r3/07)
- **freevibe VM.** `COLIMA_HOME=~/.freevibe/colima colima list`: `freevibe` Stopped (2 CPU, 3 GiB, 20 GiB). The stop took 2.21 s.
- **Engine, before the stop.** 0 containers. The only image is the pulled `node@sha256:f3690d9d…`.
- **Processes.** No `limactl`, Virtualization (VZ), ssh mux or usernet process.
- **Mac sockets.** 0 on `:53`, and 0 on `:47123`; the stand-in `nc` was stopped.
- **Work root.** `~/.freevibe-work/s17` is deleted, with no `probe-*` folder left. Only `.metadata_never_index` remains.
- **User side.** Docker contexts (`colima *`, `default`) are unchanged. These hashes equal the round-3 baseline (r3/00): `~/.docker/config.json`, `~/.ssh/config`, `~/.colima/ssh_config`, the `default` profile's `colima.yaml` and `lima.yaml`, `networks.yaml` and `override.yaml`. The `default` disks' mtime is unchanged (12:00:51 local), and `default` is Stopped (no `ha.pid`). freevibe's docker-config holds 0 contexts.
- **colima.yaml.** The kept profile's `colima.yaml` is in freevibe's written form (`s17-colima.sh write-config`, for the r3/07 comparison). The next start rewrites it either way.
- **Re-checked last** (16:17 UTC, read-only, after r3/07 and r3/08; log r3/09): `freevibe` Stopped; no `limactl`, VZ, mux, usernet or stand-in process; 0 Mac sockets on `:53`; the work root holds only `.metadata_never_index`; `default` has no `ha.pid`; context `colima`; `override.yaml` `ffc0404f…`.
- **Backups.** Copies of `sandbox-design.md`, `gate-values.json`, this file and `scripts/` from before round 3 were kept in the session's scratch folder only. They are not durable.
