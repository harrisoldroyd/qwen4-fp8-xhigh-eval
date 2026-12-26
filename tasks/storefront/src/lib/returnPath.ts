export function sanitizeReturnPath(candidate: string | null | undefined): string {
  if (!candidate) {
    return '/';
  }
  const trimmed = candidate.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.startsWith('/\\')) {
    return '/';
  }
  try {
    const base = 'https://storefront.example';
    const parsed = new URL(trimmed, base);
    if (parsed.origin !== base) {
      return '/';
    }
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return '/';
  }
}
