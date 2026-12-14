# Check PDF layout with the CSV handoff

From a checkout with dependencies installed, run this command in a graphical desktop session.

```sh
npm run fixture:pdf-layout
```

Open `included.pdf` and `omitted.pdf` in the temporary directory printed after `Layout PDFs`. The fixture uses an in-memory archive, fixed timestamps and the project's invented CSV preview. Each run writes a fresh pair of files. [Fixture source](../test/fixtures/pdf-layout.cjs) · [CSV preview](../examples/csv-handoff/assets/snip-orders-preview.svg)

## Inspect the pages

1. Set the PDF reader to 100%. Find **Event 2** in the original timeline. The two spellings of “Café” should look alike. Check that **Αθήνα** and **出荷日** are readable and that the line containing `<img src="https://example.invalid/x">` prints as text.
2. Read across the first page break. The numbered checks should continue in order through **Check 48** and **End of ledger**. Look for a dropped or repeated line, clipped text or an empty page.
3. Find **Event 3**. With images included, its caption and the entire screenshot should share a page. Look for the highlighted rows **ORD-1042** and **ORD-1047** and the `ship_by` column heading. With images omitted, the caption should appear with “Image omitted from this report.”
4. Under **Amendments after finish**, follow each **Original entry** link. Event 5 should take you to Event 3's original caption about delivery dates. Event 6 should take you to Event 2's original decision to keep both orders. Each short correction should appear with its reason.

## Recorded result

The following A4 layout was checked on Debian 13 x64 with Electron 45.4.1. All seven pages were rendered at 96 dpi. The accented, Greek and Japanese text and the highlighted order IDs were legible at reading size. Checks 01–16 ended on page 1 and checks 17–48 continued on page 2 in both exports. All rows were present once, with no clipping or blank pages.

| Export | Remaining content | Correction link destinations |
| --- | --- | --- |
| Images included · 4 pages | Page 3 held the original caption and full screenshot, the session finish, and the first correction with its reason. Page 4 held the second correction with its reason. | Event 5 on page 3 → Event 3 on page 3. Event 6 on page 4 → Event 2 on page 1. |
| Images omitted · 3 pages | Page 2 ended with the original caption and omission notice. Page 3 held the session finish and both complete corrections. | Event 5 on page 3 → Event 3 on page 2. Event 6 on page 3 → Event 2 on page 1. |

When Poppler's `pdftotext` and `pdftohtml` are on your path, both the fixture command and `npm run test:panel` check the exported text, row order, image placement, correction grouping and link destinations. Those checks locate events by their printed text so they also work when fonts change where a page breaks. If either utility is missing, the test reports the skipped inspection and the fixture command still produces both PDFs for review.
