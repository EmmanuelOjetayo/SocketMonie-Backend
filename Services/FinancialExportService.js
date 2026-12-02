const PDFDocument = require("pdfkit");
const ExcelJS = require("exceljs");
const { AdminService } = require("./AdminService");
const { FinancialReportingService } = require("./FinancialReportingService");

async function reportData(query = {}) {
  const type = query.type || "overview";
  const params = { type, month: query.month, year: query.year, startDate: query.startDate, endDate: query.endDate, source: query.source, period: query.period };
  const admin = await AdminService.getAdminReports(params);
  let analytics = null;
  if (type === "revenue" || type === "overview") analytics = await FinancialReportingService.analytics({ financialYear: query.year, startDate: query.startDate, endDate: query.endDate, source: query.source });
  return { ...admin, analytics };
}

function flattenStats(stats = {}) { return Object.entries(stats).filter(([, v]) => typeof v !== "object" || v === null).map(([k, v]) => ({ key: k, value: v ?? "" })); }

async function toExcelBuffer(data) {
  const wb = new ExcelJS.Workbook(); wb.creator = "SocketMonnie"; wb.created = new Date();
  const s = wb.addWorksheet("Summary"); s.columns = [{ header: "Metric", key: "key", width: 36 }, { header: "Value", key: "value", width: 48 }]; s.addRows(flattenStats(data.stats || {})); if (data.analytics) s.addRows([{ key: "netProfit", value: data.analytics.netProfit }, { key: "profitMargin", value: data.analytics.profitMargin }, { key: "totalRevenue", value: data.analytics.totalRevenue }, { key: "totalExpenses", value: data.analytics.totalExpenses }]);
  const r = wb.addWorksheet("Entries"); r.columns = [{ header: "Date", key: "date", width: 22 }, { header: "Reference", key: "reference", width: 28 }, { header: "Type", key: "type", width: 24 }, { header: "Amount", key: "amount", width: 18 }, { header: "Status", key: "status", width: 18 }]; for (const item of (data.reports || [])) r.addRow({ date: item.createdAt || item.paidAt || item.date || item.disbursedAt || "", reference: item.reference || item.tx_ref || item.loanNumber || item.title || item._id || "", type: item.type || item.category || item.source || item.activityType || "", amount: Number(item.amount ?? item.principalAmount ?? item.total ?? item.amountDue ?? item.interestAmount ?? 0), status: item.status || "" });
  return wb.xlsx.writeBuffer();
}

function toPdfBuffer(data, title = "SocketMonnie Financial Report") {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ margin: 40 }); const chunks = []; doc.on("data", (c) => chunks.push(c)); doc.on("end", () => resolve(Buffer.concat(chunks))); doc.on("error", reject);
    doc.fontSize(18).text(title); doc.moveDown(); doc.fontSize(11).text(`Generated: ${new Date().toISOString()}`); doc.moveDown();
    for (const row of flattenStats(data.stats || {})) doc.text(`${row.key}: ${row.value}`);
    if (data.analytics) { doc.moveDown(); doc.fontSize(14).text("Financial analytics"); doc.fontSize(11); for (const k of ["totalRevenue", "totalExpenses", "netProfit", "profitMargin", "expenseToRevenueRatio", "revenueGrowthRate"]) doc.text(`${k}: ${data.analytics[k] ?? ""}`); }
    doc.moveDown(); doc.fontSize(14).text("Entries"); doc.fontSize(10); for (const item of (data.reports || []).slice(0, 200)) doc.text(`${(item.createdAt || item.date || "").toString().slice(0, 10)}  ${item.reference || item.loanNumber || item.title || ""}  ${item.type || item.category || ""}  ${item.amount ?? item.principalAmount ?? item.interestAmount ?? ""}  ${item.status || ""}`);
    doc.end();
  });
}

module.exports = { FinancialExportService: { reportData, toExcelBuffer, toPdfBuffer } };