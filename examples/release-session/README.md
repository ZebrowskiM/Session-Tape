# Release check • CSV import

Use this fictional session as an expected-results checklist for replay and report export.
It follows the [CSV handoff](../csv-handoff/report.md) with a shorter clock and an extra
correction. The IDs below are shorthand for matching entries across the timeline.

## Original events

All times are UTC on 2026-03-10. Use recorded sequence order, including when two
events have the same timestamp and `elapsedMs`. The phase is the one **after** the event.

| Sequence | Time | elapsedMs | Phase | Kind | ID | Text or detail |
| --- | --- | ---: | --- | --- | --- | --- |
| 1 | 14:00:00 | 0 | focus | session.started | start | CSV import |
| 2 | 14:02:00 | 120000 | focus | note.added | snip | Café ☕ — delivery dates are blank. |
| 3 | 14:02:00 | 120000 | focus | note.added | decision | Keep ORD-1042 and ORD-1047. |
| 4 | 14:04:00 | 240000 | paused | session.paused | pause | |
| 5 | 14:06:00 | 360000 | focus | session.resumed | resume | |
| 6 | 14:09:00 | 540000 | break | break.started | break | Five minutes, due at 14:14:00 |
| 7 | 14:14:00 | 840000 | focus | break.ended | return | Expired, startSequence 6 |
| 8 | 14:17:00 | 1020000 | finished | session.finished | finish | |

A seek to 00:02:00 includes the [original caption](#original-caption) and then
the decision. The decision should be the most recent note at that offset.

| Clock at finish | Intervals in minutes from Start | Expected milliseconds |
| --- | --- | ---: |
| Focus | (4 − 0) + (9 − 6) + (17 − 14) = 10 | 600000 |
| Paused | 6 − 4 = 2 | 120000 |
| Break | 14 − 9 = 5 | 300000 |
| Total | 10 + 2 + 5 = 17 | 1020000 |

## Original caption

Event 2 owns the only attachment. Keep its text exactly as recorded, including
the accented character and coffee symbol. Use the existing [synthetic PNG](../backup-v1/media/e3dc7ec8d3b1c421564e54364be0b2d685122bc477e55219de8abeb5ba24c02d.png)
(3 × 1 pixels, 97 bytes). From the repository root, recompute its SHA-256:

```sh
node -e "const fs=require('node:fs'), crypto=require('node:crypto'); const file='examples/backup-v1/media/e3dc7ec8d3b1c421564e54364be0b2d685122bc477e55219de8abeb5ba24c02d.png'; console.log(crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'))"
```

Expect `e3dc7ec8d3b1c421564e54364be0b2d685122bc477e55219de8abeb5ba24c02d`.
With images included, the Markdown report links to `assets/image-2.png`.
Without images, the caption remains and the exported assets list is empty.

## Amendments

On 2026-03-11 UTC, append these entries in sequence. Each has phase `finished`
and `elapsedMs: null`. The clocks at finish stay unchanged.

| Sequence | Time | Kind | Amendment | Original event | Text |
| --- | --- | --- | --- | --- | --- |
| 9 | 09:00:00 | note.edited | correction | [snip](#original-caption) | Café ☕ — ship-by dates are blank. |
| 10 | 09:05:00 | note.edited | correction | [snip](#original-caption) | Café ☕ — ship-by dates are blank on both orders. |
| 11 | 09:08:00 | note.added | late-note | None | Both orders were retained. |

Both corrections have `originalEventId: "snip"` and link to **Event 2** in the
report. The late note stands alone. Expect 8 original events, 2 original notes,
3 amendments and 1 attachment.
