import type { SearchOptions } from "#src/catalog/types.ts";
import { invalidRequestError } from "#src/support/errors.ts";

/** Languages shared by providers that accept the common ISO 639-1 list. */
export const SHARED_LANGUAGES: readonly string[] = [
  "ar",
  "eu",
  "bn",
  "bg",
  "ca",
  "hr",
  "cs",
  "da",
  "nl",
  "en",
  "et",
  "fi",
  "fr",
  "gl",
  "de",
  "gu",
  "he",
  "hi",
  "hu",
  "is",
  "it",
  "kn",
  "ko",
  "lv",
  "lt",
  "ms",
  "ml",
  "mr",
  "nb",
  "pl",
  "pa",
  "ro",
  "ru",
  "sr",
  "sk",
  "sl",
  "es",
  "sv",
  "ta",
  "te",
  "th",
  "tr",
  "uk",
  "vi",
];

/** Regions shared by providers that accept the common ISO 3166-1 list. */
export const SHARED_LOCATIONS: readonly string[] = [
  "ar",
  "au",
  "at",
  "be",
  "br",
  "ca",
  "cl",
  "cn",
  "dk",
  "fi",
  "fr",
  "de",
  "hk",
  "in",
  "id",
  "it",
  "jp",
  "my",
  "mx",
  "nl",
  "nz",
  "no",
  "ph",
  "pl",
  "pt",
  "ru",
  "sa",
  "za",
  "kr",
  "es",
  "se",
  "ch",
  "tw",
  "tr",
  "gb",
  "us",
];

interface LanguageRule {
  aliases?: Readonly<Record<string, string>>;
  allowed?: ReadonlySet<string>;
  uppercase?: boolean;
}

interface RegionRule {
  lowercase?: boolean;
  allowed?: ReadonlySet<string>;
}

export interface SearchFilterRule {
  language?: LanguageRule;
  region?: RegionRule;
  maxIncludeDomains?: number;
  maxExcludeDomains?: number;
  forbidIncludeWithExclude?: boolean;
}

export interface SearchFilter {
  assertOptions(options: SearchOptions): void;
  language(language: string): string;
  region(region: string): string;
}

function assertDomainLimit(
  providerName: string,
  count: number,
  field: "include_domains" | "exclude_domains",
  max: number | undefined,
): void {
  if (max === undefined || count <= max) return;
  const limit = max === 1 ? "one" : String(max);
  const noun = max === 1 ? "entry" : "entries";
  throw invalidRequestError(
    `Provider "${providerName}" accepts at most ${limit} ${field} ${noun}.`,
  );
}

/**
 * Builds provider-local filter mapping and validation from one rule object.
 * Generic format checks stay in the tool layer.
 *
 * @param providerName - The provider id used in error messages.
 * @param rule - This provider's language, region and domain constraints.
 * @returns Mapping and preflight validation for the provider.
 */
export function defineSearchFilter(
  providerName: string,
  rule: SearchFilterRule = {},
): SearchFilter {
  const languageMapping = (language: string): string => {
    const languageRule = rule.language;
    if (!languageRule) return language;
    const aliased = languageRule.aliases?.[language];
    if (aliased) return aliased;
    const value = languageRule.uppercase ? language.toUpperCase() : language;
    if (languageRule.allowed && !languageRule.allowed.has(value.toLowerCase())) {
      throw invalidRequestError(
        `Provider "${providerName}" does not support language code "${language}".`,
      );
    }
    return value;
  };

  const regionMapping = (region: string): string => {
    const regionRule = rule.region;
    if (!regionRule) return region;
    const value = regionRule.lowercase ? region.toLowerCase() : region;
    if (regionRule.allowed && !regionRule.allowed.has(value)) {
      throw invalidRequestError(
        `Provider "${providerName}" does not support region code "${region}".`,
      );
    }
    return value;
  };

  return {
    assertOptions(options) {
      if (
        rule.forbidIncludeWithExclude &&
        options.includeDomains?.length &&
        options.excludeDomains?.length
      ) {
        throw invalidRequestError(
          `Provider "${providerName}" cannot use include_domains and exclude_domains together.`,
        );
      }
      assertDomainLimit(
        providerName,
        options.includeDomains?.length ?? 0,
        "include_domains",
        rule.maxIncludeDomains,
      );
      assertDomainLimit(
        providerName,
        options.excludeDomains?.length ?? 0,
        "exclude_domains",
        rule.maxExcludeDomains,
      );
      if (options.language) languageMapping(options.language);
      if (options.region) regionMapping(options.region);
    },
    language: languageMapping,
    region: regionMapping,
  };
}
