//! Configuration, from the environment only. Every secret also accepts `<NAME>_FILE`. A missing
//! or malformed value refuses startup and names the variable.

use base64::Engine as _;
use std::path::PathBuf;
use std::time::Duration;

pub use mirror_db::Config as MirrorsConfig;
pub use repo_db::Config as RepoStoresConfig;

pub struct Config {
    /// `BEGHU_BUILD_ID`: the git SHA in production.
    pub build_id: String,
    /// `BEGHU_PUBLIC_URL`: where browsers reach beghu, kept as its origin (scheme, host and a
    /// port other than the scheme's own, in lower case), as browsers send it in `Origin`. Sets
    /// the OAuth callback.
    pub public_url: String,
    /// `BEGHU_DATA_DIR`: the volume, on block storage. Holds `control.db`, `backups/`,
    /// `mirrors/`, `repos/`, `analyses/`, and with a web build `assets/` and `builds/`.
    pub data_dir: PathBuf,
    /// `BEGHU_TOKEN_KEY`: the HKDF master key (base64, at least 32 bytes).
    pub token_key: Vec<u8>,
    pub github: GitHubConfig,
    /// `BEGHU_WEB_DIR`: the built web app (`index.html`, the shell template; `assets/`;
    /// `.vite/manifest.json`, which names the chunks the shell preloads; and `site/`, the
    /// prerendered public site).
    /// Without it the server answers only `/api`, `/auth` and the probes, as in dev, where Vite
    /// serves the app.
    pub web_dir: Option<PathBuf>,
    pub mirrors: MirrorsConfig,
    /// The repo stores: PRs' files and commits, read ahead (`repo_store/`).
    pub repo_store: RepoStoreConfig,
    /// `BEGHU_ANALYSIS_DIR`: the agent's tools, `validate.mjs` and `merge.mjs`, built from this
    /// server's own commit (`crates/analysis-wasm/build.sh`; the image has them in
    /// `/app/analysis`, and `./dev-ctl` builds them into `target/analysis-tools`). An analysis
    /// run serves them as they are. Set but missing either file refuses startup; unset, the run
    /// answers 503 for them.
    pub analysis_tools: Option<PathBuf>,
    /// The migration chain stored and uploaded analyses go through: always
    /// [`analysis::CHAIN`], this build's. A test may give one a version ahead, with a step of its
    /// own, to drive a migration through HTTP before the schema has a second version.
    pub analysis_chain: &'static analysis::Chain<'static>,
    /// How long analysis runs live (spec #176, "The run"): 24 h unused, 2 h idle, 7 days at most.
    pub runs: RunLifetimes,
    /// `BEGHU_CLI_DIR`: the beghu CLI's builds this server serves at `/cli/{os}-{arch}/beghu`,
    /// built from its own commit (the image's `cli` stage writes `/app/cli`): `version` (the
    /// CLI's semver) and `<os>-<arch>/beghu` for each platform built. Set but without `version`,
    /// or with no build, refuses startup; unset, the `/cli/` downloads answer 404, and the CLI
    /// version this server answers for is the one in its own source (`crates/cli/Cargo.toml`).
    pub cli_dir: Option<PathBuf>,
    /// The beghu CLI's sign-ins: the floor its calls are held to and how its device flow runs.
    pub cli: CliConfig,
    /// Tests only, always `None` in a deploy: where an analysis run stops for the test, so it
    /// can act on the run between a request's start and its write, which nothing else can time
    /// (an upload superseded as it's stored, a run ended twice at once). See [`RunPause`].
    pub analysis_pause: Option<RunPause>,
    /// How often a signed-in account's visible repos and roles are re-read from GitHub.
    pub repo_refresh_every: Duration,
    /// How long after a failed re-read of the roles the next is tried (a minute): long enough
    /// that a failing GitHub isn't asked on every request, short enough to recover soon.
    pub roles_retry_after_failure: Duration,
    /// How old the account's repos must be before the App's setup URL re-reads them (a minute).
    /// Any site can send a browser there, so this bounds what it can make beghu ask GitHub; a
    /// user back from installing sooner sees the new repos when the installation's webhook lands.
    pub setup_reread_after: Duration,
    /// How long who can be assigned to a repo's issues is served as GitHub last listed it before
    /// an open asks GitHub again, in the background (a minute).
    pub assignees_recheck_after: Duration,
    /// How long after a repo's import fails (GitHub refusing a call for good) it's tried again (a
    /// minute), doubling with each failure in a row up to six hours.
    pub import_retry_after: Duration,
    /// How long one of the import's calls keeps retrying a 5xx or an unanswered call (five
    /// minutes, or ten tries, whichever comes first) before its repo's import fails for the
    /// round. A rate limit is waited out however long it lasts.
    pub import_give_up_after: Duration,
    /// `GITHUB_WEBHOOK_SECRET`: the App's webhook secret, which signs every delivery.
    pub webhook_secret: String,
    /// How often `/api/stream` sends a heartbeat (15 s): under the edge's idle timeout.
    pub stream_heartbeat: Duration,
    /// How long a processed webhook delivery's GUID is kept to dedupe redeliveries (4 days:
    /// GitHub's 3-day redelivery window with a day's margin); older ones are pruned.
    pub deliveries_kept_for: Duration,
    /// While GitHub is down, how often `GET /rate_limit` is tried to see whether it's back (10 s).
    pub github_probe_every: Duration,
    /// How long a write waits for GitHub's answer (30 s): longer than a read, so a slow GitHub
    /// shows as "still sending…" in the tab rather than as a failure.
    pub github_write_timeout: Duration,
    /// The waits between tries of a relationship read-back that GitHub fails (about 10 minutes
    /// in all). Past the last, the accounts syncing the issue's repo are marked `needs_resync`
    /// for a sweep to repair.
    pub read_back_retries: Vec<Duration>,
    /// How sweeps and redelivery keep the mirrors in step when webhooks are lost.
    pub reconcile: ReconcileConfig,
    /// How often the control DB is backed up (an hour; see `backups.rs`).
    pub backup_every: Duration,
    /// How long a superseded build's assets stay on the volume (a day): open tabs, cached shells
    /// and pages restored from the back-forward cache still load the old build's chunks.
    pub assets_kept_for: Duration,
    /// How long the drain waits for the writes in flight, the jobs and the open requests before
    /// its WAL checkpoint (22 s), which gets 3 s more: 25 s in all, inside the 30 s stop grace
    /// period docs/deploy.md ("Stopping") asks for.
    pub drain_for: Duration,
    /// How often the accounts' check runs (a day, from startup): lapsed refresh tokens sign their
    /// accounts out, dead tokens and expired sessions are pruned, and accounts unused for
    /// `dormant_after` go dormant (see `accounts.rs`).
    pub accounts_check_every: Duration,
    /// How long an account goes unused before the accounts' check makes it dormant, deleting its
    /// mirror (30 days).
    pub dormant_after: Duration,
    /// How often an account's use moves its `last_active_at` (an hour): a request with it
    /// active, or its open stream, moves it once this long has passed since the last move.
    pub activity_every: Duration,
    /// The attachment route and the image proxy (`media/`).
    pub media: MediaConfig,
    /// `BEGHU_SCAN_STEPS=1`: every API answer reports its statements' full-scan steps, all
    /// told (`x-beghu-scan-steps`), and the log names the statements, for the perf harness. Off
    /// by default.
    pub scan_steps: bool,
}

