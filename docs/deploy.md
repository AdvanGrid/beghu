# Deploying beghu

beghu runs as one container with one block-storage volume, configured from the environment only.
Exactly one instance runs per deployment: each account's mirror is a SQLite file and the GitHub App
has one webhook URL. A deploy stops the old container, then starts the new one. Tabs reconnect
within a few seconds, and webhooks GitHub sent meanwhile are caught up by redelivery and sweeps.

This page is the recipe: the image, its environment, the volume, the stop grace period, the edge
in front of it, backups and restore. `deploy/compose.yaml` is a worked example and
`deploy/smoke.sh` checks a built image.

## The image

```sh
docker build --build-arg BEGHU_BUILD_ID="$(git rev-parse HEAD)" -t beghu:"$(git rev-parse HEAD)" .
deploy/smoke.sh beghu:"$(git rev-parse HEAD)"
```

The `Dockerfile`'s stages:

1. `node:24-bookworm-slim` installs the web app's packages with `npm ci --ignore-scripts`, so no
   package runs an install script, checks their registry signatures with `npm audit signatures`,
   and runs `vite build`. The output has the hashed assets with `.br` and
   `.gz` siblings at maximum compression, and `.vite/manifest.json`, which the server reads at
   startup to find the issue panel's chunk.
2. `rust:1-slim-bookworm` runs `cargo build --release --locked -p beghu-server`. It's glibc, not
   musl, because musl's allocator is slow under multi-threaded tokio and SQLite. The bundled
   SQLite gets its pinned flags from `.cargo/config.toml`, and the migrations are compiled in.
3. The same image builds the analysis crate to WASM for the agent's tools, `validate.mjs` and
   `merge.mjs` (`crates/analysis-wasm/build.sh`).
4. The same image cross-builds the beghu CLI (`crates/cli`) with `cargo-zigbuild`, zig as the C
   compiler and linker, for Linux `x86_64` and `aarch64` (static musl) and macOS `aarch64` and
   `x86_64`, into `/app/cli` (`BEGHU_CLI_DIR`), with its semver as `version`. Zig is pinned by
   version and SHA-256, cargo-zigbuild by version. The four add about 25 MB to the image.
5. `gcr.io/distroless/cc-debian13:nonroot` holds `/app/beghu-server`, the web build in
   `/app/web`, the agent's tools in `/app/analysis` and the CLI in `/app/cli`. It runs as
   `nonroot` (uid 65532), has `/data` as its volume and serves plain HTTP on 8080. It's Debian 13
   while the build stages are 12: a binary linked against the older glibc runs on the newer one.
   `cc-debian12` lagged Debian's libssl3 fix for CVE-2026-84782, which fails deployers' image
   scans even though beghu (rustls) never loads libssl.

Each base image is pinned by the digest of its multi-arch index. Bump a tag and its digest
together (`skopeo inspect --raw docker://<image:tag> | sha256sum`). The npm and cargo caches are
BuildKit cache mounts, so a rebuild recompiles only what changed.

`BEGHU_BUILD_ID` is the git SHA, baked into the image's environment. The build fails without it.
`/healthz` reports it, and so do the `X-Beghu-Build` header and the asset record on the volume.
Use it as the image tag too.

The build context leaves out `deploy/secrets/`, every `*.pem` and `.env*` (`.dockerignore`), so
a secret kept in the checkout never lands in a build layer.

CI builds the image and runs `deploy/smoke.sh` against it (the `image` job) on main, and on PRs
that touch the `Dockerfile`, `deploy/`, `Cargo.lock` or the web build's inputs. The smoke test
checks that the image:

- runs as non-root on a fresh named volume;
- reads its secrets from `_FILE` mounts;
- serves `/healthz`, `/readyz`, the shell, and a precompressed immutable asset;
- serves the CLI: its `install.sh` installs this machine's build, which runs and names the
  image's build;
- answers 404 for an unknown asset;
- keeps its state on the volume, the first backup included;
- exits 0 within the drain after SIGTERM.

### The published image

Every push to `main` publishes the image to `ghcr.io/advangrid/beghu:<sha>`, where `<sha>` is the
commit (`.github/workflows/publish.yml`). The package is public, so pulling it needs no
credentials. There is no `latest` or other moving tag: a deploy names a commit, and pins the
image's digest.

The publish workflow:

1. builds the `Dockerfile` for `linux/amd64` with `BEGHU_BUILD_ID` set to the commit, reading no
   build cache, so nothing from an earlier run's GitHub Actions cache can get into the image;
