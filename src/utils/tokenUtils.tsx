// tokenUtils.ts

const HEX_TOKEN_REGEX = /^#?([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
const RGB_TOKEN_REGEX =
  /rgb\s*\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*\)/i;
const CSS_VAR_REFERENCE_REGEX = /var\(\s*([^,)]+?)\s*\)/gi;

export interface SemanticTokenMatch {
  name: string;
  value: string;
  lightMatch: boolean;
  darkMatch: boolean;
}

function extractReferencedTokenNames(value: string): string[] {
  const refs = new Set<string>();

  for (const match of value.matchAll(CSS_VAR_REFERENCE_REGEX)) {
    const tokenReference = match[1].trim().toLowerCase();
    if (tokenReference.startsWith("--")) {
      refs.add(tokenReference);
    }
  }

  return Array.from(refs);
}

function splitLightDarkArguments(value: string): {
  lightArg: string;
  darkArg: string;
} | null {
  const lowerValue = value.toLowerCase();
  const startIndex = lowerValue.indexOf("light-dark(");

  if (startIndex === -1) return null;

  let depth = 1;
  let currentSection = "light";
  let lightArg = "";
  let darkArg = "";

  for (let i = startIndex + "light-dark(".length; i < value.length; i++) {
    const char = value[i];

    if (char === "," && depth === 1) {
      currentSection = "dark";
      continue;
    }

    if (char === "(") {
      depth += 1;
    } else if (char === ")") {
      depth -= 1;

      if (depth === 0) {
        break;
      }
    }

    if (currentSection === "light") {
      lightArg += char;
    } else {
      darkArg += char;
    }
  }

  if (lightArg.length === 0 || darkArg.length === 0) return null;

  return { lightArg, darkArg };
}

function getVarFallbacks(value: string, variableName: string): string[] {
  const fallbacks: string[] = [];
  const lowerValue = value.toLowerCase();
  let searchIndex = 0;

  while (true) {
    const startIndex = lowerValue.indexOf("var(", searchIndex);
    if (startIndex === -1) break;

    let depth = 1;
    let commaIndex = -1;
    let endIndex = -1;

    for (let i = startIndex + 4; i < value.length; i++) {
      if (value[i] === "(") {
        depth += 1;
      } else if (value[i] === ")") {
        depth -= 1;
        if (depth === 0) {
          endIndex = i;
          break;
        }
      } else if (value[i] === "," && depth === 1 && commaIndex === -1) {
        commaIndex = i;
      }
    }

    if (endIndex === -1) break;

    if (
      commaIndex !== -1 &&
      value.slice(startIndex + 4, commaIndex).trim().toLowerCase() ===
        variableName
    ) {
      fallbacks.push(value.slice(commaIndex + 1, endIndex));
    }

    searchIndex = endIndex + 1;
  }

  return fallbacks;
}

/**
 * Reads all custom CSS color variables from the loaded stylesheets so they can
 * be searched and matched later.
 */
export function getAllColorTokens(): Record<string, string> {
  const tokens: Record<string, string> = {};

  for (const sheet of Array.from(document.styleSheets)) {
    try {
      const rules = Array.from(sheet.cssRules || sheet.rules);

      for (const rule of rules) {
        if (rule instanceof CSSStyleRule && rule.selectorText === ":root") {
          const style = rule.style;

          for (let i = 0; i < style.length; i++) {
            const propName = style[i];

            if (propName.startsWith("--")) {
              const value = style.getPropertyValue(propName).trim();
              tokens[propName] = value;
            }
          }
        }
      }
    } catch (e) {
      console.warn("Kunde inte läsa stilmall:", sheet.href, e);
    }
  }

  return tokens;
}

/**
 * Normalizes a hex color input by trimming whitespace, removing a leading #,
 * lowercasing it, and expanding shorthand values like "fff" to full hex.
 */
