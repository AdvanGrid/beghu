//! The code behind the fake's PRs: a bare repo for each one a push touched, beside the truth
//! (`truth.db`'s are in `truth.git/`), which borrows everything else from the fixture's
//! (`fixture::code`). A repo nobody pushed to since the copy is the fixture's own. Copying the
//! fixture again deletes them all.

use fixture::code;
use fixture::git::{Repo, Result};
use std::path::{Path, PathBuf};

#[derive(Clone)]
pub(crate) struct Code {
    fixture: PathBuf,
    own: PathBuf,
}

impl Code {
    /// The code of the truth at `db`, copied from the fixture mirror at `fixture`.
    pub fn new(fixture: &Path, db: &Path) -> Code {
        Code {
            fixture: code::dir(fixture),
            own: db.with_extension("git"),
        }
    }

    /// Every fixture PR's code, for the seed. The repos of the truth before it go.
    pub fn pristine(&self) -> std::io::Result<code::Pulls> {
        match std::fs::remove_dir_all(&self.own) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e),
            _ => {}
        }
        code::pulls(&self.fixture)
    }

    /// The repo as it is now, to read: `None` where the fixture has no code.
    pub fn current(&self, owner: &str, name: &str) -> Option<Repo> {
        let own = self.own.join(owner).join(format!("{name}.git"));
        let held = [own, code::repo(&self.fixture, owner, name).dir().to_owned()];
        let held = held.iter().find(|dir| dir.join("packed-refs").exists());
        held.map(|dir| Repo::at(dir))
    }

    /// The repo to push to, made on its first push.
    pub fn repo(&self, owner: &str, name: &str) -> Result<Repo> {
        let from = code::repo(&self.fixture, owner, name);
        let dir = self.own.join(owner).join(format!("{name}.git"));
        if dir.join("packed-refs").exists() {
            return Ok(Repo::at(&dir));
        }
        let made = Repo::create(&dir, &[from.objects()])?;
        // The refs last: they say the repo is whole.
        std::fs::copy(from.dir().join("packed-refs"), dir.join("packed-refs"))
            .map_err(|e| format!("{owner}/{name} has no code in the fixture: {e}"))?;
        Ok(made)
    }
}