2. runs `deploy/smoke.sh` on it;
3. pushes that same image, retagged, so the published image is the one the smoke test passed;
4. attests the pushed digest twice, both signed through Sigstore with the run's OIDC identity and
   stored in the registry next to the image and on the repo: its SLSA build provenance
   (`actions/attest-build-provenance`), and an SPDX SBOM of the image (Syft, through
   `anchore/sbom-action`, attested with `actions/attest`).

It runs on GitHub-hosted runners only, for pushes to `main` only: no pull request, fork or manual
run can publish or attest. A run that fails before the push publishes nothing. One run per commit
at a time.

A deployer checks an image before using it, from any machine and with no AdvanGrid credentials
(`gh` signed in to any account):

```sh
gh attestation verify oci://ghcr.io/advangrid/beghu@sha256:<digest> \
  --repo AdvanGrid/beghu \
  --signer-workflow AdvanGrid/beghu/.github/workflows/publish.yml \
  --source-ref refs/heads/main \
  --source-digest <sha> \
  --deny-self-hosted-runners
```

It passes only for an image this repo's publish workflow built on a GitHub-hosted runner from
commit `<sha>` on `main`. Add `--predicate-type https://spdx.dev/Document/v2.3` to check the SBOM
attestation instead of the provenance one, and `gh attestation download` (same subject) to read
the SBOM itself. The image's `/healthz` reports `<sha>` as its build.

Because the verify command names `publish.yml` and `refs/heads/main`, that workflow's file name
and its trigger are part of what deployers rely on: rename it or give it another trigger, and
every deployer's check changes meaning.

### The CLI's builds

