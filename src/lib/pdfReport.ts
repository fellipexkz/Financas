export interface FinancialReportPayload {
  metadados: {
    geradoEm: string;
    dataLocal: string;
    moeda: string;
    período: string;
    início: string;
    fim: string;
    critérios: string;
  };
  seções: Record<string, Record<string, Record<string, unknown> | Array<Record<string, unknown>>>>;
}

const HEADER_ALIASES: Record<string, string> = {
  data_compra: "Compra",
  competencia_fatura: "Fatura",
  natureza: "Natureza"
};

const COMPACT_HEADER_ALIASES: Record<string, string> = {
  Competência: "Comp.",
  "Parte estimada": "Estim."
};

const WIDE_COLUMN_WIDTHS: Record<string, number> = {
  Competência: 14,
  Data: 17,
  data_compra: 17,
  competencia_fatura: 14,
  natureza: 19,
  Tipo: 14,
  Descrição: 43,
  Categoria: 22,
  Conta: 22,
  Responsável: 24,
  Divisão: 19,
  "Valor integral (BRL)": 20,
  "Minha parte (BRL)": 20,
  "Parte estimada": 10
};

function formatBRL(value: number): string {
  return value.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

function formatDatePtBR(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || "").trim());
  if (!m) return String(iso || "—");
  return `${m[3]}/${m[2]}/${m[1]}`;
}

function formatCell(value: unknown, key = ""): string {
  if (value == null || value === "") return "—";
  if (typeof value === "boolean") return value ? "Sim" : "Não";
  if (typeof value === "number") {
    if (key.endsWith("(BRL)")) return formatBRL(value);
    if (key.endsWith("(%)")) return `${value.toLocaleString("pt-BR", { maximumFractionDigits: 2 })}%`;
    return value.toLocaleString("pt-BR");
  }
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return formatDatePtBR(value);
  }
  return String(value).replace(/[\r\n]+/g, " ");
}

function cleanHeaderLabel(key: string, compact = false): string {
  if (compact && COMPACT_HEADER_ALIASES[key]) return COMPACT_HEADER_ALIASES[key];
  if (HEADER_ALIASES[key]) return HEADER_ALIASES[key];
  return key.replace(/\s*\(BRL\)\s*$/i, "").replace(/\s*\(%\)\s*$/i, " (%)");
}

function extractSummaryCards(report: FinancialReportPayload): Array<{ label: string; value: string; tone: "teal" | "coral" | "slate" }> {
  const cards: Array<{ label: string; value: string; tone: "teal" | "coral" | "slate" }> = [];
  const finances = report.seções["Receitas, despesas e custo de vida"]?.["Resumo do período"];
  const finObj = finances && !Array.isArray(finances) ? finances : null;
  const income = typeof finObj?.["Receitas (BRL)"] === "number" ? finObj["Receitas (BRL)"] : null;
  const expenses = typeof finObj?.["Despesas da Visão Geral (BRL)"] === "number" ? finObj["Despesas da Visão Geral (BRL)"] : null;

  if (income != null) {
    cards.push({ label: "Receitas", value: formatBRL(income), tone: "teal" });
  }
  if (expenses != null) {
    cards.push({ label: "Despesas pessoais", value: formatBRL(expenses), tone: "coral" });
  }
  if (income != null && expenses != null) {
    const net = income - expenses;
    cards.push({ label: "Resultado", value: formatBRL(net), tone: net >= 0 ? "teal" : "coral" });
  }

  const balances = report.seções["Patrimônio e saldos"]?.["Posição atual"];
  const balObj = balances && !Array.isArray(balances) ? balances : null;
  const netWorth = typeof balObj?.["Saldo total (BRL)"] === "number"
    ? balObj["Saldo total (BRL)"]
    : typeof balObj?.["Patrimônio registrado (BRL)"] === "number"
      ? balObj["Patrimônio registrado (BRL)"]
      : null;
  if (netWorth != null) {
    cards.push({ label: "Saldo total", value: formatBRL(netWorth), tone: "slate" });
  } else {
    const debts = report.seções["Dívidas, parcelamentos e recorrências ativas"]?.["Compromissos por vencimento"];
    const debtObj = debts && !Array.isArray(debts) ? debts : null;
    const open = typeof debtObj?.["Em aberto (BRL)"] === "number" ? debtObj["Em aberto (BRL)"] : null;
    if (open != null) {
      cards.push({ label: "Compromissos em aberto", value: formatBRL(open), tone: "slate" });
    }
  }
  return cards.slice(0, 4);
}

