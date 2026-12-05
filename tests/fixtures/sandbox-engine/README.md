# Engine fixtures (S19)

Where each value comes from. S17 recorded docker output as formatted fields (`--format` templates and
probe summaries), not as raw `docker info` / `docker inspect` JSON, so these files place the recorded
values in docker's JSON field names. Nothing here was copied from a raw full-shape capture.

| File | Recorded values (S17 evidence) | Constructed |
|---|---|---|
| `docker-info.json` | `logs/04-pull.log` line 2 (ServerVersion, kernel, OS, OSType, Arch, Driver, DriverStatus, ID, Runc, Containerd, cgroup) | the JSON layout; `Containers: 0` and `Images: 1` (the state after the pull; S17 counted them with `docker ps -a -q` and `docker images -a -q`, not from `docker info`); `SecurityOptions` (docker's usual rootful values, not recorded) |
| `image-inspect-pulled.json` | Id, RepoDigests, RepoTags, Os/Architecture/Variant, Size, Config.Env, Cmd, Entrypoint, User: `logs/04-inspect.log` | the JSON layout |
| `image-inspect-loaded.json` | as above, with RepoDigests and RepoTags empty after `docker load` (`docs/research/sandbox-s17.md` step 16) | the JSON layout |
| `container-inspect.json` | Config.Env keys and values, Entrypoint, image ID: `logs/r3/03-full-probe.log` (P3, P8); every HostConfig value is the §15.6 step-3 spec that P3 passed | container Id (zeros), Name, Created, the bind sources (`/w/.freevibe-work/s1/…`) |
| `docker-ps.jsonl` | image ID, the `freevibe.*` labels | all other fields, in `docker ps --format '{{json .}}'` field names |
| `lima.yaml` | `mounts` (trailing `/` kept, as Lima writes it), `mountType`, `ssh.forwardAgent: false`, Colima's three `portForwards` rules: `logs/r2/05-load-and-p2.log` lines 9–47; no `vmOpts` or `rosetta` key (same log) | the home folder, replaced by `/w`; the comment line; keys S17 did not print are left out |
| `colima.yaml` | `forwardAgent: false`, `rosetta: false` and the rosetta comment: `logs/r2/05-load-and-p2.log` lines 15–17; `portForwarder: none`: `logs/03-p2-by-hand.log` line 10 | the other comments and the excerpt layout |
| `colima-list.txt` | verbatim: `logs/r3/09-final-recheck.log` lines 3–4 (`colima list` in freevibe's home) | nothing |
| `limactl-list.json` | `config.portForwards` (all 5 rules, verbatim): `logs/r2/05-load-and-p2.log` lines 49–53; `hostResolver.enabled: false` (P14, r3/03) | the outer object |

Redaction check: no user path, IP address other than the rule addresses Lima itself prints, MAC address,
pid or token (`grep -rnE "/Users/|fe80|192\.168|token"` finds nothing).