Each deployment serves the beghu CLI built from its own commit, from `/app/cli`:
`/cli/{os}-{arch}/beghu` (`linux-x86_64`, `linux-aarch64`, `macos-aarch64`, `macos-x86_64`),
`/cli/manifest.json` (the CLI's version, the server's build, and each binary's SHA-256 and size)
and `/cli/install.sh`, which installs the build for the machine it runs on, checked against those
SHA-256s, with `curl -fsSL https://beghu.example.com/cli/install.sh | sh`. The script names the
deployment by `BEGHU_PUBLIC_URL`. The `/cli` page of the public site says how engineers install,
sign in and update it.

The binaries are files in the image, so the image's provenance and SBOM attestations cover them.
To check a CLI an engineer installed, verify the image as above, then compare the binary with the
image's copy:

```sh
docker create --name beghu-cli ghcr.io/advangrid/beghu@sha256:<digest>
docker cp beghu-cli:/app/cli/linux-x86_64/beghu ./beghu-from-image && docker rm beghu-cli
sha256sum ./beghu-from-image ~/.local/bin/beghu
curl -fsS https://beghu.example.com/cli/manifest.json
```

The macOS builds are cross-built on Linux and never notarised: zig's linker ad-hoc signs them,
and a download with `curl` (as `install.sh` makes) carries no quarantine flag, so they run. CI's
`cli-macos` job runs both on a real Apple-silicon Mac (the `x86_64` one under Rosetta) from the
image CI built.

The server holds every CLI call to `MIN_CLI` (`crates/server/src/cli/mod.rs`): an older CLI's
calls answer `426`, and it updates itself from the deployment and carries on. A CLI newer than
the deployment's is refused with `409` and told to run `beghu update`, which installs exactly the
deployment's build.

## Environment

A missing or malformed value stops startup with a message that names the variable (exit code 2).
Every secret also accepts `<NAME>_FILE`, the path of a file holding it, trimmed. An empty secret is
refused either way.

| Variable | Required | What it is |
|---|---|---|
| `BEGHU_PUBLIC_URL` | yes | Where browsers reach beghu (`https://beghu.example.com`). It's the `Origin` beghu accepts writes from, and it sets the OAuth callback and the setup URL. |
| `BEGHU_DATA_DIR` | yes (image: `/data`) | The volume. See [The volume](#the-volume). |
| `BEGHU_TOKEN_KEY` | yes, secret | The master key: at least 32 random bytes, base64. HKDF derives the key that encrypts GitHub tokens in the control DB and the key that signs image-proxy URLs. Make one with `head -c 32 /dev/urandom \| base64`. |
| `GITHUB_APP_ID` | yes | The GitHub App's numeric id. |
| `GITHUB_CLIENT_ID` | yes | The App's OAuth client id (`Iv1.…`). |
| `GITHUB_CLIENT_SECRET` | yes, secret | The App's OAuth client secret. |
| `GITHUB_APP_PRIVATE_KEY` | yes, secret | The App's private key, PEM as GitHub hands it out (PKCS#1 or PKCS#8). In an env var, escaped newlines (`\n`) are accepted; `_FILE` is the usual route. |
| `GITHUB_WEBHOOK_SECRET` | yes, secret | The App's webhook secret, which signs every delivery to `/webhook`. |
| `GITHUB_APP_SLUG` | no | The App's URL name (`github.com/apps/<slug>`). It's where installing starts when GitHub can't be asked. |
| `PORT` | no (image: 8080) | The plain-HTTP port. Without the image's setting it's 3000. |
| `BEGHU_BUILD_ID` | no (image: the git SHA, a required build arg) | Letters, digits, `.`, `_` and `-`, up to 64. `dev` if unset. |
| `BEGHU_WEB_DIR` | no (image: `/app/web`) | The `vite build` output: the app and the prerendered public site (`site/`: the landing page at `/`, `/cli`, `/pricing`, `/privacy`, `/terms`, `robots.txt` and `sitemap.xml`, whose canonical URLs take their origin from `BEGHU_PUBLIC_URL`). Without it the server answers only `/api`, `/auth`, `/webhook` and the probes, as in dev, where Vite serves the app and the site. |
| `BEGHU_CLI_DIR` | no (image: `/app/cli`) | The beghu CLI's builds this server serves (see [The CLI's builds](#the-clis-builds)): `version` and `<os>-<arch>/beghu` for each platform built. Set but without `version` or any build refuses startup; unset, `/cli/install.sh`, `/cli/manifest.json` and the binaries answer 404. |
| `BEGHU_CLIENT_IP_HEADER` | no | The request header your edge overwrites with the address it was called from: `CF-Connecting-IP` (Cloudflare), `Fly-Client-IP` (Fly.io), or `X-Forwarded-For` (the last address in it counts, the one your edge appended). Set, beghu caps the `beghu login`s waiting per client by it. Unset, there's no per-client cap and beghu reads no such header. Name only a header your edge always overwrites: any other is the caller's to forge. Behind more than one proxy, name the outermost edge's header (behind Cloudflare, always `CF-Connecting-IP`): `X-Forwarded-For`'s last address is then the inner proxy's or the outer edge's, not the client's. nginx passes a caller's `X-Forwarded-For` through unless told: with it, set `proxy_set_header X-Forwarded-For $remote_addr;`. See [The edge](#the-edge). |
| `BEGHU_ANALYSIS_DIR` | no (image: `/app/analysis`) | The agent's tools, `validate.mjs` and `merge.mjs`, built from the same commit (`crates/analysis-wasm/build.sh`). An analysis run serves them as they are. Set but missing either file refuses startup; unset, a run answers 503 for them. |
| `GITHUB_API_URL` | no | Default `https://api.github.com`. Dev and CI point it at Fake GitHub. |
| `GITHUB_WEB_URL` | no | Default `https://github.com`. It serves the OAuth pages. |
| `GITHUB_GIT_URL` | no | Default `GITHUB_WEB_URL`. Where a repo's git is read, over HTTP/2. Dev and CI point it at Fake GitHub's git listener. |
| `GITHUB_ATTACHMENTS_URL` | no | Default `https://private-user-images.githubusercontent.com`: where the attachment URLs GitHub mints into a post's HTML point. The attachment route fetches from nowhere else. Dev and CI point it at Fake GitHub's `/private-user-images`. |
| `BEGHU_DEV_IMAGE_HOSTS` | no, dev only | Loopback `ip:port`s, comma-separated, that the image proxy may fetch from despite its address guard: Fake GitHub's stand-in for the web's image hosts. beghu refuses to start with it set unless `GITHUB_API_URL` is on this machine. Never set it in production. |
| `BEGHU_DEV_UNPACED` | no, dev only | `1` lets beghu read PRs ahead as fast as Fake GitHub answers, without the pace that keeps it inside GitHub's limits: for making the dev stack's pristine repo stores. beghu refuses to start with it set unless `GITHUB_API_URL` is on this machine. |
| `BEGHU_DEV_WRITABLE_REPOS` | no, dev only | `owner/name`s, comma-separated: the only repos beghu writes to. Any other write is refused before it reaches GitHub. `./dev-ctl start --github` sets it to `AdvanGrid/beghu-sandbox`. Leave it unset in production. |
| `BEGHU_REPO_STORE_MAX` | no | What the repo stores may take on the volume, all together: bytes, or a number with `MB` or `GB` after it. Default `5 GB`. At the ceiling, PRs kept whole go back to their first screen, least recently selected first, then first screens go too, and the server logs it. A repo's history and its PRs' file lists always stay. |
| `BEGHU_MIRROR_CONNECTIONS` | no | The cap on open mirror connections across all accounts. Default 256. |

Fake GitHub's dev App key is committed to this repo (`crates/fake-github/src/dev-app-key.pem`),
so it's public. beghu refuses to start with it unless `GITHUB_API_URL` is on this machine
(`localhost` or a loopback address). A real deployment needs its own App and key.

### Secrets

- Keep the four secrets out of the image and out of the repo: mount them as files and name them
  with `<NAME>_FILE` (Docker or Compose secrets, Kubernetes Secrets mounted as a volume). Plain
  env vars work, but show up in `docker inspect` and process listings.
- Keep `BEGHU_TOKEN_KEY` apart from the volume and its backups. A backup holds GitHub tokens
  encrypted under that key, so either one alone is useless.
- Losing `BEGHU_TOKEN_KEY` costs every account a sign-in, nothing more: the stored tokens can no
  longer be read.
- There's no rotation in v1. GitHub lets an App have two private keys, so rotating that one later
  only needs the config to accept a list.

## The volume

`BEGHU_DATA_DIR` must be block storage: a local disk, or one network-attached volume with a single
writer (ext4 or xfs, Kubernetes `ReadWriteOnce`, k3s `local-path`, Longhorn). SQLite's WAL needs
POSIX locks and a shared-memory map, which network filesystems don't give reliably. At startup
beghu checks the directory's filesystem with `statfs`. It refuses to start on NFS, SMB/CIFS, 9p
(WSL and Podman machine shares), CephFS, AFS, Coda, NCP and Lustre, and names the filesystem. On
FUSE it starts with a warning: `statfs` can't tell a local FUSE overlay from sshfs or s3fs, and
the network ones aren't safe for SQLite.

What's on it:

| Path | What it is |
|---|---|
| `control.db` (with `-wal`, `-shm` while running) | Accounts, sessions, encrypted tokens, synced repos, webhook deliveries, preferences. The only state that can't be rebuilt. |
| `backups/` | The control DB's backups. See [Backups and restore](#backups-and-restore). |
| `mirrors/<github user id>.db` | Each account's mirror. It's disposable: it's rebuilt from GitHub if it's lost, and never backed up. |
| `repos/<github repo id>.db` | A repo store: the totals, file lists and commits of the repo's open PRs, the repo's history (its commits, without files) and the code its open PRs change, compressed, for every account that syncs it. Disposable as the mirrors are, and never backed up: it's fetched again. A closed PR's rows go a day after it closed; the whole file goes once only dormant accounts, or none, sync the repo. The code and history also go when beghu may not read them any more: see [What a withdrawal deletes](#what-a-withdrawal-deletes). |
| `repos/<github repo id>/blobs/<sha>.zst` | That code's larger files, over 100 KB each. They go with the store. |
| `analyses/<github user id>.db` | Each account's PR view analysis runs and latest analyses. Not backed up (an analysis is made again by running the agent again); deleted with the mirror when the account goes dormant or disconnects. An account that loses access to a repo loses its analyses of that repo's PRs. An ended run is kept 30 days, to tell its agent why it ended, then pruned by the daily check. |
| `assets/` | The web build's hashed assets, this build's and the ones still kept from earlier builds. |
| `builds/<build id>.json` | Each build's asset list, and when a later build superseded it. |

The image's `/data` is owned by uid 65532, so a fresh named volume starts out writable. A host
directory bind-mounted there must be writable by uid 65532 (`chown -R 65532:65532 <dir>`).

Disk: about 0.5 GB per account with 20k issues and 20k PRs, plus room for one re-import at a time,
whose new mirror is built beside the old one. Ten GB covers about five accounts. These numbers are
placeholders until real builds are measured.

The repo stores come on top, up to `BEGHU_REPO_STORE_MAX` (5 GB by default) however many repos are
synced. Measured on beghu's own PRs, kept whole: 34 KB for one of 7 files, 3.1 MB for one of 332. A
PR nobody has selected takes less, its first screen's files alone: 5,694 open PRs across 11 repos
took 25.5 MB, their repos' history included. Those PRs share most of their files, so plan by the
first two.

Memory: git's answers share a budget of 256 MB, for all repos together, by what they hold unpacked; one
that doesn't fit waits. A repo's first history comes in parts if it's too long for one answer. A repo
with more than a million commits goes without its history: its PRs show GitHub's own list of their
commits (at most 250) and no code, and the server logs that once. A file over 64 MB isn't fetched.
Colouring code takes memory too: keep 512 MB free for it, on top of what the server otherwise uses.
All files together stay under that, ones made to fill it included: at most four are parsed at once,
only one of them over 128 KB, and beside one over 1 MB only one other. So it doesn't grow with the
number of people. A file that takes too much memory, or over 2 s of a processor, is shown without
colours. Most code fits in the memory at any size up to 4 MB, the largest that's coloured. Very dense
code fits up to 2 or 3 MB: a call or an element of a few characters after the other, Markdown of
short paragraphs, lists and tables, or a list of one-digit numbers. How large a file 2 s is enough for depends on the processor: on a slow, busy one,
1 MB of dense code took 0.7 to 1.8 s.

## The GitHub App

`github-app/manifest.json` has every permission and event beghu asks for.
`github-app/create-app.mjs` makes a new App from it, and the file is only for that: changing it
changes no App that exists.

| Permission | What it's for |
|---|---|
| Metadata: read | Which repos there are, and each person's role. GitHub gives it to every App. |
| Issues: write | Reading issues, and the changes people make to them. |
| Pull requests: write | Reading PRs, "Viewed", and updating a PR's branch. |
| Contents: write | Reading the repo's history and the code its PRs change, over git. Writing is only for merging, updating a branch and deleting a merged one, each when someone asks. beghu never pushes code. |
| Checks: read, Commit statuses: read | Whether a PR's checks pass. |
| Actions: write | Which jobs are running, and running failed ones again when someone asks. |
| Merge queues: read | Where a PR is in a merge queue. |

| Events | What they're for |
|---|---|
| `issues`, `issue_comment`, `label`, `milestone`, `sub_issues`, `issue_dependencies`, `issue_relates_to` | Issues, their comments and relationships. |
| `pull_request`, `pull_request_review`, `push` | PRs, and the pushes to their branches and the ones they merge into. |
| `check_run`, `check_suite`, `status`, `workflow_job`, `merge_group` | Checks, and merge queues. |
| `repository` | Repos renamed, moved, archived and deleted. |

GitHub sends an App its `installation` events without being asked. It never needs
Administration.

### Upgrading to a build that asks for more

A new build may need permissions or events your App doesn't have yet. The server compares the two
at startup and logs a warning that names what's missing.

1. In the App's settings on GitHub, under "Permissions & events", add what the warning names, or
   everything the tables above have. Save.
2. GitHub then asks every account the App is installed on, by email and on the installation's
   page. An owner of the account approves the update, all of it or none.
3. Until they do, the installation goes on with what it had. beghu says in place what it can't
   show and who can change that, and the repo picker marks the owner with "Waiting for approval of
   beghu's new permissions".
4. An approval reaches beghu by webhook, and what it opens is read within minutes. Nothing needs a
   restart. beghu also compares the permissions daily and at each start, so a missed webhook only
   delays it.

Taking a permission back needs no approval, and GitHub doesn't say so by webhook. beghu notices at
the first refusal, or in the daily check. When it's Contents, it deletes the history and code it
kept of that installation's repos.

### What a withdrawal deletes

When Contents is withdrawn, when beghu is uninstalled or suspended, and when a repo is taken out of
the installation, beghu deletes the repo's code and history so that no byte of them is left in
`repos/`: not in the store's file, its WAL or `blobs/`. What stays is what GitHub gives without
Contents: its open PRs' file lists, and the newest 250 commits of each. The store is written anew with
only that, in memory first (a few MB). If something keeps that from finishing (a
reader, a stop), beghu logs it and goes on within the hour, or at the next start. A store nobody syncs
any more goes altogether, file and all.

Ordinary pruning (a closed PR, a replaced file) deletes the rows and `blobs/` files, gives the space
back and empties the WAL, but bytes of what was deleted can stay in unused parts of the store's pages
until they're written over. Deleting a file doesn't erase the volume's own blocks or snapshots:
encrypt the volume if that matters to you.

## Starting and stopping

The spec's startup order (#86) is:

1. Migrate the control DB, after a `VACUUM INTO` backup (`backups/control-before-v<N>.db`). A
   failed migration stops startup, and so does a database newer than the build. (Before this,
   beghu checks the volume.)
2. Copy this build's assets to the volume, and prune the old ones.
3. Delete dormant accounts' mirror files.
4. Listen.
5. Resume the webhook deliveries that were acknowledged but never processed, ahead of any that
   arrived since step 4, then start reconciliation: its first redelivery run asks GitHub again for
   the deliveries it sent during the downtime, and its sweeps follow. Both run in the background,
   so readiness doesn't wait on GitHub.
6. Start the migration walker, which migrates active mirrors one at a time.

Then the other jobs start: the hourly backup, asset pruning, and the accounts' repo re-reads. An
import a restart cut short resumes at its account's next re-read of its repos.

Step 3 covers accounts that lost access and dormant ones: an account nobody has used beghu as for
30 days goes dormant at the daily accounts check, which deletes its mirror (its next use, or its
next sign-in, re-imports it). Step 6's walker brings each active account's mirror up to the
build's schema after a deploy with a new in-place mirror migration, one at a time and the most
recently used first, so a returning user seldom waits on "Updating mirror…". A mirror it hasn't
reached yet still migrates on its first use. A `.rebuild.sql` migration isn't walked: each mirror
it replaces is rebuilt and re-imported on its account's first use.

`/healthz` answers 200 with `{"build": "<build id>"}` whenever the process answers. It never
touches a database, so use it for liveness. `/readyz` answers 503 while the startup after
listening (step 5 on) runs, 200 once it's done, and 503 again while beghu drains, so use it for
readiness. beghu serves from step 4: a webhook delivery that comes in before step 5 is acked and
waits behind the resumed ones.

### Stopping

The figures, which the code, the `Dockerfile` and `deploy/compose.yaml` refer to:

| What | How long |
|---|---|
| The drain, start to exit | at most **25 s** |
| Of which steps 1 to 4 and the server's stop | at most 22 s |
| Of which the WAL checkpoint (step 5) | at most 3 s |
| The platform's stop grace period | at least **30 s** |

On SIGTERM, beghu drains:

1. `/readyz` answers 503.
2. The live streams (`/api/stream`) close, and tabs reconnect to the next instance.
3. New writes get 503 with `retry-after`, and the writes already in flight get to finish their
   GitHub call and mirror write.
4. The jobs stop at their next await: the import, the relationship read-backs, the webhook
   dispatcher, the repo re-reads, backups and asset pruning. Each one's work is picked up at the
   next start. An import a restart cut short resumes, and a webhook delivery not yet settled is
   replayed. A token refresh already under way is waited for, since GitHub has already spent
   the old refresh token.
5. beghu stops taking connections. It then seals each database, so nothing still running can
   write to it, lets the write in flight finish, folds the WAL into the file, and exits 0. The
   databases are checkpointed all at once, so one kept waiting doesn't use up the others' time,
   and a control DB backup under way is cut short (its half-written copy is deleted; the next
   start takes one if the newest is over an hour old). A checkpoint a reader kept from
   completing is logged; its WAL stays beside the file, whole, and the next start replays it.

A second SIGTERM during the drain exits at once.

**Set the platform's stop grace period to at least 30 s.** Docker's default is 10 s, which kills
the drain partway:

- `docker run --stop-timeout 30`;
- `stop_grace_period: 30s` in Compose;
- `terminationGracePeriodSeconds: 30` on Kubernetes.

## The edge

The container serves plain HTTP/1.1 and never does TLS. It doesn't speak h2c, so the edge talks
HTTP/1.1 to it. Whatever sits in front of
it (Cloudflare proxied DNS, a Kubernetes ingress, Caddy, nginx) must:

- **Give browsers HTTP/2** (or HTTP/3). The live stream holds a connection open per tab, so
  HTTP/1.1's six-connection limit runs out.
- **Not buffer `/api/stream`.** It's Server-Sent Events. beghu sends `X-Accel-Buffering: no` and
  `Cache-Control: no-store` on it, which nginx honours. Elsewhere, turn response buffering off
  for that path.
- **Have an idle timeout over 15 s.** The stream sends a heartbeat every 15 s.
- **Keep `Host` and `Origin` as the browser sent them, and set `X-Forwarded-Proto`.** beghu
  refuses writes whose `Origin` isn't `BEGHU_PUBLIC_URL`'s.
- **Pass response bodies and encodings through unchanged.** beghu compresses for itself: br or gzip
  by `Accept-Encoding`, on the fly for the API and the shell, and from the precompressed siblings
  for assets. So no recompression, no minifying, and no HTML or JS rewriting (Cloudflare's Rocket
  Loader and Auto Minify off).
- **Pass beghu's own 4xx and 5xx responses through as they are**, with no custom error pages.
  beghu's errors carry typed JSON bodies that the app acts on: 503 `github_down` and `unavailable`
  (with `retry-after`), 424 `maybe_posted`, 409 `conflict`, and the rest. A replaced body
  turns a recoverable state into a generic failure.
- **Add no cache rules for HTML or `/api/*`.** beghu sets its own `Cache-Control`:
  `private, max-age=300` on the shell (kept by browsers only, so no shared cache serves an old
  build's shell after a deploy), `no-store` on the API, and
  `public, max-age=31536000, immutable` on `/assets/*`.
- **Rate-limit `POST /api/cli/login` at the edge.** Anyone may start a `beghu login`, signed in
  or not. beghu caps the logins waiting for approval at 10,000 at once, answering `429` with
  `Retry-After` past it. That cap keeps the control DB's logins bounded, but one anonymous
  script can hold it and refuse every `beghu login` for up to 10 minutes at a time. A login
  starts with one request, so a few a minute per address is plenty.
- **Set `BEGHU_CLIENT_IP_HEADER` for per-client caps.** beghu never counts by the TCP peer: behind
  your edge that's the edge, the same for everyone. Name the header your edge overwrites with the
  caller's address (see [Environment](#environment)), and beghu also caps the logins waiting at
  20 per client, an IPv6 address counting by its /64.
- **Without either, one client can block `beghu login`s for everyone** until the logins it holds
  expire. Browsers are unaffected, and so is every CLI already signed in. The counts are in
  memory, and a restart forgets them.
- **Leave `POST /webhook` unchallenged** by WAF, bot and rate rules. GitHub can't answer a
  challenge. beghu checks each delivery's signature itself.

The health endpoints are for the platform. They can stay internal.

## Backups and restore

Every hour beghu writes a `VACUUM INTO` copy of the control DB to
`backups/control-<UTC time>.db` (for example `control-20261027T140000Z.db`). The copy reads a
snapshot on a connection of its own, so writes carry on while it runs. It keeps the 24 newest
(hourly), plus, from the ones older than those, the newest of each of the 7 latest days that have
one (daily), and deletes the rest, along with any backup a crash left half written (`.tmp`). A start takes one at once if the newest is over an
hour old. The copy taken before a migration and any other file in `backups/` are left alone.
Mirrors are never backed up.

Disk: at most 31 copies (24 hourly, then 7 daily) of the control DB, each about its size after `VACUUM`
(no free pages), plus one copy per migration. The control DB holds accounts, sessions, tokens,
picks and the last four days of webhook deliveries, so it's usually a few MB, and 31 copies a
few hundred MB at most.

beghu doesn't copy backups off the volume. Use volume snapshots or a periodic `rsync` of
`backups/` for that, and keep `BEGHU_TOKEN_KEY` elsewhere.

To restore:

1. Stop beghu (with the grace period, so the drain checkpoints the WAL).
2. Copy a backup over `control.db`, and delete `control.db-wal` and `control.db-shm` if they're
   there. Everything on the volume must stay owned by uid 65532, the image's user.
3. Start beghu.

The image has no shell, so step 2 runs in a helper container on the same volume, as uid 65532.
With Compose's `beghu-data` volume (Compose prefixes it with the project name, as
`docker volume ls` shows):

```sh
docker compose -f deploy/compose.yaml stop beghu
docker run --rm --user 65532:65532 -v deploy_beghu-data:/data busybox:stable sh -c '
  cp /data/backups/control-20261027T140000Z.db /data/control.db.restoring &&
  rm -f /data/control.db-wal /data/control.db-shm &&
  mv /data/control.db.restoring /data/control.db'
docker compose -f deploy/compose.yaml start beghu
```

Running it as uid 65532 keeps the restored file owned by the user beghu runs as. A file left
owned by root can't be opened for writing, and beghu won't start.

The control DB is now as of the backup. Sign-ins and repo picks made since are gone: those
accounts sign in or pick again. If a token refresh happened since the backup, its account is asked to sign
in again. GitHub refresh tokens are single-use, and the backup holds the spent one. Webhooks
GitHub delivered since are caught up by redelivery, and anything redelivery can't reach is caught
up by sweeps. The mirrors stay as they are.

Losing both the control DB and its backups costs every account a sign-in and a re-import.

## Assets across a deploy

A tab still running the previous build loads its chunks from `/assets/*` until it next navigates.
Each start copies its build's assets onto the volume, skipping files already there with the same
bytes, records the build in `builds/`, and marks the build before it superseded. A build id
deployed again keeps the files it listed before, as well as its new ones. A build superseded more than 24 h
ago is pruned, along with every file no remaining build lists. Pruning runs at startup and when a
superseded build's day is up. Any unknown `/assets/*` path is a 404, never the shell. That's
about 1–2 MB per build.

The tab moves itself to the new build. The shell names its build (`<meta name="beghu-build">`),
and every API answer and the stream's opening `reset` name the server's. Once a tab hears of
another build, its next navigation inside the app loads the document afresh instead, revalidating
the cached shell, unless the tab holds unsaved text: then it navigates in place, and the first
navigation without loads. A route's chunk that fails to load anyway (the tab hadn't heard yet,
and the old files are gone) reloads its URL once; a failed preload says nothing.
`./dev-ctl deploy` does this locally, and `web/e2e/deploy.spec.ts` checks it with the old
build's assets kept and pruned.

## First-load size

The cold first load (the shell, the entry chunk and the stylesheet, compressed) is budgeted at
48 KB on the wire (`docs/research/first-load.md`). In v1 the budget isn't a blocker: the image
ships whatever the build produces. The perf gates (#117) will enforce it.

## The contract check

`.github/workflows/contract.yml` runs `crates/contract` against real GitHub as a private App,
`beghu-ci`, to keep Fake GitHub honest (`docs/research/contract-check-shapes.md`). The App is
installed on two repos and nothing else: the private `AdvanGrid/beghu-sandbox` and the public
`AdvanGrid/beghu-queue-sandbox`. Its permissions include Contents: write, so a key in CI must reach
no repo that matters. Reads run nightly on both with read-only installation tokens, git's own reads
(what a repo's branches are at, its history without files, and files by their SHA) with a token
that has Contents and nothing else, and read webhook payloads back from the App's delivery log.
Writes run weekly, on `workflow_dispatch`, and on pushes to `main` that touch the fake's templates
or beghu's GitHub client, on `AdvanGrid/beghu-sandbox`, each undone in the same run. The write run
also opens a PR on `AdvanGrid/beghu-queue-sandbox`, whose Actions run, reads its checks until they
finish, closes it and deletes its branch (`CONTRACT_CHECKS_REPO`). What only
busy repos have is read by hand with a dev App before a release. Run it by hand (`workflow_dispatch`, `both`) before each release.
Drift fails the run and is commented on the one "Contract drift" issue on the sandbox. Webhook
events unseen for 14 days go on the same issue under "Coverage gaps". It never runs on pull
requests.

Setup, once, by an org owner:

1. Register `beghu-ci` under AdvanGrid from the manifest:
   `node github-app/create-app.mjs --org AdvanGrid --name beghu-ci --hook-url https://smee.io/<a channel nobody listens to>`.
   Its webhook must stay active, or GitHub keeps no delivery log to read. In its settings,
   turn off user-token expiration and turn on device flow.
2. Install it on `beghu-sandbox` and `beghu-queue-sandbox`, and on nothing else.
3. Sign the machine user in to `beghu-ci` once by device flow, and keep its token. The machine
   user is an org member with Read on `beghu-queue-sandbox` and Write on `beghu-sandbox`. The write run
   writes with its token, as beghu writes with users' tokens. It needs Write because a lower role
   has some edits silently dropped. The write run assigns only the machine user itself.
4. On `AdvanGrid/beghu`, make an environment called `contract`, limited to `main`, with these
   secrets: `CONTRACT_APP_ID`, `CONTRACT_APP_KEY` (the PEM), `CONTRACT_CLIENT_ID`,
   `CONTRACT_CLIENT_SECRET` and `CONTRACT_USER_TOKEN` (the machine user's token). Until
   `CONTRACT_APP_ID` and `CONTRACT_APP_KEY` are set, each run skips with a notice instead of
   failing. The repos it reads are in the workflow (`CONTRACT_REPOS`).

The repo is public, and GitHub turns off a public repo's scheduled workflows after 60 days
without activity. The workflow's weekly `keepalive` job enables it again. If it stops anyway,
`gh workflow enable contract.yml` starts it again.

When the check reports drift, fix the fake. Then record its templates again from GitHub and
review the diff: `./dev-ctl contract record read` and `record write`, with a dev App set up
(see the next section). Then close the drift issue.

## Developing against real GitHub

Fake GitHub can't show some things (AGENTS.md lists them). For those, each developer registers
their own dev App under AdvanGrid. Run `node github-app/create-app.mjs --org AdvanGrid --name beghu-dev-<you> --hook-url https://smee.io/<your channel> --callback-url http://localhost:5173/auth/callback`,
then install it on the repos you need and on `beghu-sandbox`. Then:

- `./dev-ctl github setup --smee https://smee.io/<your channel>` copies the credentials
  create-app wrote into `.dev/github/` and checks them by minting an installation token for the
  sandbox. It warns when the App lacks a webhook event the manifest asks for.
- `./dev-ctl start --github` runs the server against GitHub, with its data in
  `.dev/data-github`, and runs smee-client to forward the App's webhooks. Fake GitHub doesn't
  run. Every repo you can see is read, but writes go only to `AdvanGrid/beghu-sandbox`
  (`BEGHU_DEV_WRITABLE_REPOS`). Any other write is refused before it reaches GitHub.
- `./dev-ctl contract read|write` runs the contract check as your dev App. `--fake` runs it
  against the running fixture stack's Fake GitHub instead.

smee-client re-serialises each payload before it forwards it. A delivery whose JSON GitHub wrote
another way (its escapes) then fails its signature check, and the server refuses it. Redelivery
and the sweeps catch up.