function sectionNeedsLandscape(blocks: Record<string, Record<string, unknown> | Array<Record<string, unknown>>>): boolean {
  return Object.values(blocks).some((blockData) => {
    if (!Array.isArray(blockData) || blockData.length === 0) return false;
    const keys = new Set(blockData.flatMap((row) => Object.keys(row)));
    return keys.size >= 9;
  });
}

function buildColumnStyles(
  keys: string[],
  blockData: Array<Record<string, unknown>>,
  usableWidth: number,
  isWide: boolean
): Record<number, { halign?: "left" | "right" | "center"; cellWidth?: number }> {
  const styles: Record<number, { halign?: "left" | "right" | "center"; cellWidth?: number }> = {};

  keys.forEach((k, idx) => {
    const isNumeric = k.endsWith("(BRL)") || k.endsWith("(%)") || typeof blockData[0]?.[k] === "number";
    const isCenter = k === "Parte estimada";
    styles[idx] = {
      halign: isCenter ? "center" : isNumeric ? "right" : "left"
    };
  });

  if (isWide) {
    const rawWidths = keys.map((k) => WIDE_COLUMN_WIDTHS[k] ?? 18);
    const totalRaw = rawWidths.reduce((sum, w) => sum + w, 0) || 1;
    const scale = usableWidth / totalRaw;
    keys.forEach((_, idx) => {
      styles[idx].cellWidth = Number((rawWidths[idx] * scale).toFixed(2));
    });
  }

  return styles;
}

