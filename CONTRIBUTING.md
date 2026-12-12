# Contributing to Session Tape

## Find a task

Choose an open, unassigned task that fits your interests. The **good first issue** label marks a small starting point. **flow:ready** means the task can start with its current prerequisites. Larger issues show the intended outcome and link their sub-issues. [First contributions](https://github.com/ZebrowskiM/Session-Tape/issues/84) · [Ready contributor tasks](https://github.com/ZebrowskiM/Session-Tape/issues?q=is%3Aissue%20is%3Aopen%20label%3A%22contributor%20task%22%20label%3A%22flow%3Aready%22%20no%3Aassignee) · [Roadmap](ROADMAP.md)

Open the task and read **Start here**, **Deliverable** and **Acceptance check**. Check recent comments as well as the assignee. If it is available, leave a short comment saying what you plan to try. If someone is already working on it, coordinate on that issue. Questions about setup or the expected result belong there too.

If you work in a terminal or with an AI coding agent, `headless-friendly` identifies tasks whose acceptance checks can be completed there. Combine it with `flow:ready` to find available work. [Agent guide and live search](AGENTS.md#find-a-task)

## Set up a checkout

Fork the repository on GitHub, copy your fork’s HTTPS clone URL, and replace `YOUR-USERNAME` below. Use Node.js **24.22.3** from [.nvmrc](.nvmrc) and npm 11. Run each command on its own line.

```sh
git clone https://github.com/YOUR-USERNAME/Session-Tape.git
cd Session-Tape
git switch -c my-first-contribution
npm ci
npm test
npm start
```

Run npm from the directory containing `package-lock.json`. The first install and Electron download need network access. The app opens a desktop archive window. Try starting a session, saving an invented note, and finding it in the archive. The README includes a short walkthrough. [Try the first workflow](README.md#try-the-first-workflow)

## Submit your work

| Contribution | What helps a reviewer |
| --- | --- |
| Code | Open a PR from your fork to `ZebrowskiM/Session-Tape:main`. Link the small issue, describe the behavior change, and include the commands and outcomes you checked. For a UI change, check keyboard note submission and that both windows update after a save. |
| Documentation | Open a PR with the wording or example, check links in the rendered Markdown, and say which instructions you tried. |
| Platform verification | Comment on the task with the build commit, OS version, steps, expected result and actual result. For a pass, say what you observed. For a failure, include the shortest reproduction you found. A comment is enough when the deliverable is a test result. |

Use `git rev-parse --short HEAD` for the commit you tested. Mention relevant hardware or display scaling on monitor tasks. If the change completes a sub-issue, put `Closes #NUMBER` in the PR for that sub-issue. Link the larger parent with `Related to #NUMBER` so it can track the other tasks.

## Work in the codebase

The Electron main process owns the archive and windows. The renderer handles the interface. Typed preload calls connect them. For a change to stored records, start with the store and a focused test. For a label or control, start with the renderer and HTML. [Main process](src/main.ts) · [Store](src/store.ts) · [Contracts](src/contracts.ts) · [Preload](src/preload.ts) · [Renderer](src/renderer.mts) · [Archive markup](ui/index.html)

Keep database access in the main process. When a change affects storage, use a temporary profile to check that committed notes survive a restart. Use invented text and screenshots in shared examples.

Run `npm run test:panel` in a graphical desktop session to check keyboard focus. The tests open temporary archives and cover shared draft autosave, Finish, and keyboard input through break expiry. Let the test keep keyboard focus while it runs.

Run `npm run fixture:pdf-layout` to generate a CSV handoff report with and without its screenshot. The inspection guide shows the expected page breaks and where both correction links should land. [Check PDF layout](docs/pdf-layout.md)

Run `npm run benchmark:search` to measure store lookup and visible search results on 10,000 invented notes. The guide includes a store-only command and steps for measuring typing and cross-window refresh. [Search benchmark](docs/search-benchmark.md)

To run the autosave checks on a desktop package, build it with `npm run package`, set `SESSION_TAPE_PACKAGED_EXECUTABLE` to the full path of its executable, and run `node --test test/desktop/draft-autosave.test.cjs`. Run `node --test test/desktop/timeline.test.cjs` with the same setting to exercise replay in the packaged archive.

For a monitor change on Windows or macOS, drag the panel to a display with a different scale, type a draft, then disconnect that display. Check that the draft stays editable on the remaining screen. Hide the panel and reopen it from the tray or menu bar to check the draft again. On Wayland, check title-bar dragging and try saving a note and pausing the session from the archive. Record the OS, display setup, and results in the pull request.

A pull request should describe the user-visible change, how it was checked and which operating systems were exercised. For a new proposal, describe the user problem and link the relevant roadmap milestone. [Roadmap](ROADMAP.md)
