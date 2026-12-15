export function getTokenExpiry(value: string): string | null {
  try {
    const parts = value.split('.');
    if (parts.length !== 3) return null;
    const payload = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const claims = JSON.parse(atob(payload));
    if (!Number.isSafeInteger(claims.exp) || claims.exp <= 0) return null;
    const date = new Date(claims.exp * 1000);
    return Number.isFinite(date.getTime()) ? date.toISOString() : null;
  } catch {
    return null;
  }
}
