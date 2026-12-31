# Session Tape roadmap

Session Tape records the decisions behind AI-assisted work. The archive can export offline Markdown and PDF reports and write full or single-session backups. The next milestones cover restoring backups and validating desktop packages.

For a first contribution, pick a small issue with an acceptance check. To see work that is open today, use the live queues. [Available first issues](https://github.com/ZebrowskiM/Session-Tape/issues?q=is%3Aissue%20is%3Aopen%20label%3A%22contributor%20task%22%20label%3A%22good%20first%20issue%22%20label%3A%22flow%3Aready%22%20no%3Aassignee) · [All ready contributor tasks](https://github.com/ZebrowskiM/Session-Tape/issues?q=is%3Aissue%20is%3Aopen%20label%3A%22contributor%20task%22%20label%3A%22flow%3Aready%22%20no%3Aassignee) · [Ready tasks on the board](https://github.com/users/ZebrowskiM/projects/5/views/2?filterQuery=is%3Aopen%20label%3A%22contributor%20task%22%20label%3A%22flow%3Aready%22%20no%3Aassignee) · [Status board](https://github.com/users/ZebrowskiM/projects/5/views/2)

## Recording and review

On main you can capture notes and screenshots, recover a draft, use a mini player, search by session or entry, replay a finished session, and add separately dated corrections. Native desktop checks give maintainers evidence about what actually happens on each platform.

| Outcome | Small contributions |
| --- | --- |
| [Screenshot capture](https://github.com/ZebrowskiM/Session-Tape/issues/6) | [Test a highlighted Windows snip across restart](https://github.com/ZebrowskiM/Session-Tape/issues/82) |
| [Note history and restore](https://github.com/ZebrowskiM/Session-Tape/issues/8) | [Test a historical restore in the Windows package](https://github.com/ZebrowskiM/Session-Tape/issues/83) |
| [Physical display recovery](https://github.com/ZebrowskiM/Session-Tape/issues/35) | [Check Windows tray recovery](https://github.com/ZebrowskiM/Session-Tape/issues/80) · [Check macOS menu-bar recovery](https://github.com/ZebrowskiM/Session-Tape/issues/81) |

## Portable reports

Markdown establishes the shared report model. PDF can then use the same content and correction links. Start with the timestamp formatter or the consistent snapshot. The renderer, writer and preview each have their own acceptance check.

| Outcome | Small contributions |
| --- | --- |
| [Markdown handoff](https://github.com/ZebrowskiM/Session-Tape/issues/11) | [Format timestamps](https://github.com/ZebrowskiM/Session-Tape/issues/42) · [Read one consistent session snapshot](https://github.com/ZebrowskiM/Session-Tape/issues/43) · [Render Markdown and links](https://github.com/ZebrowskiM/Session-Tape/issues/44) · [Write a portable ZIP](https://github.com/ZebrowskiM/Session-Tape/issues/45) · [Preview counts and image choices](https://github.com/ZebrowskiM/Session-Tape/issues/46) |
| [Paginated PDF](https://github.com/ZebrowskiM/Session-Tape/issues/12) | [Render the report offline](https://github.com/ZebrowskiM/Session-Tape/issues/47) · [Exercise long text and page breaks](https://github.com/ZebrowskiM/Session-Tape/issues/48) · [Handle cancel and failed writes](https://github.com/ZebrowskiM/Session-Tape/issues/49) |

## Backups, restore and data controls

A backup preserves enough state to reopen work in Session Tape. The version 1 specification includes a worked example with a corrected caption and an open draft. The archive window previews and writes this format. A [command-line checker](docs/backup-format-v1.md#check-a-backup-before-restore) validates existing ZIPs offline. Conflict handling and restore are planned. [Backup format and fixture](docs/backup-format-v1.md)

| Outcome | Small contributions |
| --- | --- |
| [Versioned backups](https://github.com/ZebrowskiM/Session-Tape/issues/13) | [Specify the manifest](https://github.com/ZebrowskiM/Session-Tape/issues/50) · [Serialize records and media](https://github.com/ZebrowskiM/Session-Tape/issues/51) · [Preview and write a bundle](https://github.com/ZebrowskiM/Session-Tape/issues/52) |
| [Restore across profiles](https://github.com/ZebrowskiM/Session-Tape/issues/14) | [Validate staged members](https://github.com/ZebrowskiM/Session-Tape/issues/53) · [Plan identical and divergent imports](https://github.com/ZebrowskiM/Session-Tape/issues/54) · [Commit and verify the restore](https://github.com/ZebrowskiM/Session-Tape/issues/55) |
| [Local data controls](https://github.com/ZebrowskiM/Session-Tape/issues/15) | [Show the archive location](https://github.com/ZebrowskiM/Session-Tape/issues/56) · [Preview and delete one session](https://github.com/ZebrowskiM/Session-Tape/issues/57) · [Explain export contents and fingerprints](https://github.com/ZebrowskiM/Session-Tape/issues/58) |

## Accessible desktop releases

The release fixture and repeatable search benchmark can start on main. The full offline platform passes depend on working reports and restore. If you have the listed hardware today, use the focused capture and monitor tasks above.

| Outcome | Small contributions |
| --- | --- |
| [Release evidence](https://github.com/ZebrowskiM/Session-Tape/issues/16) | [Write the fixture’s expected results](https://github.com/ZebrowskiM/Session-Tape/issues/59) · [Run offline and failure cases](https://github.com/ZebrowskiM/Session-Tape/issues/60) · [Reproduce the large-archive benchmark](https://github.com/ZebrowskiM/Session-Tape/issues/61) |
| [Accessibility](https://github.com/ZebrowskiM/Session-Tape/issues/17) | [Coordinate the archive and panel keyboard pass](https://github.com/ZebrowskiM/Session-Tape/issues/62) · [Verify report-preview focus and announcements](https://github.com/ZebrowskiM/Session-Tape/issues/63) |
| [Windows 11 x64](https://github.com/ZebrowskiM/Session-Tape/issues/18) | [Exercise the installed build](https://github.com/ZebrowskiM/Session-Tape/issues/64) · [Verify installer and checksum instructions](https://github.com/ZebrowskiM/Session-Tape/issues/65) |
| [Apple silicon macOS](https://github.com/ZebrowskiM/Session-Tape/issues/19) | [Exercise offline and Spaces behavior](https://github.com/ZebrowskiM/Session-Tape/issues/66) · [Verify signing and notarization with the maintainer](https://github.com/ZebrowskiM/Session-Tape/issues/67) |
| [Ubuntu GNOME](https://github.com/ZebrowskiM/Session-Tape/issues/20) | [Run the Wayland matrix](https://github.com/ZebrowskiM/Session-Tape/issues/68) · [Run the X11 matrix](https://github.com/ZebrowskiM/Session-Tape/issues/69) |
| [Desktop security](https://github.com/ZebrowskiM/Session-Tape/issues/21) | [Check packaged permissions and IPC](https://github.com/ZebrowskiM/Session-Tape/issues/70) · [Check imported text and offline operation](https://github.com/ZebrowskiM/Session-Tape/issues/71) |

## Contributor support, launch and pilot

Writers, designers, desktop testers and developers can contribute here. The pilot prompts can be drafted against the fictional example. The volunteer handoff itself needs a working portable export.

| Outcome | Small contributions |
| --- | --- |
| [Contributor onboarding and stewardship](https://github.com/ZebrowskiM/Session-Tape/issues/22) | [Help newcomers get started](https://github.com/ZebrowskiM/Session-Tape/issues/84) · [Inventory notices in a package](https://github.com/ZebrowskiM/Session-Tape/issues/72) · [Confirm private reporting contacts with the maintainer](https://github.com/ZebrowskiM/Session-Tape/issues/73) · [Document release sign-off and credit](https://github.com/ZebrowskiM/Session-Tape/issues/74) |
| [Project identity and launch](https://github.com/ZebrowskiM/Session-Tape/issues/24) | [Update the CSV example’s feature descriptions](https://github.com/ZebrowskiM/Session-Tape/issues/75) · [Prepare accessible preview assets](https://github.com/ZebrowskiM/Session-Tape/issues/76) · [Caption a short handoff demo](https://github.com/ZebrowskiM/Session-Tape/issues/77) |
| [Next-day pilot](https://github.com/ZebrowskiM/Session-Tape/issues/25) | [Draft prompts and an observation sheet](https://github.com/ZebrowskiM/Session-Tape/issues/78) · [Run the handoffs and summarize outcomes](https://github.com/ZebrowskiM/Session-Tape/issues/79) |

The parent issues hold the overall acceptance criteria. Each child has a specific starting point, deliverable and acceptance check. Check GitHub’s **Blocked by** relationships before picking up dependent work. [How to claim a task and submit your work](CONTRIBUTING.md)