/// The repo stores' schedules (`repo_store/`).
#[derive(Clone, Debug)]
pub struct RepoStoreConfig {
    /// The files: how many connections all of them have open at once, and how a migration waits.
    pub files: RepoStoresConfig,
    /// Whether PRs are read before anyone selects them: after an import, a push, a new base
    /// branch, and at startup and hourly for what the store is missing. Always, in a deploy;
    /// tests about something else leave it out, so only their own calls reach GitHub.
    pub read_ahead: bool,
    /// How many requests a minute reading ahead makes of one installation, after a burst of a sixth
    /// of them (`repo_store/pace.rs`): 600, two thirds of what GitHub allows it in all. `None` is
    /// as fast as they come, for tests and `BEGHU_DEV_UNPACED`.
    pub ahead_per_minute: Option<u32>,
    /// How many requests a second beghu makes of one repo's git (`repo_store/lane.rs`): 15, as
    /// GitHub recommends. `None` as above.
    pub git_per_second: Option<u32>,
    /// The waits between the attempts at reading a PR (1, 2, 4 and 8 s: five attempts). GitHub's
    /// `Retry-After` may make one longer.
    pub retry_waits: Vec<Duration>,
    /// While reading ahead waits for the quota, how often `/rate_limit` is asked (a minute).
    pub quota_check_every: Duration,
    /// How often each store is pruned, and what it's missing looked for (an hour).
    pub tend_every: Duration,
    /// How long a closed PR's rows stay after it closed, or was last selected (a day).
    pub closed_kept_for: Duration,
    /// How long a file stays that no PR needs any more (an hour).
    pub unused_for: Duration,
    /// How long a PR that was selected keeps all of its files since it last was (7 days).
    pub whole_for: Duration,
    /// What git's answers under way may hold in memory, all of them together (256 MB). One may have a
    /// 32nd of it, and more once that turned out too little, up to half (`repo_store/code.rs`, `ask`).
    pub git_memory: u64,
    /// The most commits a repo's history may have for beghu to keep it (a million).
    pub longest_history: usize,
    /// `BEGHU_REPO_STORE_MAX`: what all stores together may take, in bytes (5 GB).
    pub max_bytes: u64,
    /// The shortest wait between two times the stores are held against that (a minute).
    pub measure_every: Duration,
    /// How often git is asked something small to keep its connection (25 s: GitHub closes one that
    /// was silent for 30).
    pub warm_every: Duration,
    /// How often the unfinished checks of the PRs that are open are read (30 s).
    pub checks_every: Duration,
    /// How long what webhooks say of a repo's checks may settle before what they don't say is read,
    /// and the shortest wait between two such reads (5 s).
    pub checks_settle: Duration,
}

