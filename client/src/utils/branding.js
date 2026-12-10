const HEX_COLOR_PATTERN = /^#[0-9a-f]{6}$/i;
const SAFE_LOGO_URL_PATTERN =
  /^(?:https?:\/\/|\/|data:image\/(?:png|jpeg|jpg|webp|svg\+xml);base64,)/i;

export function sanitizeHexColor(value, fallback) {
  return typeof value === "string" && HEX_COLOR_PATTERN.test(value.trim())
    ? value.trim()
    : fallback;
}

export function getSafeLogoUrl(branding) {
  const rawUrl = branding?.logo || branding?.logoUrl;

  if (typeof rawUrl !== "string") {
    return null;
  }

  const trimmed = rawUrl.trim();
  return SAFE_LOGO_URL_PATTERN.test(trimmed) ? trimmed : null;
}