export async function downloadFinancialReportPdf(
  report: FinancialReportPayload,
  filenameSlug?: string
): Promise<string> {
  const [{ jsPDF }, autoTableModule] = await Promise.all([
    import("jspdf"),
    import("jspdf-autotable")
  ]);
  const autoTable = autoTableModule.default;

  const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
  let currentOrientation: "portrait" | "landscape" = "portrait";
  let pageW = doc.internal.pageSize.getWidth();
  let pageH = doc.internal.pageSize.getHeight();
  let marginX = 14;
  let contentW = pageW - marginX * 2;

  const syncPageMetrics = () => {
    pageW = doc.internal.pageSize.getWidth();
    pageH = doc.internal.pageSize.getHeight();
    marginX = currentOrientation === "landscape" ? 11 : 14;
    contentW = pageW - marginX * 2;
  };

  // Brand header band
  doc.setFillColor(23, 56, 55);
  doc.rect(0, 0, pageW, 29, "F");

  doc.setTextColor(255, 255, 255);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(16);
  doc.text("Relatório financeiro consolidado", marginX, 12.5);

  doc.setFont("helvetica", "normal");
  doc.setFontSize(9.5);
  doc.setTextColor(200, 224, 218);
  const periodLine = `${report.metadados.período}  ·  ${formatDatePtBR(report.metadados.início)} a ${formatDatePtBR(report.metadados.fim)}`;
  doc.text(periodLine, marginX, 19.5);

  const generatedAt = new Date(report.metadados.geradoEm || Date.now()).toLocaleString("pt-BR");
  doc.setFontSize(8);
  doc.text(`Gerado em ${generatedAt}  ·  Valores em BRL`, marginX, 25);

  let cursorY = 34;

  // Executive KPI cards
  const kpis = extractSummaryCards(report);
  if (kpis.length > 0) {
    const gap = 3.5;
    const cardW = (contentW - gap * (kpis.length - 1)) / kpis.length;
    const cardH = 17;
    kpis.forEach((kpi, idx) => {
      const x = marginX + idx * (cardW + gap);
      doc.setFillColor(245, 248, 246);
      doc.setDrawColor(218, 227, 223);
      doc.setLineWidth(0.3);
      doc.roundedRect(x, cursorY, cardW, cardH, 2.5, 2.5, "FD");

      doc.setFont("helvetica", "normal");
      doc.setFontSize(7.4);
      doc.setTextColor(98, 115, 110);
      doc.text(kpi.label, x + 3.5, cursorY + 6);

      doc.setFont("helvetica", "bold");
      doc.setFontSize(10.8);
      if (kpi.tone === "teal") doc.setTextColor(36, 120, 106);
      else if (kpi.tone === "coral") doc.setTextColor(184, 74, 64);
      else doc.setTextColor(28, 48, 46);
      doc.text(kpi.value, x + 3.5, cursorY + 13, { maxWidth: cardW - 7 });
    });
    cursorY += cardH + 5.5;
  }

  // Criteria note
  if (report.metadados.critérios) {
    doc.setFont("helvetica", "italic");
    doc.setFontSize(7);
    doc.setTextColor(115, 128, 124);
    const wrapped = doc.splitTextToSize(report.metadados.critérios, contentW);
    doc.text(wrapped, marginX, cursorY);
    cursorY += wrapped.length * 3 + 4;
  }

  const ensureSpace = (needed: number) => {
    if (cursorY + needed > pageH - 16) {
      doc.addPage("a4", currentOrientation);
      syncPageMetrics();
      cursorY = 14;
    }
  };

  // Sections & tables
  for (const [sectionTitle, blocks] of Object.entries(report.seções)) {
    const wantsLandscape = sectionNeedsLandscape(blocks);
    const targetOrientation: "portrait" | "landscape" = wantsLandscape ? "landscape" : "portrait";

    if (targetOrientation !== currentOrientation) {
      doc.addPage("a4", targetOrientation);
      currentOrientation = targetOrientation;
      syncPageMetrics();
      cursorY = 14;
    } else {
      ensureSpace(24);
    }

    doc.setDrawColor(44, 138, 122);
    doc.setLineWidth(0.7);
    doc.line(marginX, cursorY, marginX + contentW, cursorY);
    cursorY += 5.5;

    doc.setFont("helvetica", "bold");
    doc.setFontSize(11.8);
    doc.setTextColor(23, 56, 55);
    doc.text(sectionTitle, marginX, cursorY);
    cursorY += 5;

    for (const [blockTitle, blockData] of Object.entries(blocks)) {
      const isArray = Array.isArray(blockData);
      const estimatedRows = isArray ? blockData.length : Object.keys(blockData).length;
      const keepTogetherHeight = estimatedRows > 0 && estimatedRows <= 12 ? 14 + estimatedRows * 6.4 : 20;
      ensureSpace(Math.min(keepTogetherHeight, pageH - 36));

      doc.setFont("helvetica", "bold");
      doc.setFontSize(9);
      doc.setTextColor(64, 84, 79);
      const subtitle = isArray && blockData.length > 0 && wantsLandscape
        ? `${blockTitle}  ·  ${blockData.length} ${blockData.length === 1 ? "registro" : "registros"}`
        : blockTitle;
      doc.text(subtitle, marginX, cursorY);
      cursorY += 2.2;

      if (isArray) {
        if (blockData.length === 0) {
          doc.setFont("helvetica", "italic");
          doc.setFontSize(7.8);
          doc.setTextColor(130, 142, 138);
          doc.text("Nenhum registro no período.", marginX, cursorY + 3.8);
          cursorY += 8.5;
          continue;
        }
        const keys = [...new Set(blockData.flatMap((row) => Object.keys(row)))];
        const isWide = keys.length >= 9;
        const head = [keys.map((k) => cleanHeaderLabel(k, isWide))];
        const body = blockData.map((row) => keys.map((k) => formatCell(row[k], k)));
        const columnStyles = buildColumnStyles(keys, blockData, contentW, isWide);

        autoTable(doc, {
          startY: cursorY,
          head,
          body,
          tableWidth: contentW,
          margin: { left: marginX, right: marginX, top: 14, bottom: 15 },
          rowPageBreak: "avoid",
          theme: "striped",
          styles: {
            font: "helvetica",
            fontSize: isWide ? 6.5 : keys.length > 6 ? 7.2 : 7.8,
            cellPadding: isWide
              ? { top: 1.6, right: 1.3, bottom: 1.6, left: 1.3 }
              : { top: 1.9, right: 2.2, bottom: 1.9, left: 2.2 },
            textColor: [38, 53, 50],
            lineColor: [224, 231, 228],
            lineWidth: 0.15,
            overflow: "linebreak",
            valign: "middle"
          },
          headStyles: {
            fillColor: [36, 92, 85],
            textColor: [255, 255, 255],
            fontStyle: "bold",
            fontSize: isWide ? 6.5 : 7.5,
            halign: "left"
          },
          didParseCell: (hookData) => {
            if (hookData.section === "head") {
              const colStyle = columnStyles[hookData.column.index];
              if (colStyle?.halign) hookData.cell.styles.halign = colStyle.halign;
            }
          },
          alternateRowStyles: {
            fillColor: [246, 249, 247]
          },
          columnStyles
        });
        cursorY = ((doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? cursorY) + 5;
      } else {
        const entries = Object.entries(blockData);
        if (entries.length === 0) {
          cursorY += 4;
          continue;
        }
        autoTable(doc, {
          startY: cursorY,
          head: [["Indicador", "Valor"]],
          body: entries.map(([k, v]) => [cleanHeaderLabel(k), formatCell(v, k)]),
          tableWidth: contentW,
          margin: { left: marginX, right: marginX, top: 14, bottom: 15 },
          rowPageBreak: "avoid",
          theme: "striped",
          styles: {
            font: "helvetica",
            fontSize: 8,
            cellPadding: { top: 1.9, right: 2.4, bottom: 1.9, left: 2.4 },
            textColor: [38, 53, 50],
            lineColor: [224, 231, 228],
            lineWidth: 0.15,
            valign: "middle"
          },
          headStyles: {
            fillColor: [36, 92, 85],
            textColor: [255, 255, 255],
            fontStyle: "bold",
            fontSize: 7.9
          },
          didParseCell: (hookData) => {
            if (hookData.section === "head" && hookData.column.index === 1) {
              hookData.cell.styles.halign = "right";
            }
          },
          alternateRowStyles: {
            fillColor: [246, 249, 247]
          },
          columnStyles: {
            1: { halign: "right", fontStyle: "bold" }
          }
        });
        cursorY = ((doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? cursorY) + 5;
      }
    }
    cursorY += 2;
  }

  // Footers with page numbering adapting to portrait/landscape pages
  const totalPages = doc.getNumberOfPages();
  for (let p = 1; p <= totalPages; p += 1) {
    doc.setPage(p);
    const pw = doc.internal.pageSize.getWidth();
    const ph = doc.internal.pageSize.getHeight();
    const fx = pw > ph ? 11 : 14;
    doc.setFont("helvetica", "normal");
    doc.setFontSize(7.4);
    doc.setTextColor(135, 146, 142);
    doc.text("Finanças · Controle Pessoal", fx, ph - 7.5);
    doc.text(`Página ${p} de ${totalPages}`, pw - fx, ph - 7.5, { align: "right" });
  }

  const safeSlug = String(filenameSlug || report.metadados.dataLocal || "relatorio")
    .replace(/[^a-zA-Z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const fileName = `Relatorio-Financeiro-${safeSlug}.pdf`;
  doc.save(fileName);
  return fileName;
}