impl Default for RepoStoreConfig {
    fn default() -> Self {
        RepoStoreConfig {
            files: RepoStoresConfig::default(),
            read_ahead: true,
            ahead_per_minute: Some(600),
            git_per_second: Some(15),
            retry_waits: [1, 2, 4, 8].map(Duration::from_secs).to_vec(),
            quota_check_every: Duration::from_secs(60),
            tend_every: Duration::from_secs(60 * 60),
            closed_kept_for: Duration::from_secs(24 * 60 * 60),
            unused_for: Duration::from_secs(60 * 60),
            whole_for: Duration::from_secs(7 * 24 * 60 * 60),
            git_memory: 256 << 20,
            longest_history: 1_000_000,
            max_bytes: 5_000_000_000,
            measure_every: Duration::from_secs(60),
            warm_every: Duration::from_secs(25),
            checks_every: Duration::from_secs(30),
            checks_settle: Duration::from_secs(5),
        }
    }
}

/// How long an analysis run lives.
#[derive(Clone, Debug)]
pub struct RunLifetimes {
    /// A run nothing fetched from yet expires this long after its start (24 h).
    pub unused_for: Duration,
    /// An attached run expires after this long with no authenticated call (2 h).
    pub idle_for: Duration,
    /// A run expires this long after its start (the start call), however busy (7 days).
    pub lives_for: Duration,
    /// How long an ended run's row and token are kept, only to tell a call with its token why it
    /// ended (410), before the daily check prunes them (30 days).
    pub ended_kept_for: Duration,
    /// How often, at most, an attached run's calls tell the account's streams it was heard from
    /// (an `analysis` event), so the PR panel's "last heard" is true to within this (1 min).
    pub heard_every: Duration,
}

impl Default for RunLifetimes {
    fn default() -> Self {
        RunLifetimes {
            unused_for: Duration::from_secs(24 * 3600),
            idle_for: Duration::from_secs(2 * 3600),
            lives_for: Duration::from_secs(7 * 24 * 3600),
            ended_kept_for: Duration::from_secs(30 * 24 * 3600),
            heard_every: Duration::from_secs(60),
        }
    }
}

/// The beghu CLI's floor and sign-ins (spec #179).
#[derive(Clone, Debug)]
pub struct CliConfig {
    /// The oldest CLI this server answers: [`crate::MIN_CLI`]. Every call from an older one is
    /// `426`. A test raises it to drive the CLI's self-update.
    pub min_cli: crate::CliVersion,
    /// How often `beghu login` polls while it waits for its approval (5 s).
    pub poll_every: Duration,
    /// How long a `beghu login` waits for its approval (10 min).
    pub login_for: Duration,
    /// A CLI credential unused this long expires (90 days).
    pub unused_for: Duration,
    /// At most this many `beghu login`s wait for their approval at once (10,000), and
    /// ([`CliConfig::logins_per_client`]) from one client (20) when
    /// [`CliConfig::client_ip_header`] says who clients are: `cli::limits`.
    pub logins_at_once: usize,
    pub logins_per_client: usize,
    /// `BEGHU_CLIENT_IP_HEADER` (optional): the request header the edge overwrites with the
    /// address it was called from (`CF-Connecting-IP`, `Fly-Client-IP`, or `X-Forwarded-For`,
    /// whose last address counts), by which `beghu login`s are counted per client. Unset, they
    /// aren't, and no such header is read: docs/deploy.md, "The edge".
    pub client_ip_header: Option<axum::http::HeaderName>,
    /// A browser session that asks for this many codes that aren't a live login's (10) within
    /// [`CliConfig::wrong_codes_for`] (10 minutes) is refused more until the oldest is that old.
    pub wrong_codes: usize,
    pub wrong_codes_for: Duration,
}

impl Default for CliConfig {
    fn default() -> Self {
        CliConfig {
            min_cli: crate::CliVersion::parse(crate::MIN_CLI).expect("MIN_CLI is a semver"),
            poll_every: Duration::from_secs(5),
            login_for: Duration::from_secs(10 * 60),
            unused_for: Duration::from_secs(90 * 24 * 3600),
            logins_at_once: 10_000,
            logins_per_client: 20,
            client_ip_header: None,
            wrong_codes: 10,
            wrong_codes_for: Duration::from_secs(10 * 60),
        }
    }
}

