/**
 * Local text extraction for text-based PDFs (no OCR, no upload). Text items
 * are grouped into visual lines by their baseline and ordered left to right,
 * so a statement row reads as one line: "03 Sep 2026  CAFE AURORA  12.50 DR".
 * Line numbers are 1-based per page and deterministic for the same file, which
 * lets interpreted rows cite their evidence ("page 1, line 14").
 *
 * Scanned (image-only) PDFs produce no text; callers must report that rather
 * than guess (advanced OCR is out of scope).
 */
export interface TextLine {
  line: number;
  text: string;
}

export interface TextPage {
  page: number;
  lines: TextLine[];
}

interface PdfTextItem {
  str: string;
  transform: number[];
  width: number;
}

export async function pdfTextPages(data: Uint8Array, options: { standardFontDataUrl?: string } = {}): Promise<TextPage[]> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = pdfjs.getDocument({ data: new Uint8Array(data), useSystemFonts: false, verbosity: 0, ...(options.standardFontDataUrl ? { standardFontDataUrl: options.standardFontDataUrl } : {}) });
  const doc = await task.promise;
  const pages: TextPage[] = [];
  try {
    for (let p = 1; p <= doc.numPages; p++) {
      const page = await doc.getPage(p);
      const content = await page.getTextContent();
      const items = (content.items as unknown[]).filter((i): i is PdfTextItem => typeof (i as PdfTextItem).str === "string" && Array.isArray((i as PdfTextItem).transform));
      const rows: { y: number; parts: PdfTextItem[] }[] = [];
      for (const item of items) {
        if (!item.str.trim()) continue;
        const y = item.transform[5];
        const row = rows.find((r) => Math.abs(r.y - y) <= 2);
        if (row) row.parts.push(item);
        else rows.push({ y, parts: [item] });
      }
      rows.sort((a, b) => b.y - a.y);
      const lines: TextLine[] = [];
      for (const row of rows) {
        row.parts.sort((a, b) => a.transform[4] - b.transform[4]);
        let text = "";
        let end = -Infinity;
        for (const part of row.parts) {
          const x = part.transform[4];
          if (text && x - end > 1) text += "  ";
          text += part.str;
          end = x + part.width;
        }
        const clean = text.replace(/\s{3,}/g, "  ").trim();
        if (clean) lines.push({ line: lines.length + 1, text: clean });
      }
      pages.push({ page: p, lines });
    }
  } finally {
    await task.destroy();
  }
  return pages;
}

/** Plain-text documents (notes, receipts): one page, physical line numbers (1-based). */
export function plainTextPages(text: string): TextPage[] {
  const lines = text.replace(/^﻿/, "").split(/\r?\n/).map((t, i) => ({ line: i + 1, text: t.trimEnd() }));
  return [{ page: 1, lines: lines.filter((l) => l.text.trim() !== "") }];
}
