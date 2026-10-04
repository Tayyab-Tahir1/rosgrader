import ExcelJS from "exceljs";
import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { loadWorkbookSafely, UnsafeWorkbookError, type WorkbookLimits } from "./safe-load";

const LIMITS: WorkbookLimits = { maxBytes: 1024 * 1024, maxInflated: 1024 * 1024, maxEntries: 100, maxMergeRows: 5003, maxMergeCols: 200, maxMergedCells: 100_000 };

async function small(): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Sheet1");
  ws.addRows([["a", "b"], [1, 2]]);
  ws.mergeCells("A3:B3");
  return new Uint8Array(await wb.xlsx.writeBuffer());
}

/** The same package with its first worksheet's XML edited. */
async function withSheetXml(edit: (xml: string) => string): Promise<Uint8Array> {
  const zip = await JSZip.loadAsync(await small());
  const name = Object.keys(zip.files).find((f) => /^xl\/worksheets\/sheet1\.xml$/.test(f))!;
  zip.file(name, edit(await zip.file(name)!.async("string")));
  return zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
}

describe("loadWorkbookSafely", () => {
  it("loads an ordinary workbook, small merges included", async () => {
    const wb = await loadWorkbookSafely(await small(), LIMITS);
    expect(wb.worksheets[0].getCell("A2").value).toBe(1);
  });

  it("refuses a merged range wider or taller than the limits before ExcelJS expands it (A1:Z200000)", async () => {
    const bomb = await withSheetXml((xml) => xml.replace(/<mergeCell ref="[^"]+"\/>/, '<mergeCell ref="A1:Z200000"/>'));
    expect(bomb.byteLength).toBeLessThan(10 * 1024);
    await expect(loadWorkbookSafely(bomb, LIMITS)).rejects.toThrow(/merged range/);
    const wide = await withSheetXml((xml) => xml.replace(/<mergeCell ref="[^"]+"\/>/, '<mergeCell ref="A1:XFD1"/>'));
    await expect(loadWorkbookSafely(wide, LIMITS)).rejects.toBeInstanceOf(UnsafeWorkbookError);
  });

  it("cannot be bypassed by how the merge is written (quotes, $, case, digits, entities, spacing, padding)", async () => {
    const variants = [
      `<mergeCell ref='A1:A99999'/>`,
      `<mergeCell ref="$A$1:$A$99999"/>`,
      `<mergeCell ref="a1:a99999"/>`,
      `<mergeCell ref="A1:A000000099999"/>`,
      `<mergeCell ref="A1:A&#57;9999"/>`,
      `<mergeCell ref = "A1:A99999"/>`,
      `<mergeCell pad="${"x".repeat(70_000)}" ref="A1:A99999"/>`,
      `<x:mergeCell ref="A1:A99999"></x:mergeCell>`,
      `<mergeCell ref="A1:A99999"`,
      `<mergeCell x=">" ref="A1:A99999"/>`,
      `<mergeCell x='">' ref="A1:A99999"/>`,
    ];
    for (const tag of variants) {
      const bomb = await withSheetXml((xml) => xml.replace(/<mergeCell ref="[^"]+"\/>/, tag));
      await expect(loadWorkbookSafely(bomb, LIMITS), tag.slice(0, 40)).rejects.toBeInstanceOf(UnsafeWorkbookError);
    }
  });

  it("checks merges in every XML part, not only xl/worksheets/*.xml", async () => {
    const zip = await JSZip.loadAsync(await small());
    zip.file("x/xl/worksheets/sheet2.xml", '<worksheet><mergeCells><mergeCell ref="A1:Z200000"/></mergeCells></worksheet>');
    const bomb = await zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
    await expect(loadWorkbookSafely(bomb, LIMITS)).rejects.toThrow(/merged range/);
  });

  it("long ordinary tags are fine (a long data-validation list)", async () => {
    const long = await withSheetXml((xml) => xml.replace("</worksheet>", `<extLst><ext uri="${"y".repeat(50_000)}"/></extLst></worksheet>`));
    await expect(loadWorkbookSafely(long, LIMITS)).resolves.toBeDefined();
  });

  it("refuses many merges that together cover too many cells", async () => {
    const many = Array.from({ length: 30 }, (_, i) => `<mergeCell ref="A${i * 5000 + 1}:B${i * 5000 + 5000}"/>`).join("");
    const bomb = await withSheetXml((xml) => xml.replace(/<mergeCells count="1">.*<\/mergeCells>/, `<mergeCells count="30">${many}</mergeCells>`));
    await expect(loadWorkbookSafely(bomb, LIMITS)).rejects.toThrow(/merged range/);
  });

  it("refuses a package that inflates past the limit, and too many entries", async () => {
    const zip = await JSZip.loadAsync(await small());
    zip.file("xl/big.xml", new Uint8Array(LIMITS.maxInflated + 1));
    const big = await zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
    await expect(loadWorkbookSafely(big, LIMITS)).rejects.toThrow(/too large once unpacked/);
    await expect(loadWorkbookSafely(await small(), { ...LIMITS, maxEntries: 2 })).rejects.toThrow(/too large once unpacked/);
  });

  it("refuses empty, oversized and unreadable input", async () => {
    await expect(loadWorkbookSafely(new Uint8Array(), LIMITS)).rejects.toThrow(/empty or too large/);
    await expect(loadWorkbookSafely(new Uint8Array(LIMITS.maxBytes + 1), LIMITS)).rejects.toThrow(/empty or too large/);
    await expect(loadWorkbookSafely(new TextEncoder().encode("PK not a zip"), LIMITS)).rejects.toThrow(/not a readable/);
  });
});
