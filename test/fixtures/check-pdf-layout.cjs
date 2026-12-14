const assert = require("node:assert/strict");
const { execFileSync, spawnSync } = require("node:child_process");
const { join } = require("node:path");

function missingPopplerTools() {
  return ["pdftotext", "pdftohtml"].filter(tool => spawnSync(tool, ["-v"]).error?.code === "ENOENT");
}

function checkPdfLayout(file, includeImages, scratch) {
  const text = execFileSync("pdftotext", ["-enc", "UTF-8", "-layout", file, "-"], { encoding: "utf8" });
  const pages = text.normalize("NFC").trimEnd().split("\f").map(page => page.replace(/\s+/gu, " ").trim());
  assert.ok(pages.every(Boolean), "empty page in the report");
  function pageOf(phrase) {
    const index = pages.findIndex(page => page.includes(phrase));
    assert.notEqual(index, -1, "Missing printed text: " + phrase);
    return index + 1;
  }

  pageOf("Café, Café, Αθήνα, 出荷日");
  pageOf('<img src="https://example.invalid/x">');
  const ledger = [...pages.join(" ").matchAll(/Check (\d+) · ORD-(\d+) matched the source row and import total\./g)];
  assert.deepEqual(ledger.map(match => match[0]), Array.from({ length: 48 }, (_, i) =>
    `Check ${String(i + 1).padStart(2, "0")} · ORD-${2001 + i} matched the source row and import total.`));
  assert.ok(pageOf("Check 01") < pageOf("End of ledger."), "the long note should span pages");

  // Poppler resolves the PDF annotations to page numbers and reports images on the page where they paint.
  const xml = execFileSync("pdftohtml", ["-q", "-xml", "-enc", "UTF-8", "-stdout", file, join(scratch, "reader")],
    { encoding: "utf8" });
  const layouts = [...xml.matchAll(/<page\b[^>]*>([\s\S]*?)<\/page>/g)].map(match => match[1]);
  assert.equal(layouts.length, pages.length);
  const captionPage = pageOf("CSV preview.");
  assert.equal(pageOf("Event 3 · Note added"), captionPage);
  const images = layouts.flatMap((page, i) => [...page.matchAll(/<image\b/g)].map(() => i + 1));
  assert.deepEqual(images, includeImages ? [captionPage] : [], "attachment should stay with its caption");
  assert.equal(text.includes("Image omitted from this report."), !includeImages);
  if (!includeImages) assert.equal(pageOf("Image omitted from this report."), captionPage);

  const links = layouts.flatMap((page, i) => [...page.matchAll(/<a href="[^"]*#(\d+)">Event (\d+)<\/a>/g)]
    .map(match => ({ from: i + 1, to: Number(match[1]), event: Number(match[2]) })));
  const firstCorrection = pageOf("Event 5 · Correction");
  const secondCorrection = pageOf("Event 6 · Correction");
  assert.equal(pageOf("The blank field was the ship-by date."), firstCorrection);
  assert.equal(pageOf("Checked the CSV column heading."), firstCorrection, "first correction lost its reason");
  assert.equal(pageOf("Keep both orders pending ship-by confirmation."), secondCorrection);
  assert.equal(pageOf("Added the condition from the reviewer."), secondCorrection, "second correction lost its reason");
  assert.deepEqual(links, [
    { from: firstCorrection, to: captionPage, event: 3 },
    { from: secondCorrection, to: pageOf("Event 2 · Note added"), event: 2 },
  ]);
}

module.exports = { checkPdfLayout, missingPopplerTools };
