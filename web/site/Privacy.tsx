// `/privacy`: what beghu keeps, why, and for how long. Each statement here describes what the
// server does: change it with the code it describes.
import * as stylex from "@stylexjs/stylex";
import { CONTACT, UPDATED } from "./about";
import { page } from "./Layout";

export function Privacy() {
  return (
    <article {...stylex.attrs(page.prose)}>
      <h1 {...stylex.attrs(page.h1)}>Privacy policy</h1>
      <p {...stylex.attrs(page.muted)}>Last updated {UPDATED}</p>
      <p>
        beghu is a frontend for GitHub issues. To be fast it keeps a copy of the GitHub data you
        ask it to sync. This page says what it keeps, why, and when it's deleted.
      </p>

      <h2 {...stylex.attrs(page.h2)}>What beghu keeps</h2>
      <ul>
        <li>
          <strong>Your GitHub account</strong>: its id and login, the repos you chose to sync, and
          your preferences in beghu (such as key bindings).
        </li>
        <li>
          <strong>GitHub tokens</strong>: the access and refresh tokens GitHub issues when you
          sign in, encrypted. beghu uses them to make the changes you make in beghu, and to see
          which repos you can reach.
        </li>
        <li>
          <strong>A copy of your synced repos' issues</strong>: issues, pull requests, comments,
          labels, milestones, assignees and the relationships between issues, as GitHub has them,
          along with the names and avatars of the people involved. This copy is disposable and
          can always be rebuilt from GitHub.
        </li>
        <li>
          <strong>What your synced repos' open pull requests change</strong>: the names of the
          files, how many lines each adds and removes, the commits, with their messages and
          authors, and the checks that ran on them: each one's name, its result, when it started
          and ended, the line it gives about its result, and a link to its page. beghu never reads
          a check's logs. It keeps one copy of all this per repo, and shows it only to people who can read the
          repo on GitHub.
        </li>
        <li>
          <strong>Code from open pull requests</strong>: the files each open pull request in your
          synced repos changes, as they are before and after it, and the repo's commit history
          without the contents of its files. beghu reads it only where the repo's owner gave it
          the Contents permission. It's kept compressed, once per repo for everyone who syncs that
          repo, and shown only to people who can read the repo on GitHub.
        </li>
        <li>
          <strong>Your browser session</strong>: which GitHub accounts are signed in on a browser.
          beghu stores only a hash of the session's id.
        </li>
        <li>
          <strong>CLI sign-ins</strong>: for each machine the beghu CLI signed in, its name, when
          it signed in and was last used, and a hash of its credential, never the credential
          itself.
        </li>
      </ul>

      <h2 {...stylex.attrs(page.h2)}>What beghu asks GitHub for</h2>
      <p>
        The owner of each account beghu is installed on approves these. <strong>beghu never pushes
        code.</strong>
      </p>
      <ul>
        <li>
          <strong>Issues</strong> and <strong>Pull requests</strong> (read and write): to show them,
          and to make the changes you make in beghu.
        </li>
        <li>
          <strong>Contents</strong> (read and write): reading it brings the code and history above.
          Writing is there only to merge a pull request, to update its branch, and to delete a
          merged branch, each only when someone asks.
        </li>
        <li>
          <strong>Checks</strong>, <strong>Commit statuses</strong> and <strong>Merge queues</strong>{" "}
          (read): to say whether a pull request's checks pass and where it is in a merge queue.
        </li>
        <li>
          <strong>Actions</strong> (read and write): to say which checks are running, and to run
          failed ones again when someone asks.
        </li>
        <li>
          <strong>Metadata</strong> (read): which repos there are, and who can do what in them.
          GitHub gives it to every app.
        </li>
      </ul>

      <h2 {...stylex.attrs(page.h2)}>What beghu doesn't do</h2>
      <ul>
        <li>No analytics, no tracking, no ads, and no third-party scripts.</li>
        <li>Your data is never sold or shared for marketing.</li>
        <li>
          Images in issues and comments load through beghu, so the sites hosting them don't see
          your browser.
        </li>
      </ul>

      <h2 {...stylex.attrs(page.h2)}>Cookies</h2>
      <p>
        beghu sets only the cookies it needs to keep you signed in. Your theme choice stays in
        your browser's local storage and is never sent to beghu.
      </p>

      <h2 {...stylex.attrs(page.h2)}>How long it's kept</h2>
      <ul>
        <li>
          The copy of an account's issues is deleted after 30 days without use, when the account
          loses access on GitHub, or when you disconnect it. Using beghu again rebuilds it from
          GitHub.
        </li>
        <li>
          A pull request's files, commits and checks are deleted a day after it closes, and a repo's
          altogether once nobody who used beghu in the last 30 days syncs it.
        </li>
        <li>
          The code of a pull request is deleted a day after it closes, and a file that a push
          replaced an hour after the push. A closed pull request someone opens again is read again,
          and deleted a day after it was last opened. Pieces of files deleted this way can stay in
          the unused space of beghu's database until something else is written over them. Nothing
          reads them.
        </li>
        <li>
          All of a repo's code and history is deleted, so that nothing of it stays in beghu's files,
          when the repo's owner uninstalls or suspends beghu or takes the repo out of the
          installation, and once nobody who used beghu in the last 30 days syncs it. If only the
          Contents permission is taken back, that happens as soon as beghu learns of it: the first
          time GitHub refuses it the code, and within a day at the latest. Deleting it all can wait
          for something that's still reading it, and then goes on within the hour, or when beghu
          next starts. The lists of its open pull
          requests' files and commits stay then, because GitHub gives those without that permission.
        </li>
        <li>
          Disconnecting an account (from the account menu) also revokes beghu's access on GitHub
          and deletes its tokens, preferences and CLI sign-ins.
        </li>
        <li>
          A CLI sign-in is deleted after 90 days without use, when you revoke it or sign the CLI
          out, and with the account's copy after 30 days without use.
        </li>
        <li>
          beghu backs up its account records, never the copy of your issues or code, and keeps the
          backups for up to a week.
        </li>
      </ul>

      <h2 {...stylex.attrs(page.h2)}>Who sees it</h2>
      <p>
        Your data goes only to GitHub, which beghu reads from and writes to on your behalf, and
        to the provider that hosts beghu's server. GitHub's own{" "}
        <a href="https://docs.github.com/site-policy/privacy-policies/github-general-privacy-statement" {...stylex.attrs(page.link)}>
          privacy statement
        </a>{" "}
        covers what GitHub does with it.
      </p>

      <h2 {...stylex.attrs(page.h2)}>Contact</h2>
      <p>
        Questions, or a request to see or delete your data:{" "}
        <a href={`mailto:${CONTACT}`} {...stylex.attrs(page.link)}>
          {CONTACT}
        </a>
        .
      </p>
    </article>
  );
}