/// Where an analysis run stops for a test ([`Config::analysis_pause`]).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RunPausePoint {
    /// An upload passed every check and holds its turn (one of the uploads at once), and is
    /// about to be stored if its run is still live.
    Store,
    /// A call found its run ended (expired, signed out, …) and is about to mark it so.
    End,
    /// Disconnect has marked the account (`needs_sign_in`, its analyses to delete) and is about
    /// to delete its mirror and its `analyses.db`.
    Disconnected,
    /// A sign-in has recorded the account and is about to store its tokens, which activates it.
    SignIn,
}

/// A test's pause: called at each [`RunPausePoint`], and the run goes on once its future does.
pub type RunPause = std::sync::Arc<
    dyn Fn(RunPausePoint) -> std::pin::Pin<Box<dyn std::future::Future<Output = ()> + Send>>
        + Send
        + Sync,
>;

/// The attachment route's and the image proxy's limits (spec, "Markdown and media"), and where
/// they may fetch from in dev.
#[derive(Clone, Debug)]
pub struct MediaConfig {
    /// `BEGHU_DEV_IMAGE_HOSTS`: loopback `ip:port`s, comma-separated, the image proxy and the
    /// probes may fetch from despite their address guard: Fake GitHub's image host, in dev and
    /// tests. Anything but a loopback address refuses startup, and so does setting it at all
    /// while `GITHUB_API_URL` isn't on this machine.
    pub dev_image_hosts: Vec<std::net::SocketAddr>,
    /// The image proxy's cap (10 MB): a larger image is refused, or cut there.
    pub image_max: u64,
    /// The attachment route's cap (100 MB).
    pub attachment_max: u64,
    /// How long an image proxy fetch may take in all (30 s). The attachment route has no total.
    pub image_total: Duration,
    /// How long either route waits to connect upstream (5 s).
    pub connect: Duration,
    /// How long either route waits for the upstream's first byte (10 s).
    pub first_byte: Duration,
    /// How long either route waits between chunks (15 s).
    pub idle: Duration,
    /// How many upstream fetches one browser session has at once, across both routes (6): more
    /// wait their turn.
    pub per_session: usize,
    /// How long a webhook's push waits for its images to be measured (300 ms): what lands later
    /// sends one more push.
    pub webhook_wait: Duration,
    /// How long a detail request waits for its images to be measured (100 ms), likewise.
    pub detail_wait: Duration,
}

impl Default for MediaConfig {
    fn default() -> Self {
        MediaConfig {
            dev_image_hosts: Vec::new(),
            image_max: 10 << 20,
            attachment_max: 100 << 20,
            image_total: Duration::from_secs(30),
            connect: Duration::from_secs(5),
            first_byte: Duration::from_secs(10),
            idle: Duration::from_secs(15),
            per_session: 6,
            webhook_wait: Duration::from_millis(300),
            detail_wait: Duration::from_millis(100),
        }
    }
}

/// The schedules of reconciliation (`reconcile.rs`): GitHub's own figures and the spec's.
#[derive(Clone, Debug)]
pub struct ReconcileConfig {
    /// How often the scheduler looks at what's due (15 s).
    pub tick: Duration,
    /// Each repo's `since` ETag probes of its issues and PRs, and of its comments (5 min).
    pub probe_every: Duration,
    /// Each repo's count check (with an id sweep on a mismatch) and its sub-issue order sweep
    /// (15 min).
    pub count_every: Duration,
    /// Each installation's full sweep with diff (nightly: once a day, at a time of day of its own
    /// that a hash of its id spreads over the day).
    pub full_every: Duration,
    /// At most this many full sweeps run at once, across installations (2): installations overdue
    /// at startup take turns.
    pub full_sweeps_at_once: usize,
    /// The redelivery job, after its run at startup (5 min).
    pub redeliver_every: Duration,
    /// How far before where the last check ended each check reads the delivery log again: a
    /// delivery can land in the log a little out of order (5 min).
    pub redeliver_overlap: Duration,
    /// At most this many redeliveries per run, and per installation: an installation with more
    /// unrecovered deliveries than this gets a full sweep instead, rather than a storm of
    /// redeliveries (200).
    pub redeliver_cap: usize,
    /// An installation whose oldest unrecovered delivery (or unchecked stretch) is older than
    /// this gets a full sweep instead of redeliveries (2.5 days: inside GitHub's 3-day window).
    pub outage_after: Duration,
    /// How long after an account is marked `needs_resync` its repair sweep runs (10 min): a
    /// burst of misses costs one sweep, and meanwhile the status slot offers Resync.
    pub repair_after: Duration,
    /// How often an account may ask for a Resync (an hour).
    pub resync_every: Duration,
    /// How long a repair waits before sweeping a repo whose full sweep failed again (10 min,
    /// doubling with each failure in a row, at most a day): a repo GitHub keeps refusing (a 404
    /// after a transfer, say) isn't swept every round.
    pub failure_backoff: Duration,
    /// A change a sweep finds that GitHub made more recently than this (by `updated_at`) may
    /// still have its webhook on the way, so repairing it doesn't count as a miss (a minute). A
    /// relationship carries no time: an edge a sweep adds or removes counts as a miss only if no
    /// delivery for it lands within this after the sweep wrote it. A sub-issue reorder never
    /// does: GitHub sends no webhook for it.
    pub webhook_grace: Duration,
    /// How often the events-feed poller reads the feed of each repo an account with a live
    /// stream syncs (about 2 s).
    pub feed_every: Duration,
}

