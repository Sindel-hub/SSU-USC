import { buildReportNarrative } from "./reporting-narrative.mjs?v=official-template-1";
import { buildReportingWorkbook, reportFilename } from "./reporting-export.mjs";

const libraries = new Map();
function library(globalName, path) {
  if (globalThis[globalName]) return Promise.resolve(globalThis[globalName]);
  if (!libraries.has(globalName)) {
    libraries.set(globalName, new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = new URL(path, import.meta.url);
      script.onload = () => globalThis[globalName]
        ? resolve(globalThis[globalName])
        : reject(Error("Report library did not initialize."));
      script.onerror = () => reject(Error("Report library could not load."));
      document.head.append(script);
    }).catch(error => {
      libraries.delete(globalName);
      throw error;
    }));
  }
  return libraries.get(globalName);
}

function download(bytes, mimeType, filename) {
  const url = URL.createObjectURL(new Blob([bytes], { type: mimeType }));
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

export async function downloadReportExcel(report) {
  const ExcelJS = await library("ExcelJS", "../vendor/exceljs/exceljs-4.4.0.min.js");
  const book = buildReportingWorkbook(ExcelJS, report);
  const bytes = await book.xlsx.writeBuffer();
  download(bytes, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    reportFilename(report.type, report.context));
}

export async function writeNarrativePdf(PDFLib, narrative) {
  const { PDFDocument, StandardFonts, rgb } = PDFLib;
  const document = await PDFDocument.create();
  document.setTitle(narrative.title);
  if (Number.isFinite(narrative.generatedAt)) {
    const generatedAt = new Date(narrative.generatedAt);
    document.setCreationDate(generatedAt);
    document.setModificationDate(generatedAt);
  }
  document.setAuthor("Samar State University · University Student Council");
  const regular = await document.embedFont(StandardFonts.TimesRoman);
  const bold = await document.embedFont(StandardFonts.TimesRomanBold);
  const charset = new Set(regular.getCharacterSet());
  const supported = value => [...String(value || "")].map(char =>
    charset.has(char.codePointAt(0)) ? char : " ").join("");
  const ink = rgb(0, 0, 0);
  const margin = 54;
  const width = 595;
  const height = 842;
  let page, cursor;
  // PDF drawText does not apply the pair kerning included in the font width of a string.
  const lineWidth = (text, font, size) => [...text].reduce((sum, char) => sum + font.widthOfTextAtSize(char, size), 0);
  function drawLine(text, font, size, y, centered = false) {
    const x = centered ? (width - lineWidth(text, font, size)) / 2 : margin;
    page.drawText(text, { x, y, font, size, color: ink });
  }
  function addPage() {
    page = document.addPage([width, height]);
    cursor = height - margin;
    drawLine("SAMAR STATE UNIVERSITY", bold, 12, cursor, true);
    drawLine("UNIVERSITY STUDENT COUNCIL", bold, 10, cursor - 16, true);
    cursor -= 40;
  }
  function block(text, font, size, { centered = false, reserved = 0 } = {}) {
    const lineHeight = size * 1.5;
    const lines = [];
    const fits = value => lineWidth(value, font, size) <= width - margin * 2;
    let line = "";
    for (const word of supported(text).split(/\s+/).filter(Boolean)) {
      if (fits(line ? `${line} ${word}` : word)) {
        line = line ? `${line} ${word}` : word;
        continue;
      }
      if (line) lines.push(line);
      line = "";
      for (const char of word) {
        if (!fits(line + char)) { lines.push(line); line = ""; }
        line += char;
      }
    }
    if (line) lines.push(line);
    if (cursor < margin + lineHeight + reserved) addPage();
    for (const item of lines) {
      if (cursor < margin + lineHeight) addPage();
      drawLine(item, font, size, cursor, centered);
      cursor -= lineHeight;
    }
  }
  addPage();
  block(narrative.title, bold, 20, { centered: true });
  cursor -= 5;
  for (const [label, value] of narrative.metadata) block(`${label}: ${value}`, regular, 10);
  cursor -= 12;
  for (const [heading, paragraphs] of narrative.sections) {
    block(heading, bold, 12, { reserved: 28 });
    for (const paragraph of paragraphs) {
      block(paragraph, regular, 11);
      cursor -= 8;
    }
    cursor -= 5;
  }
  if (narrative.departmentChart?.length) {
    block("Department attendance · Registered / Completed", bold, 12, { reserved: 44 });
    const max = Math.max(1, ...narrative.departmentChart.map(row => row.registered));
    for (const row of narrative.departmentChart) {
      block(`${row.label} · ${row.registered} / ${row.completed}`, regular, 10, { reserved: 20 });
      const bar = (value, y, color) => page.drawRectangle({
        x: margin, y, width: (width - margin * 2) * value / max, height: 4, color,
      });
      if (row.registered) bar(row.registered, cursor, rgb(.68, .81, .93));
      if (row.completed) bar(row.completed, cursor - 6, rgb(.11, .34, .63));
      cursor -= 20;
    }
  }
  block("Prepared by:", bold, 11, { reserved: 56 });
  block(narrative.preparedBy, regular, 11);
  block(narrative.position, regular, 11);
  block("Date Generated: " + narrative.generated, regular, 10);
  const pages = document.getPages();
  pages.forEach((item, index) => item.drawText(`Page ${index + 1} of ${pages.length}`, {
    x: margin, y: 34, font: regular, size: 9, color: ink,
  }));
  return document.save();
}

function element(tag, text) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  return node;
}

