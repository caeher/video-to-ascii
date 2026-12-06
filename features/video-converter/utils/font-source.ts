import { isGenericFontFamily, primaryFontFamily } from './ascii-font'

interface FontFaceMatch {
  url: string
  normalWeight: boolean
}

function isNormalWeight(weight: string): boolean {
  const value = weight.trim().toLowerCase()
  return value === '' || value === 'normal' || value === '400'
}

function resolveFontUrl(src: string, baseHref: string | null): string | null {
  const match = /url\(\s*(['"]?)([^"')]+)\1\s*\)/i.exec(src)
  const relative = match?.[2]
  if (!relative) return null
  try {
    return new URL(relative, baseHref ?? window.location.href).href
  } catch {
    return null
  }
}

function collectFontFaces(
  rules: CSSRuleList,
  family: string,
  baseHref: string | null,
  matches: FontFaceMatch[],
): void {
  for (const rule of rules) {
    if (rule instanceof CSSFontFaceRule) {
      if (primaryFontFamily(rule.style.fontFamily) !== family) continue
      const url = resolveFontUrl(rule.style.getPropertyValue('src'), baseHref)
      if (!url) continue
      matches.push({ url, normalWeight: isNormalWeight(rule.style.fontWeight) })
      continue
    }

    if (rule instanceof CSSGroupingRule) {
      collectFontFaces(rule.cssRules, family, baseHref, matches)
    }
  }
}

/**
 * Finds a same-origin file for a loaded @font-face so a worker can draw with it.
 * Generic families such as monospace return null.
 */
export function findFontFaceUrl(fontFamily: string): string | null {
  const family = primaryFontFamily(fontFamily)
  if (!family || isGenericFontFamily(family) || typeof document === 'undefined') return null

  const matches: FontFaceMatch[] = []
  for (const sheet of document.styleSheets) {
    let rules: CSSRuleList
    try {
      rules = sheet.cssRules
    } catch {
      continue
    }
    collectFontFaces(rules, family, sheet.href, matches)
  }

  const normal = matches.find(match => match.normalWeight)
  return normal?.url ?? matches[0]?.url ?? null
}