impl Default for ReconcileConfig {
    fn default() -> Self {
        let min = |m: u64| Duration::from_secs(m * 60);
        ReconcileConfig {
            tick: Duration::from_secs(15),
            probe_every: min(5),
            count_every: min(15),
            full_every: min(24 * 60),
            full_sweeps_at_once: 2,
            redeliver_every: min(5),
            redeliver_overlap: min(5),
            redeliver_cap: 200,
            outage_after: min(60 * 60),
            repair_after: min(10),
            resync_every: min(60),
            failure_backoff: min(10),
            webhook_grace: min(1),
            feed_every: Duration::from_secs(2),
        }
    }
}

/// [`Config::read_back_retries`]: doubling from a second, then every minute, 15 tries in all.
pub fn default_read_back_retries() -> Vec<Duration> {
    [1, 2, 4, 8, 16, 32, 60, 60, 60, 60, 60, 60, 60, 60, 60]
        .into_iter()
        .map(Duration::from_secs)
        .collect()
}

/// [`Config::backup_every`]: an hour.
pub fn default_backup_every() -> Duration {
    Duration::from_secs(60 * 60)
}

/// [`Config::drain_for`]: 22 s.
pub fn default_drain_for() -> Duration {
    Duration::from_secs(22)
}

/// [`Config::accounts_check_every`]: a day.
pub fn default_accounts_check_every() -> Duration {
    Duration::from_secs(24 * 60 * 60)
}

/// [`Config::dormant_after`]: 30 days.
pub fn default_dormant_after() -> Duration {
    Duration::from_secs(30 * 24 * 60 * 60)
}

/// [`Config::activity_every`]: an hour.
pub fn default_activity_every() -> Duration {
    Duration::from_secs(60 * 60)
}

/// [`Config::assets_kept_for`]: a day.
pub fn default_assets_kept_for() -> Duration {
    Duration::from_secs(24 * 60 * 60)
}

pub struct GitHubConfig {
    /// `GITHUB_API_URL` (default `https://api.github.com`).
    pub api_url: String,
    /// `GITHUB_WEB_URL` (default `https://github.com`): the OAuth pages.
    pub web_url: String,
    /// `GITHUB_GIT_URL` (default `GITHUB_WEB_URL`): where a repo's git is read, over HTTP/2. Fake
    /// GitHub has a listener of its own for it.
    pub git_url: String,
    /// `GITHUB_CLIENT_ID`.
    pub client_id: String,
    /// `GITHUB_CLIENT_SECRET`.
    pub client_secret: String,
    /// `GITHUB_APP_ID`: the App's id, the `iss` of the JWTs it signs.
    pub app_id: String,
    /// `GITHUB_APP_PRIVATE_KEY`: the App's private key (PEM, as GitHub hands it out: PKCS#1, or
    /// PKCS#8), which signs those JWTs. The App trades them for installation tokens: the import,
    /// sweeps and webhook follow-up fetches use those.
    pub app_key: String,
    /// `GITHUB_APP_SLUG` (optional): the App's URL name (`github.com/apps/<slug>`). Where
    /// installing starts when GitHub can't be asked (`GET /app` failing).
    pub app_slug: Option<String>,
    /// `GITHUB_ATTACHMENTS_URL` (default `https://private-user-images.githubusercontent.com`):
    /// where the attachment URLs GitHub mints point. The attachment route fetches nothing else.
    pub attachments_url: String,
    /// `BEGHU_DEV_WRITABLE_REPOS` (optional): `owner/name`s, comma-separated, the only repos
    /// beghu writes to; every other write is refused before it reaches GitHub. Dev mode against
    /// real GitHub (`./dev-ctl start --github`) sets it to `AdvanGrid/beghu-sandbox`, so a
    /// developer reads real repos but writes only to the sandbox. Unset, every repo is writable.
    pub writable_repos: Option<Vec<String>>,
}