export function previewNarrativeReport(report, authorizeDownload = null) {
  const narrative = buildReportNarrative(report);
  if (!document.querySelector("link[data-narrative-report]")) {
    const css = document.createElement("link");
    css.rel = "stylesheet";
    css.dataset.narrativeReport = "";
    css.href = new URL("./reporting-narrative.css?v=centered-title-1", import.meta.url);
    document.head.append(css);
  }
  const dialog = element("dialog");
  dialog.className = "narrative-report-dialog";
  dialog.setAttribute("aria-label", narrative.title);
  const header = element("header");
  header.append(element("p", "SAMAR STATE UNIVERSITY"), element("p", "UNIVERSITY STUDENT COUNCIL"),
    element("h2", narrative.title));
  const body = element("div");
  body.className = "narrative-report-body";
  for (const [label, value] of narrative.metadata) {
    const line = element("p");
    line.append(element("strong", label + ": "), document.createTextNode(value));
    body.append(line);
  }
  for (const [heading, paragraphs] of narrative.sections) {
    body.append(element("h3", heading), ...paragraphs.map(paragraph => element("p", paragraph)));
  }
  const signature = element("p");
  signature.append(element("strong", "Prepared by:"), element("br"),
    document.createTextNode(narrative.preparedBy), element("br"), document.createTextNode(narrative.position));
  body.append(signature, element("p", "Date Generated: " + narrative.generated));
  const footer = element("footer");
  const message = element("p");
  message.setAttribute("role", "status");
  const close = element("button", "Close");
  close.type = "button";
  close.addEventListener("click", () => dialog.close());
  const save = element("button", "Download PDF");
  save.type = "button";
  save.addEventListener("click", async () => {
    save.disabled = true;
    try {
      const [PDFLib] = await Promise.all([
        library("PDFLib", "../vendor/pdf-lib/pdf-lib-1.17.1.min.js"),
        authorizeDownload?.(),
      ]);
      const bytes = await writeNarrativePdf(PDFLib, narrative);
      download(bytes, "application/pdf", reportFilename(report.type, report.type === "attendance" ? narrative.metadata[0][1] : report.context).replace(/\.xlsx$/, ".pdf"));
      message.textContent = "PDF downloaded.";
    } catch (error) {
      message.textContent = error.message;
    } finally {
      save.disabled = false;
    }
  });
  footer.append(message, close, save);
  dialog.append(header, body, footer);
  dialog.addEventListener("close", () => dialog.remove(), { once: true });
  document.body.append(dialog);
  dialog.showModal();
}

export async function downloadConsolidatedReport(dataset, format) {
  const { consolidatedNarrative, consolidatedWorkbook } = await import("./consolidated-reporting-export.mjs");
  const { metadata, report } = dataset;
  const fileDate = report.workbookVersion === 2 && !report.start ? report.cutoff : report.start;
  const period = new Date(fileDate + 8 * 3600000).toISOString().slice(0, 10);
  const name = `SSU-USC-${metadata.type}-${period}-v${metadata.version}`;
  const files = [];
  if (format === "pdf" || format === "both") {
    const PDFLib = await library("PDFLib", "../vendor/pdf-lib/pdf-lib-1.17.1.min.js");
    files.push([await writeNarrativePdf(PDFLib, consolidatedNarrative(dataset)), "application/pdf", name + ".pdf"]);
  }
  if (format === "excel" || format === "both") {
    const ExcelJS = await library("ExcelJS", "../vendor/exceljs/exceljs-4.4.0.min.js");
    const { excelFilename } = await import("./report-workbook.mjs");
    files.push([await consolidatedWorkbook(ExcelJS, dataset).xlsx.writeBuffer(),
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", excelFilename(dataset)]);
  }
  for (const file of files) download(...file);
}
