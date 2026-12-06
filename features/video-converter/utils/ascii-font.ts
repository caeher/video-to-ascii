const GENERIC_FONT_FAMILIES: ReadonlySet<string> = new Set([
  'monospace',
  'serif',
  'sans-serif',
  'cursive',
  'fantasy',
  'system-ui',
  'ui-monospace',
  'ui-sans-serif',
  'ui-serif',
])

/** First family in a CSS font stack, without quotes. */
export function primaryFontFamily(fontFamily: string): string {
  const first = fontFamily.split(',')[0] ?? ''
  return first.trim().replace(/^['"]+|['"]+$/g, '')
}

export function isGenericFontFamily(family: string): boolean {
  return GENERIC_FONT_FAMILIES.has(family.trim().toLowerCase())
}