impl Config {
    pub fn from_env() -> Result<Config, String> {
        let key = secret("BEGHU_TOKEN_KEY")?;
        let token_key = base64::engine::general_purpose::STANDARD
            .decode(key.trim())
            .ok()
            .filter(|k| k.len() >= 32)
            .ok_or("BEGHU_TOKEN_KEY must be at least 32 bytes, base64-encoded")?;
        let public_url = public_origin(&required("BEGHU_PUBLIC_URL")?)?;
        // A key in an env var often has its newlines escaped.
        let app_key = secret("GITHUB_APP_PRIVATE_KEY")?.replace("\\n", "\n");
        let api_url = optional("GITHUB_API_URL", "https://api.github.com");
        let web_url = optional("GITHUB_WEB_URL", "https://github.com");
        let dev_image_hosts = dev_image_hosts(&api_url)?;
        let ahead_per_minute = ahead_per_minute(&api_url)?;
        if crate::installations::is_dev_key(&crate::installations::parse_key(&app_key)?)
            && !is_loopback(&api_url)
        {
            return Err(format!(
                "GITHUB_APP_PRIVATE_KEY is Fake GitHub's dev App key, which is public: it signs only for a Fake GitHub on this machine, and GITHUB_API_URL is {api_url}"
            ));
        }
        Ok(Config {
            build_id: build_id()?,
            public_url,
            data_dir: PathBuf::from(required("BEGHU_DATA_DIR")?),
            token_key,
            github: GitHubConfig {
                api_url,
                git_url: optional("GITHUB_GIT_URL", &web_url),
                web_url,
                client_id: required("GITHUB_CLIENT_ID")?,
                client_secret: secret("GITHUB_CLIENT_SECRET")?,
                app_id: app_id()?,
                app_key,
                app_slug: std::env::var("GITHUB_APP_SLUG")
                    .ok()
                    .map(|s| s.trim().to_owned())
                    .filter(|s| !s.is_empty()),
                attachments_url: optional(
                    "GITHUB_ATTACHMENTS_URL",
                    "https://private-user-images.githubusercontent.com",
                ),
                writable_repos: writable_repos()?,
            },
            web_dir: std::env::var("BEGHU_WEB_DIR").ok().map(PathBuf::from),
            mirrors: MirrorsConfig::from_env()?,
            repo_store: RepoStoreConfig {
                ahead_per_minute,
                git_per_second: ahead_per_minute.and(RepoStoreConfig::default().git_per_second),
                max_bytes: repo_store_max()?,
                ..RepoStoreConfig::default()
            },
            analysis_tools: std::env::var("BEGHU_ANALYSIS_DIR").ok().map(PathBuf::from),
            analysis_chain: &analysis::CHAIN,
            runs: RunLifetimes::default(),
            cli_dir: std::env::var("BEGHU_CLI_DIR").ok().map(PathBuf::from),
            cli: CliConfig {
                client_ip_header: client_ip_header()?,
                ..CliConfig::default()
            },
            analysis_pause: None,
            repo_refresh_every: Duration::from_secs(15 * 60),
            roles_retry_after_failure: Duration::from_secs(60),
            setup_reread_after: Duration::from_secs(60),
            assignees_recheck_after: Duration::from_secs(60),
            import_retry_after: Duration::from_secs(60),
            import_give_up_after: Duration::from_secs(5 * 60),
            webhook_secret: secret("GITHUB_WEBHOOK_SECRET")?,
            stream_heartbeat: Duration::from_secs(15),
            deliveries_kept_for: Duration::from_secs(4 * 24 * 60 * 60),
            github_probe_every: Duration::from_secs(10),
            github_write_timeout: Duration::from_secs(30),
            read_back_retries: default_read_back_retries(),
            reconcile: ReconcileConfig::default(),
            backup_every: default_backup_every(),
            assets_kept_for: default_assets_kept_for(),
            drain_for: default_drain_for(),
            accounts_check_every: default_accounts_check_every(),
            dormant_after: default_dormant_after(),
            activity_every: default_activity_every(),
            media: MediaConfig {
                dev_image_hosts,
                ..MediaConfig::default()
            },
            scan_steps: flag("BEGHU_SCAN_STEPS")?,
        })
    }

    // `./dev-ctl reset --all` deletes `control.db` (with its `-wal` and `-shm`) and `backups/`
    // under BEGHU_DATA_DIR, and `reset` replaces `mirrors/` and deletes `analyses/`: keep these
    // names in step with tools/dev-ctl/src/main.ts.

    pub fn control_db(&self) -> PathBuf {
        self.data_dir.join("control.db")
    }

    /// Where the control DB's `VACUUM INTO` backups go: the hourly ones and the one taken
    /// before a migration.
    pub fn backups(&self) -> PathBuf {
        self.data_dir.join("backups")
    }

