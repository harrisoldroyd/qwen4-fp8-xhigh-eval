export function buildPostLoginUrl(returnTo: string, _token?: string): string {
  // The session is persisted in auth context / sessionStorage by signIn();
  // it must never be appended to the URL, where it would leak into browser
  // history, referrer headers and any URL-logging analytics. The parameter is
  // kept (unused) so existing callers keep compiling.
  const hashIndex = returnTo.indexOf('#');
  const withoutHash = hashIndex >= 0 ? returnTo.slice(0, hashIndex) : returnTo;
  const hash = hashIndex >= 0 ? returnTo.slice(hashIndex) : '';
  return `${withoutHash}${hash}`;
}
