import * as pdfjsLib from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;

export interface ExtractedPage {
  page_number: number;
  extracted_text: string;
}

/**
 * Extracts selectable text from a PDF, preserving page numbers.
 * Returns pages even if some are empty (scanned pages have no text layer).
 * Throws if the PDF cannot be read at all.
 */
export async function extractPdfText(file: File): Promise<ExtractedPage[]> {
  const buffer = await file.arrayBuffer();
  const pdf = await pdfjsLib.getDocument({ data: buffer }).promise;

  const pages: ExtractedPage[] = [];
  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i);
    const content = await page.getTextContent();
    const text = content.items
      .map((item) => ('str' in item ? item.str : ''))
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();
    pages.push({ page_number: i, extracted_text: text });
  }

  await pdf.destroy();
  return pages;
}
