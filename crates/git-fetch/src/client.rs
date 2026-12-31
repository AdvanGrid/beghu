//! What's asked, over HTTP: `POST <repo>.git/git-upload-pack` with a command (gitprotocol-v2(5)).
//! GitHub answers one with no `info/refs` before it, so there's a round trip less. That one is only
//! for keeping the connection.

use crate::answer::{Answer, RECEIVED, Ref, Refs};
use crate::{Error, Limits, Object, Oid};
use base64::Engine as _;
use bytes::Bytes;
use futures_util::StreamExt as _;
use reqwest::header::{AUTHORIZATION, CONTENT_TYPE, HeaderValue, RETRY_AFTER};
use reqwest::{RequestBuilder, Response, StatusCode};
use std::time::Duration;

/// The most a list of branches may take: it's kept whole, and only named ones are asked for.
const REFS_MAX: u64 = 16 << 20;

/// Who's asking. Its token shows in no message and no `Debug`.
#[derive(Clone)]
pub struct Token(HeaderValue);

impl Token {
    /// An installation's token, as git sends one.
    pub fn installation(token: &str) -> Token {
        let basic =
            base64::engine::general_purpose::STANDARD.encode(format!("x-access-token:{token}"));
        let mut value =
            HeaderValue::from_str(&format!("Basic {basic}")).expect("base64 is a header");
        value.set_sensitive(true);
        Token(value)
    }
}

/// What a fetch leaves out of the pack.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Filter {
    /// Trees and blobs: a history.
    Trees,
    /// Blobs: a commit's trees.
    Blobs,
}

/// What to fetch.
#[derive(Clone, Debug, Default)]
pub struct Fetch {
    pub wants: Vec<Oid>,
    /// Commits held already, with all before them: none of that is sent.
    pub haves: Vec<Oid>,
    pub filter: Option<Filter>,
    /// How many commits deep, the wanted ones the first: their whole history without.
    pub depth: Option<u32>,
}

impl Fetch {
    /// The commits `wants` can reach and `haves` can't.
    pub fn history(wants: Vec<Oid>, haves: Vec<Oid>) -> Fetch {
        Fetch {
            wants,
            haves,
            filter: Some(Filter::Trees),
            depth: None,
        }
    }

    /// No more than `depth` commits deep. Of those at the end the parents don't come: a history too
    /// long for one answer goes on with them as its next `wants`.
    pub fn deep(self, depth: u32) -> Fetch {
        Fetch {
            depth: Some(depth),
            ..self
        }
    }

    /// Each of `commits` with its trees.
    pub fn trees(commits: Vec<Oid>) -> Fetch {
        Fetch {
            wants: commits,
            filter: Some(Filter::Blobs),
            depth: Some(1),
            ..Fetch::default()
        }
    }

    pub fn blobs(wants: Vec<Oid>) -> Fetch {
        Fetch {
            wants,
            ..Fetch::default()
        }
    }

    fn body(&self) -> Vec<u8> {
        let mut args = vec!["no-progress".to_owned(), "ofs-delta".to_owned()];
        args.extend(self.depth.map(|n| format!("deepen {n}")));
        match self.filter {
            Some(Filter::Trees) => args.push("filter tree:0".to_owned()),
            Some(Filter::Blobs) => args.push("filter blob:none".to_owned()),
            None => {}
        }
        args.extend(self.wants.iter().map(|id| format!("want {id}")));
        args.extend(self.haves.iter().map(|id| format!("have {id}")));
        args.push("done".to_owned());
        command("fetch", &args)
    }
}

/// A command and its arguments, as packet lines.
fn command(name: &str, args: &[String]) -> Vec<u8> {
    let mut out = Vec::new();
    let mut line = |text: &str| {
        out.extend_from_slice(format!("{:04x}{text}\n", text.len() + 5).as_bytes());
    };
    line(&format!("command={name}"));
    line(concat!("agent=beghu/", env!("CARGO_PKG_VERSION")));
    line("object-format=sha1");
    out.extend_from_slice(b"0001");
    for arg in args {
        out.extend_from_slice(format!("{:04x}{arg}\n", arg.len() + 5).as_bytes());
    }
    out.extend_from_slice(b"0000");
    out
}

/// A git host.
pub struct Git {
    http: reqwest::Client,
    url: String,
    limits: Limits,
}