    pub fn mirrors_dir(&self) -> PathBuf {
        self.data_dir.join("mirrors")
    }

    /// The repo stores, as `repos/<repo id>.db`. `./dev-ctl` names it too (`REPO_STORES`).
    pub fn repos_dir(&self) -> PathBuf {
        self.data_dir.join("repos")
    }

    /// Each account's `analyses.db`, as `analyses/<github user id>.db`: beside the mirrors, not
    /// among them. An account has no directory of its own (its mirror is `mirrors/<id>.db`), and
    /// `mirrors/` holds only disposable files, which `./dev-ctl reset` replaces wholesale and
    /// startup deletes by account status; an analysis can't be had from GitHub again, so it
    /// keeps out of their way.
    pub fn analyses_dir(&self) -> PathBuf {
        self.data_dir.join("analyses")
    }
}

/// `BEGHU_CLIENT_IP_HEADER`: a header's name, or none when it's unset or empty.
fn client_ip_header() -> Result<Option<axum::http::HeaderName>, String> {
    let raw = std::env::var("BEGHU_CLIENT_IP_HEADER").unwrap_or_default();
    let raw = raw.trim();
    if raw.is_empty() {
        return Ok(None);
    }
    axum::http::HeaderName::from_bytes(raw.as_bytes())
        .map(Some)
        .map_err(|_| format!("BEGHU_CLIENT_IP_HEADER must be a header's name, got {raw:?}"))
}

/// `BEGHU_BUILD_ID` (default `dev`): it names the build's asset record on the volume
/// (`builds/<id>.json`) and goes out in a header, so only letters, digits, `.`, `_` and `-`.
fn build_id() -> Result<String, String> {
    let id = optional("BEGHU_BUILD_ID", "dev");
    let ok = id.len() <= 64
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'));
    match ok {
        true => Ok(id),
        false => Err(format!(
            "BEGHU_BUILD_ID must be up to 64 letters, digits, '.', '_' or '-' (the git SHA), got {id:?}"
        )),
    }
}

fn app_id() -> Result<String, String> {
    let id = required("GITHUB_APP_ID")?.trim().to_owned();
    match id.parse::<u64>() {
        Ok(_) => Ok(id),
        Err(_) => Err(format!(
            "GITHUB_APP_ID must be the App's numeric id, got {id:?}"
        )),
    }
}

/// `url`'s origin as browsers serialise it: `https://beghu.example`, with no default port, path
/// or trailing slash, in lower case.
fn public_origin(url: &str) -> Result<String, String> {
    let bad = || format!("BEGHU_PUBLIC_URL must be an http(s) URL, got {url:?}");
    let parsed = reqwest::Url::parse(url.trim()).map_err(|_| bad())?;
    if !matches!(parsed.scheme(), "http" | "https") || parsed.host_str().is_none() {
        return Err(bad());
    }
    Ok(parsed.origin().ascii_serialization())
}

/// Whether `api_url` is on this machine (`localhost` or a loopback address), where Fake GitHub
/// runs in dev and tests: the only place the committed dev App key may sign for.
fn is_loopback(api_url: &str) -> bool {
    let rest = api_url.split_once("://").map_or(api_url, |(_, rest)| rest);
    let authority = rest.split('/').next().unwrap_or_default();
    let host = match authority.strip_prefix('[') {
        // `[::1]:3100`
        Some(v6) => v6.split(']').next().unwrap_or_default(),
        None => authority.split(':').next().unwrap_or_default(),
    };
    host.eq_ignore_ascii_case("localhost")
        || host
            .parse::<std::net::IpAddr>()
            .is_ok_and(|ip| ip.is_loopback())
}

/// `BEGHU_DEV_IMAGE_HOSTS`: loopback `ip:port`s only, and only against a Fake GitHub on this
/// machine (`api_url` loopback, as for the dev App key), so no deployment can open the image
/// proxy's guard to the network it runs in.
fn dev_image_hosts(api_url: &str) -> Result<Vec<std::net::SocketAddr>, String> {
    let raw = std::env::var("BEGHU_DEV_IMAGE_HOSTS").unwrap_or_default();
    if !raw.trim().is_empty() && !is_loopback(api_url) {
        return Err(format!(
            "BEGHU_DEV_IMAGE_HOSTS is for dev against a Fake GitHub on this machine, and GITHUB_API_URL is {api_url}"
        ));
    }
    raw.split(',')
        .map(str::trim)
        .filter(|h| !h.is_empty())
        .map(|h| match h.parse::<std::net::SocketAddr>() {
            Ok(a) if a.ip().is_loopback() => Ok(a),
            _ => Err(format!(
                "BEGHU_DEV_IMAGE_HOSTS takes loopback ip:port pairs (Fake GitHub's), got {h:?}"
            )),
        })
        .collect()
}

