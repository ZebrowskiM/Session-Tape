# Working on Session Tape

Session Tape is an MIT-licensed, local-first Electron and TypeScript notebook. It records a person’s decisions during AI-assisted coding, research and document review. The README describes what ships today. The roadmap links planned work to GitHub issues. [Current features](README.md) · [Roadmap](ROADMAP.md)

## Find a task

If a contributor asks for help choosing an issue, this query returns open, unassigned tasks whose acceptance checks can run without a graphical desktop. It works from outside a checkout with an authenticated GitHub CLI. [Open the same queue on GitHub](https://github.com/ZebrowskiM/Session-Tape/issues?q=is%3Aissue%20is%3Aopen%20label%3A%22contributor%20task%22%20label%3A%22flow%3Aready%22%20label%3Aheadless-friendly%20no%3Aassignee)

```sh
gh issue list --repo ZebrowskiM/Session-Tape --state open --label "contributor task" --label "flow:ready" --label headless-friendly --search "no:assignee" --limit 100 --json number,title,url
```

Add `--label "good first issue"` for a smaller starting point. Read the issue body, assignee, recent comments and any linked PR before picking it up. Each child issue has a **Start here**, **Deliverable** and **Acceptance check** section. Check its **Blocked by** links when sequencing work. [How to claim and submit a task](CONTRIBUTING.md#find-a-task)

## Work from the repository root

Use the Node.js version in [.nvmrc](.nvmrc) and the npm version in [package.json](package.json). Run `npm ci` to install dependencies, then `npm test` to build TypeScript and run the unit tests. This suite runs without a display. Use `npm run test:panel` in a graphical desktop session for changes affecting window behavior. Report the checks you actually ran and identify any remaining physical-device checks in the PR.

The Electron main process owns SQLite and the app windows. For stored events start with the [store](src/store.ts) and [unit tests](test). For window-to-store calls, follow the [shared contracts](src/contracts.ts) through [preload](src/preload.ts) to the [main process](src/main.ts). For the interface start with the [renderer](src/renderer.mts) and [HTML](ui/index.html).

Use a temporary profile and invented notes for examples and desktop tests. Link the child issue a change completes and reference the parent for context. [Pull request and platform verification guidance](CONTRIBUTING.md#submit-your-work)
