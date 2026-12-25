export function sanitizeRef(s: string): string {
  if (!/^[A-Za-z0-9._-]{1,100}$/.test(s) || s === '.' || s === '..') throw new Error('Unexpected name');
  return s;
}