impl Git {
    /// The host at `url` (`https://github.com`). Over plain `http`, a stand-in's, it speaks HTTP/2
    /// from the first byte: there's no TLS to agree on it.
    pub fn new(url: &str, limits: Limits) -> Result<Git, Error> {
        let mut http = reqwest::Client::builder()
            .user_agent("beghu")
            // A renamed repo's: its new name comes with the repo's own read.
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(10))
            .timeout(limits.time)
            .read_timeout(limits.silence);
        http = match url.starts_with("https://") {
            true => http.https_only(true),
            false => http.http2_prior_knowledge(),
        };
        Ok(Git {
            http: http.build().map_err(http_error)?,
            url: url.trim_end_matches('/').to_owned(),
            limits,
        })
    }

    /// The same host over the same connection, with other limits on what an answer holds (its times
    /// stay).
    pub fn within(&self, limits: Limits) -> Git {
        Git {
            http: self.http.clone(),
            url: self.url.clone(),
            limits,
        }
    }

    async fn send(&self, req: RequestBuilder, token: &Token) -> Result<Response, Error> {
        let req = req
            .header(AUTHORIZATION, token.0.clone())
            .header("git-protocol", "version=2");
        let res = req.send().await.map_err(http_error)?;
        let status = res.status();
        if status.is_success() {
            return Ok(res);
        }
        let wait = res
            .headers()
            .get(RETRY_AFTER)
            .and_then(|v| v.to_str().ok()?.parse().ok())
            .map(Duration::from_secs);
        Err(match status {
            StatusCode::TOO_MANY_REQUESTS => Error::Limited(wait),
            StatusCode::FORBIDDEN | StatusCode::SERVICE_UNAVAILABLE if wait.is_some() => {
                Error::Limited(wait)
            }
            StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN | StatusCode::NOT_FOUND => {
                Error::NoAccess
            }
            s => Error::Status(s.as_u16()),
        })
    }

    async fn ask(&self, repo: &str, token: &Token, body: Vec<u8>) -> Result<Response, Error> {
        let req = self
            .http
            .post(format!("{}/{repo}.git/git-upload-pack", self.url))
            .header(CONTENT_TYPE, "application/x-git-upload-pack-request")
            .body(body);
        self.send(req, token).await
    }

    /// Fetches from `repo` (`owner/name`) with `token`, handing each object over as it's whole.
    /// They may come in any order, and more than were wanted.
    pub async fn fetch(
        &self,
        repo: &str,
        token: &Token,
        fetch: &Fetch,
        mut sink: impl FnMut(Object) + Send,
    ) -> Result<(), Error> {
        let res = self.ask(repo, token, fetch.body()).await?;
        let mut answer = Answer::new(self.limits.clone());
        let mut bytes = res.bytes_stream();
        while let Some(chunk) = bytes.next().await {
            let chunk: Bytes = chunk.map_err(http_error)?;
            answer.push(&chunk, &mut sink)?;
        }
        answer.finish()
    }

    /// The refs whose names begin with one of `prefixes`, and the commit each is at.
    pub async fn refs(
        &self,
        repo: &str,
        token: &Token,
        prefixes: &[String],
    ) -> Result<Vec<Ref>, Error> {
        let mut args = vec!["symrefs".to_owned()];
        args.extend(prefixes.iter().map(|p| format!("ref-prefix {p}")));
        let res = self.ask(repo, token, command("ls-refs", &args)).await?;
        let mut refs = Refs::new(self.limits.received.min(REFS_MAX));
        let mut bytes = res.bytes_stream();
        while let Some(chunk) = bytes.next().await {
            refs.push(&chunk.map_err(http_error)?)?;
        }
        refs.finish()
    }

    /// The smallest question there is, to keep the connection open: GitHub closes one that has
    /// been idle for 30 seconds.
    pub async fn warm(&self, repo: &str, token: &Token) -> Result<(), Error> {
        let url = format!("{}/{repo}.git/info/refs?service=git-upload-pack", self.url);
        let mut bytes = self.send(self.http.get(url), token).await?.bytes_stream();
        let mut left = self.limits.received;
        while let Some(chunk) = bytes.next().await {
            let came = chunk.map_err(http_error)?.len() as u64;
            left = left.checked_sub(came).ok_or(RECEIVED)?;
        }
        Ok(())
    }
}

/// What reqwest said, without the address.
fn http_error(e: reqwest::Error) -> Error {
    let e = e.without_url();
    let mut why = e.to_string();
    let mut cause: Option<&dyn std::error::Error> = std::error::Error::source(&e);
    while let Some(c) = cause {
        let said = c.to_string();
        // h2's words for a stream the server never began (RFC 9113, 8.7).
        if said.contains("refused stream") || said.contains("REFUSED_STREAM") {
            return Error::Refused;
        }
        if !why.contains(&said) {
            why = format!("{why}: {said}");
        }
        cause = c.source();
    }
    Error::Http(why)
}