/// `BEGHU_DEV_UNPACED=1`: PRs are read ahead as fast as a Fake GitHub on this machine answers, for
/// making the dev stack's pristine repo stores.
fn ahead_per_minute(api_url: &str) -> Result<Option<u32>, String> {
    match flag("BEGHU_DEV_UNPACED")? {
        true if is_loopback(api_url) => Ok(None),
        true => Err(format!(
            "BEGHU_DEV_UNPACED is for dev against a Fake GitHub on this machine, and GITHUB_API_URL is {api_url}"
        )),
        false => Ok(RepoStoreConfig::default().ahead_per_minute),
    }
}

/// `BEGHU_REPO_STORE_MAX`: bytes, or a number with `MB` or `GB` after it.
fn repo_store_max() -> Result<u64, String> {
    let raw = optional("BEGHU_REPO_STORE_MAX", "5 GB");
    let split = raw.find(|c: char| !c.is_ascii_digit()).unwrap_or(raw.len());
    let (number, unit) = raw.split_at(split);
    let unit = match unit.trim().to_ascii_uppercase().as_str() {
        "" => Some(1),
        "MB" => Some(1_000_000),
        "GB" => Some(1_000_000_000),
        _ => None,
    };
    let bytes = number.parse::<u64>().ok().zip(unit);
    bytes
        .and_then(|(n, unit)| n.checked_mul(unit))
        .ok_or_else(|| {
            format!("BEGHU_REPO_STORE_MAX is a size such as 5 GB or 800 MB, not {raw:?}")
        })
}

/// `BEGHU_DEV_WRITABLE_REPOS`: `owner/name`s, kept in lower case (GitHub's names aren't case
/// sensitive). Unset or blank: none named, every repo writable.
fn writable_repos() -> Result<Option<Vec<String>>, String> {
    let raw = std::env::var("BEGHU_DEV_WRITABLE_REPOS").unwrap_or_default();
    if raw.trim().is_empty() {
        return Ok(None);
    }
    raw.split(',')
        .map(str::trim)
        .filter(|r| !r.is_empty())
        .map(|r| match r.split_once('/') {
            Some((o, n)) if !o.is_empty() && !n.is_empty() && !n.contains('/') => {
                Ok(r.to_ascii_lowercase())
            }
            _ => Err(format!(
                "BEGHU_DEV_WRITABLE_REPOS takes owner/name repos, comma-separated, got {r:?}"
            )),
        })
        .collect::<Result<Vec<_>, _>>()
        .map(Some)
}

fn required(name: &str) -> Result<String, String> {
    match std::env::var(name) {
        Ok(v) if !v.trim().is_empty() => Ok(v),
        _ => Err(format!("{name} is required")),
    }
}

/// An on/off switch: unset, empty or `0` is off, `1` is on; anything else refuses startup.
fn flag(name: &str) -> Result<bool, String> {
    match std::env::var(name).as_deref().map(str::trim) {
        Err(_) | Ok("") | Ok("0") => Ok(false),
        Ok("1") => Ok(true),
        Ok(v) => Err(format!("{name} must be 1 or 0, got {v:?}")),
    }
}

fn optional(name: &str, default: &str) -> String {
    std::env::var(name)
        .ok()
        .filter(|v| !v.trim().is_empty())
        .unwrap_or_else(|| default.into())
        .trim_end_matches('/')
        .to_owned()
}

/// `NAME`, or the contents of the file `NAME_FILE` names, trimmed. Empty either way is refused:
/// an empty key signs nothing (an empty HMAC key makes every webhook forgeable).
fn secret(name: &str) -> Result<String, String> {
    let Ok(path) = std::env::var(format!("{name}_FILE")) else {
        return required(name).map(|s| s.trim().to_owned());
    };
    let s = std::fs::read_to_string(&path)
        .map_err(|e| format!("{name}_FILE: can't read {path}: {e}"))?;
    match s.trim() {
        "" => Err(format!("{name}_FILE: {path} is empty")),
        s => Ok(s.to_owned()),
    }
}

#[cfg(test)]
mod tests {
    use super::public_origin;

    #[test]
    fn the_public_url_is_kept_as_the_origin_browsers_send() {
        for (given, origin) in [
            ("https://beghu.example", "https://beghu.example"),
            ("HTTPS://Beghu.Example:443/", "https://beghu.example"),
            ("http://localhost:80/app/", "http://localhost"),
            ("http://LOCALHOST:5173", "http://localhost:5173"),
            (
                "https://beghu.example:8443/x?y#z",
                "https://beghu.example:8443",
            ),
        ] {
            assert_eq!(public_origin(given).as_deref(), Ok(origin), "{given}");
        }
        for bad in ["beghu.example", "ftp://beghu.example", "https://"] {
            assert!(public_origin(bad).is_err(), "{bad}");
        }
    }
}
