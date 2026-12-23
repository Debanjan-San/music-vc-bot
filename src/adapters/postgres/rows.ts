export type DbRow = Record<string, unknown>;

export function columnText(row: DbRow, key: string): string {
  const value = row[key];
  if (typeof value !== 'string') throw new Error(`column ${key} is not text`);
  return value;
}

export function columnNullableText(row: DbRow, key: string): string | null {
  const value = row[key];
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') throw new Error(`column ${key} is not text`);
  return value;
}

/** pg returns bigint/numeric as strings; accept all numeric shapes. */
export function columnNumber(row: DbRow, key: string): number {
  const value = row[key];
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'bigint') return Number(value);
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  throw new Error(`column ${key} is not numeric`);
}

export function columnNullableNumber(row: DbRow, key: string): number | null {
  const value = row[key];
  if (value === null || value === undefined) return null;
  return columnNumber(row, key);
}