export function normalizeHexInput(input: string): string | null {
  const cleaned = input.trim().toLowerCase().replace(/^#/, "");
  if (!HEX_TOKEN_REGEX.test(input.trim())) {
    return null;
  }

  if (cleaned.length === 3) {
    return cleaned
      .split("")
      .map((char) => char + char)
      .join("");
  }

  return cleaned;
}

/**
 * Converts an rgb(...) string into its equivalent six-digit hex value.
 */
export function rgbValueToHex(value: string): string | null {
  const match = RGB_TOKEN_REGEX.exec(value);
  if (!match) return null;

  const [r, g, b] = match.slice(1).map(Number);
  if ([r, g, b].some((component) => component < 0 || component > 255)) {
    return null;
  }

  return [r, g, b]
    .map((component) => component.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * Finds all reference token names whose stored color value matches the given
 * hex input, including rgb(...) values.
 */
export function getReferenceTokenNamesForHex(
  hexInput: string,
  allTokens: Record<string, string>,
): string[] {
  const normalizedInput = normalizeHexInput(hexInput);
  if (!normalizedInput) return [];

  return Object.entries(allTokens)
    .filter(([, tokenValue]) => {
      const cleanedValue = tokenValue.toLowerCase().trim();

      if (cleanedValue.startsWith("#")) {
        const hex = cleanedValue.replace(/^#/, "");
        if (hex.length === 3) {
          const expanded = hex
            .split("")
            .map((char) => char + char)
            .join("");
          return expanded === normalizedInput;
        }
        return hex === normalizedInput;
      }

      const rgbHex = rgbValueToHex(cleanedValue);
      return rgbHex === normalizedInput;
    })
    .map(([tokenName]) => tokenName);
}

/**
 * Matches semantic tokens against reference token names, including light/dark
 * values declared with light-dark(...) or Lightning CSS theme variables.
 */
export function getSemanticTokensForReferences(
  referenceTokenNames: string[],
  allTokens: Record<string, string>,
): SemanticTokenMatch[] {
  if (referenceTokenNames.length === 0) return [];

  const lowerReferenceNames = new Set(
    referenceTokenNames.map((name) => name.toLowerCase()),
  );
  const referenceSet = new Set(referenceTokenNames);

  return Object.entries(allTokens)
    .filter(([tokenName]) => !referenceSet.has(tokenName))
    .map(([name, value]) => {
      const parsedLightDark = splitLightDarkArguments(value);
      const lightThemeFallbacks = getVarFallbacks(
        value,
        "--lightningcss-light",
      );
      const darkThemeFallbacks = getVarFallbacks(
        value,
        "--lightningcss-dark",
      );
      const hasLightningCssThemeValues =
        lightThemeFallbacks.length > 0 || darkThemeFallbacks.length > 0;
      const referencedTokens = extractReferencedTokenNames(value);

      const lightReferencedTokens = parsedLightDark
        ? extractReferencedTokenNames(parsedLightDark.lightArg)
        : hasLightningCssThemeValues
          ? lightThemeFallbacks.flatMap(extractReferencedTokenNames)
          : [];
      const darkReferencedTokens = parsedLightDark
        ? extractReferencedTokenNames(parsedLightDark.darkArg)
        : hasLightningCssThemeValues
          ? darkThemeFallbacks.flatMap(extractReferencedTokenNames)
          : [];

      const lightMatch = parsedLightDark || hasLightningCssThemeValues
        ? lightReferencedTokens.some((token) => lowerReferenceNames.has(token))
        : referencedTokens.some((token) => lowerReferenceNames.has(token));
      const darkMatch = parsedLightDark || hasLightningCssThemeValues
        ? darkReferencedTokens.some((token) => lowerReferenceNames.has(token))
        : false;

      const hasAnyMatch = lightMatch || darkMatch;

      if (!hasAnyMatch) return null;

      return {
        name,
        value,
        lightMatch,
        darkMatch,
      };
    })
    .filter((token): token is SemanticTokenMatch => token !== null);
}
