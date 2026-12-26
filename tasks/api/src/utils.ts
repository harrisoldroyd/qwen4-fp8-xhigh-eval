import { randomUUID } from "node:crypto";

export const TAX_RATE = 0.085;
export const CURRENCY = "USD";

export function roundCurrency(value: number): number {
  return Math.round((value + 1e-9) * 100) / 100;
}

export function calculateTax(taxableAmount: number, rate = TAX_RATE): number {
  return roundCurrency(taxableAmount * rate);
}

export function lineTotal(unitPrice: number, quantity: number): number {
  return roundCurrency(unitPrice * quantity);
}

export function sumMoney(values: number[]): number {
  return roundCurrency(values.reduce((total, value) => total + value, 0));
}

export function nowIso(date = new Date()): string {
  return date.toISOString();
}

export function timestampNow(date = new Date()): string {
  return date.toISOString();
}

export function newId(prefix: string): string {
  return `${prefix}_${randomUUID().replaceAll("-", "").slice(0, 20)}`;
}

export function slugify(value: string): string {
  return value
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
}

export function normalizeCode(value: string): string {
  return value.trim().toUpperCase();
}

export function parsePage(value: string | null, fallback: number, maximum: number): number {
  if (value === null) return fallback;
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed < 1) return fallback;
  return Math.min(parsed, maximum);
}

export function isoOrNull(value: unknown): string | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value !== "string") return null;
  const timestamp = Date.parse(value);
  if (Number.isNaN(timestamp)) return null;
  return new Date(timestamp).toISOString();
}
