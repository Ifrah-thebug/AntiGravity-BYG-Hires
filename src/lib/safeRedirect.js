/** Only allow same-site paths like "/talent/123/portfolio" (blocks "//evil.com" and full URLs). */
export function safeRedirectPath(value) {
  const path = String(value || '').trim();
  return /^\/(?!\/)/.test(path) && !path.includes('\\') ? path : '';
}
