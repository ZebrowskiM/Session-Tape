# Sample report: CSV handoff (fictional)

> **Invented data.** Names, order IDs, timestamps and captions below are fictional.
> They are for onboarding and demos only — not a real customer handoff.
>
> **Hand-authored sample.** The snip artwork is a **design preview**.
> Session Tape supports screenshot attachments, linked corrections and
> Markdown export. This example was written by hand to illustrate the decision
> and its correction.

## Session

| Field | Value |
| --- | --- |
| Title | CSV import |
| Session ID | `sess_demo_csv_001` |
| Started (UTC) | 2026-03-10T14:02:11Z |
| Finished (UTC) | 2026-03-10T14:41:08Z |
| Export label | design-preview sample |

## Timeline

### 1. Snip — original caption

<a id="event-snip-001"></a>

| Field | Value |
| --- | --- |
| Event ID | `evt_snip_001` |
| Kind | snip (design preview) |
| Recorded (UTC) | 2026-03-10T14:18:44Z |
| Elapsed | +00:16:33 |
| Image | [assets/snip-orders-preview.svg](assets/snip-orders-preview.svg) — **design preview** |

**Caption (original):**

> Spreadsheet `northwind-orders-staging.csv` — rows for ORD-1042 and ORD-1047
> dropped from the import preview. Delivery date cells look blank.

### 2. Note — decision

<a id="event-note-decision"></a>

| Field | Value |
| --- | --- |
| Event ID | `evt_note_decision` |
| Kind | note |
| Recorded (UTC) | 2026-03-10T14:27:05Z |
| Elapsed | +00:24:54 |

**Body:**

> Decision: keep both orders. ORD-1042 and ORD-1047 are valid; only the delivery
> dates were blank in the source file. Do not treat the drop as a data-quality reject.

### 3. Correction — next day (linked)

<a id="event-correction-001"></a>

| Field | Value |
| --- | --- |
| Event ID | `evt_correction_001` |
| Kind | correction |
| Recorded (UTC) | 2026-03-11T09:12:33Z |
| Corrects | [evt_snip_001](#event-snip-001) |
| Reason | Caption named the wrong blank column |

**Correction text:**

> Amendment to [original snip caption](#event-snip-001): the blank cells were
> **ship-by** dates, not delivery dates. The decision to [keep both orders](#event-note-decision)
> still stands.

## Reader check

Using **only this report**, identify:

1. The **decision** (what was kept, and why).
2. The **correction** (what changed the next day, and which earlier event it references).

Do not open the app or other docs to answer those two questions.

## What this example is for

Use this sample to practice tracing a correction back to its original caption.
For a handoff from a finished session, choose **Export session report…** and
then **Save ZIP…** to share the Markdown report. Select **Include images** if
the recipient needs the screenshots too.
