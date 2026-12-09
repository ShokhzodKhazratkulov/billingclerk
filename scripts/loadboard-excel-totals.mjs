/**
 * Extract the LoadBoard xlsx's OWN printed per-driver-block TOTALS strips and
 * sum them into grand totals — the SOURCE-OF-TRUTH numbers the spreadsheet
 * itself claims, to reconcile against the TMS import.
 *
 * Per-block layout (see scripts/loadboard-parse.mjs CLI dump):
 *   [name row]            c0 = driver name (e.g. "Shako")
 *   [Mon/Tue row]         c0 = "Monday" ...
 *   [Date header row]     c0 = "Date"; c35/36/37 = "Total Bill | Total COD | Total Bill Count"
 *   [ ...load rows... ]
 *   [TOTALS strip]        c37 == "Total Loads" (c35="Total Gross", c36="Dispatch")
 *   [numeric totals row]  c35 = Total Bill $, c36 = Total COD $, c37 = Total Loads count
 *
 * We anchor on the strip row where c37 === "Total Loads", read the numeric row
 * directly below it, and resolve the driver name as c0 two rows above the
 * nearest "Date" header above the strip. The sheet's bottom grand-summary strip
 * (whose numeric row carries the per-sheet roll-up, c12 === "Total Bill") is
 * skipped so we only sum real driver-blocks.
 *
 * Run: node scripts/loadboard-excel-totals.mjs
 */
import { parseSheet } from "./loadboard-parse.mjs";

const num = (v) => {
  if (v == null) return 0;
  const n = parseFloat(String(v).replace(/[^0-9.\-]/g, ""));
  return isFinite(n) ? n : 0;
};
const norm = (v) => String(v ?? "").trim();

function extractBlocks(rows) {
  const blocks = [];
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r] || [];
    if (norm(row[37]) !== "Total Loads") continue; // not a TOTALS strip anchor
    const totalsRow = rows[r + 1] || [];
    // Skip the bottom-of-sheet grand-summary strip (its numeric row rolls up the
    // whole sheet and is tagged by c12 === "Total Bill").
    if (norm(totalsRow[12]) === "Total Bill") continue;

    const totalBill = num(totalsRow[35]); // c35 = Total Gross / Total Bill $
    const totalCOD = num(totalsRow[36]); // c36 = Dispatch / Total COD $
    const totalLoads = num(totalsRow[37]); // c37 = Total Loads count

    // Resolve driver name: nearest "Date" header above the strip, then c0 two
    // rows above that header (the name row sits above the Mon/Tue row).
    let name = "";
    for (let h = r - 1; h >= 0 && h >= r - 30; h--) {
      if (norm((rows[h] || [])[0]) === "Date") {
        name = norm((rows[h - 2] || [])[0]) || norm((rows[h - 1] || [])[0]);
        break;
      }
    }
    blocks.push({ row: r + 1, name, totalLoads, totalBill, totalCOD });
  }
  return blocks;
}

function main() {
  let gLoads = 0,
    gBill = 0,
    gCOD = 0,
    gBlocks = 0;
  console.log("Per-sheet subtotals (Excel's own printed TOTALS strips):\n");
  for (let s = 2; s <= 27; s++) {
    const rows = parseSheet(`xl/worksheets/sheet${s}.xml`);
    const blocks = extractBlocks(rows);
    let sLoads = 0,
      sBill = 0,
      sCOD = 0;
    for (const b of blocks) {
      sLoads += b.totalLoads;
      sBill += b.totalBill;
      sCOD += b.totalCOD;
    }
    gLoads += sLoads;
    gBill += sBill;
    gCOD += sCOD;
    gBlocks += blocks.length;
    const names = blocks.map((b) => `${b.name || "?"}:${b.totalLoads}`).join(", ");
    console.log(
      `sheet${String(s).padStart(2)}  blocks=${String(blocks.length).padStart(2)}  ` +
        `loads=${String(sLoads).padStart(4)}  ` +
        `bill=$${sBill.toFixed(2).padStart(11)}  cod=$${sCOD.toFixed(2).padStart(10)}` +
        (names ? `   [${names}]` : "")
    );
  }
  console.log("\n" + "=".repeat(70));
  console.log("GRAND TOTALS the Excel itself claims (sheets 2..27, per-block strips):");
  console.log(`  blocks summed : ${gBlocks}`);
  console.log(`  TOTAL LOADS   : ${gLoads}`);
  console.log(`  TOTAL BILL $  : $${gBill.toFixed(2)}`);
  console.log(`  TOTAL COD  $  : $${gCOD.toFixed(2)}`);
  console.log("=".repeat(70));
}

main();
