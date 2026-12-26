import type { Order, Product, Refund } from "../types.ts";
import type { AuditEntry } from "../collectors/auditLog.ts";

export interface CsvExportOptions {
  includeHeader?: boolean;
  includeBom?: boolean;
  delimiter?: "," | ";" | "\t";
  lineEnding?: "\r\n" | "\n";
  neutralizeFormulas?: boolean;
}

const FORMULA_PREFIXES = new Set(["=", "+", "-", "@", "\t", "\r"]);

export function escapeCsvField(
  value: unknown,
  options: { delimiter?: string; neutralizeFormulas?: boolean } = {},
): string {
  const delimiter = options.delimiter ?? ",";
  const neutralize = options.neutralizeFormulas ?? true;
  if (value === null || value === undefined) return "";

  let raw: string;
  if (typeof value === "string") {
    raw = value;
  } else if (typeof value === "number" || typeof value === "boolean") {
    raw = String(value);
  } else {
    raw = JSON.stringify(value);
  }

  if (neutralize && raw.length > 0 && FORMULA_PREFIXES.has(raw[0])) {
    raw = `'${raw}`;
  }

  const mustQuote =
    raw.includes(delimiter) ||
    raw.includes('"') ||
    raw.includes("\n") ||
    raw.includes("\r");

  if (!mustQuote) return raw;
  return `"${raw.replaceAll('"', '""')}"`;
}

export function formatCsvTable(
  headers: string[],
  rows: Array<Array<unknown>>,
  options: CsvExportOptions = {},
): string {
  const delimiter = options.delimiter ?? ",";
  const lineEnding = options.lineEnding ?? "\r\n";
  const includeHeader = options.includeHeader ?? true;
  const neutralizeFormulas = options.neutralizeFormulas ?? true;

  const lines: string[] = [];
  if (includeHeader) {
    lines.push(
      headers
        .map((header) => escapeCsvField(header, { delimiter, neutralizeFormulas: false }))
        .join(delimiter),
    );
  }

  for (const row of rows) {
    const formatted = row
      .map((cell) => escapeCsvField(cell, { delimiter, neutralizeFormulas }))
      .join(delimiter);
    lines.push(formatted);
  }

  const body = `${lines.join(lineEnding)}${lineEnding}`;
  return options.includeBom ? `\uFEFF${body}` : body;
}

export function formatNdjson<T>(records: T[]): string {
  if (records.length === 0) return "";
  return `${records.map((record) => JSON.stringify(record)).join("\n")}\n`;
}

export function exportOrdersCsv(orders: Order[], options: CsvExportOptions = {}): string {
  const headers = [
    "order_id",
    "user_id",
    "status",
    "item_count",
    "items_summary",
    "subtotal",
    "discount_code",
    "discount_amount",
    "tax",
    "total",
    "refunded_total",
    "payment_id",
    "created_at",
    "updated_at",
  ];

  const rows = orders.map((order) => {
    const itemCount = order.items.reduce((acc, item) => acc + item.quantity, 0);
    const itemsSummary = order.items
      .map((item) => `${item.name} x${item.quantity}`)
      .join("; ");
    return [
      order.id,
      order.userId,
      order.status,
      itemCount,
      itemsSummary,
      order.subtotal.toFixed(2),
      order.discountCode ?? "",
      order.discountAmount.toFixed(2),
      order.tax.toFixed(2),
      order.total.toFixed(2),
      order.refundedTotal.toFixed(2),
      order.paymentId ?? "",
      order.createdAt,
      order.updatedAt,
    ];
  });

  return formatCsvTable(headers, rows, options);
}

export function exportOrdersNdjson(orders: Order[]): string {
  const records = orders.map((order) => ({
    id: order.id,
    userId: order.userId,
    status: order.status,
    itemCount: order.items.reduce((acc, item) => acc + item.quantity, 0),
    items: order.items,
    subtotal: order.subtotal,
    discountCode: order.discountCode,
    discountAmount: order.discountAmount,
    tax: order.tax,
    total: order.total,
    refundedTotal: order.refundedTotal,
    paymentId: order.paymentId,
    createdAt: order.createdAt,
    updatedAt: order.updatedAt,
  }));
  return formatNdjson(records);
}

export function exportProductsCsv(
  products: Product[],
  categoryNames: Map<string, string>,
  options: CsvExportOptions = {},
): string {
  const headers = [
    "product_id",
    "slug",
    "name",
    "category",
    "price",
    "stock_on_hand",
    "reserved",
    "available",
    "created_at",
    "updated_at",
  ];

  const rows = products.map((product) => {
    const categoryLabel = product.categoryId
      ? categoryNames.get(product.categoryId) ?? product.categoryId
      : "Uncategorized";
    const available = Math.max(0, product.stockOnHand - product.reserved);
    return [
      product.id,
      product.slug,
      product.name,
      categoryLabel,
      product.price.toFixed(2),
      product.stockOnHand,
      product.reserved,
      available,
      product.createdAt,
      product.updatedAt,
    ];
  });

  return formatCsvTable(headers, rows, options);
}

export function exportRefundsCsv(refunds: Refund[], options: CsvExportOptions = {}): string {
  const headers = [
    "refund_id",
    "order_id",
    "payment_id",
    "user_id",
    "amount",
    "status",
    "provider_reference",
    "created_at",
  ];

  const rows = refunds.map((refund) => [
    refund.id,
    refund.orderId,
    refund.paymentId,
    refund.userId,
    refund.amount.toFixed(2),
    refund.status,
    refund.providerReference,
    refund.createdAt,
  ]);

  return formatCsvTable(headers, rows, options);
}

export function exportAuditCsv(entries: AuditEntry[], options: CsvExportOptions = {}): string {
  const headers = [
    "sequence",
    "audit_id",
    "timestamp",
    "severity",
    "actor",
    "action",
    "resource_type",
    "resource_id",
    "metadata_json",
    "entry_hash",
  ];

  const rows = entries.map((entry) => [
    entry.sequence,
    entry.id,
    entry.timestamp,
    entry.severity,
    entry.actor,
    entry.action,
    entry.resourceType,
    entry.resourceId,
    JSON.stringify(entry.metadata),
    entry.entryHash,
  ]);

  return formatCsvTable(headers, rows, options);
}

export function parseCsvLine(line: string, delimiter = ","): string[] {
  const fields: string[] = [];
  let current = "";
  let inQuotes = false;

  for (let index = 0; index < line.length; index += 1) {
    const ch = line[index];
    if (inQuotes) {
      if (ch === '"') {
        if (index + 1 < line.length && line[index + 1] === '"') {
          current += '"';
          index += 1;
        } else {
          inQuotes = false;
        }
      } else {
        current += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      fields.push(current);
      current = "";
    } else {
      current += ch;
    }
  }
  fields.push(current);
  return fields;
}
