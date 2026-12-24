import type { SearchFilterKey, SearchFilterPolicy, SearchFilters } from "#src/catalog/types.ts";
import { hasSearchFilterKeys, SEARCH_FILTER_KEYS } from "#src/catalog/types.ts";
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
  /** Additional filter keys supported beyond those implied by the constraints. */
  additionalKeys?: readonly SearchFilterKey[];
  language?: LanguageRule;
  region?: RegionRule;
  maxIncludeDomains?: number;
  maxExcludeDomains?: number;
  forbidIncludeWithExclude?: boolean;
}

export interface SearchFilter {
  /** Search operation filter policy derived from one declaration. */
  policy: SearchFilterPolicy;
  language(language: string): string;
  region(region: string): string;
}

/**
 * Copies a request's normalized filter values so one provider cannot mutate
 * another provider's copy.
 *
 * @param filters - The normalized filters to copy.
 * @returns A fresh object with copied domain lists.
 */
export function cloneSearchFilters(filters: SearchFilters | undefined): SearchFilters {
  if (!filters) return {};
  return {
    ...(filters.recency !== undefined ? { recency: filters.recency } : {}),
    ...(filters.includeDomains !== undefined
      ? { includeDomains: [...filters.includeDomains] }
      : {}),
    ...(filters.excludeDomains !== undefined
      ? { excludeDomains: [...filters.excludeDomains] }
      : {}),
    ...(filters.language !== undefined ? { language: filters.language } : {}),
    ...(filters.region !== undefined ? { region: filters.region } : {}),
  };
}

function domainLimitReason(
  count: number,
  field: "include_domains" | "exclude_domains",
  max: number | undefined,
): string | undefined {
  if (max === undefined || count <= max) return undefined;
  const limit = max === 1 ? "one" : String(max);
  const noun = max === 1 ? "entry" : "entries";
  return `accepts at most ${limit} ${field} ${noun}.`;
}

type ResolvedFilterValue = { value: string } | { reason: string };

function resolveLanguage(rule: LanguageRule | undefined, language: string): ResolvedFilterValue {
  if (!rule) return { value: language };
  const aliased = rule.aliases?.[language];
  if (aliased) return { value: aliased };
  const value = rule.uppercase ? language.toUpperCase() : language;
  if (rule.allowed && !rule.allowed.has(value.toLowerCase())) {
    return { reason: `does not support language code "${language}".` };
  }
  return { value };
}

function resolveRegion(rule: RegionRule | undefined, region: string): ResolvedFilterValue {
  if (!rule) return { value: region };
  const value = rule.lowercase ? region.toLowerCase() : region;
  if (rule.allowed && !rule.allowed.has(value)) {
    return { reason: `does not support region code "${region}".` };
  }
  return { value };
}

/**
 * Builds provider-local filter mapping and validation from one rule object.
 * Generic format checks stay in the tool layer.
 *
 * @param providerName - The provider id used in error messages.
 * @param rule - This provider's supported keys and filter constraints.
 * @returns Mapping and preflight validation for the provider.
 */
export function defineSearchFilter(providerName: string, rule: SearchFilterRule): SearchFilter {
  const languageMapping = (language: string): string => {
    const resolved = resolveLanguage(rule.language, language);
    if ("reason" in resolved) {
      throw invalidRequestError(`Provider "${providerName}" ${resolved.reason}`);
    }
    return resolved.value;
  };

  const regionMapping = (region: string): string => {
    const resolved = resolveRegion(rule.region, region);
    if ("reason" in resolved) {
      throw invalidRequestError(`Provider "${providerName}" ${resolved.reason}`);
    }
    return resolved.value;
  };

  const validate = (filters: SearchFilters): string | undefined => {
    if (
      rule.forbidIncludeWithExclude &&
      filters.includeDomains?.length &&
      filters.excludeDomains?.length
    ) {
      return "cannot use include_domains and exclude_domains together.";
    }
    const includeReason = domainLimitReason(
      filters.includeDomains?.length ?? 0,
      "include_domains",
      rule.maxIncludeDomains,
    );
    if (includeReason) return includeReason;
    const excludeReason = domainLimitReason(
      filters.excludeDomains?.length ?? 0,
      "exclude_domains",
      rule.maxExcludeDomains,
    );
    if (excludeReason) return excludeReason;
    if (filters.language) {
      const resolved = resolveLanguage(rule.language, filters.language);
      if ("reason" in resolved) return resolved.reason;
    }
    if (filters.region) {
      const resolved = resolveRegion(rule.region, filters.region);
      if ("reason" in resolved) return resolved.reason;
    }
    return undefined;
  };

  const supportedKeys = new Set<SearchFilterKey>(rule.additionalKeys ?? []);
  if (rule.language) supportedKeys.add("language");
  if (rule.region) supportedKeys.add("region");
  if (rule.maxIncludeDomains !== undefined || rule.forbidIncludeWithExclude) {
    supportedKeys.add("includeDomains");
  }
  if (rule.maxExcludeDomains !== undefined || rule.forbidIncludeWithExclude) {
    supportedKeys.add("excludeDomains");
  }
  const ordered = SEARCH_FILTER_KEYS.filter((key) => supportedKeys.has(key));
  if (!hasSearchFilterKeys(ordered)) {
    throw new Error(`Provider "${providerName}" search filter declaration has no supported keys`);
  }

  return {
    policy: { supportedKeys: ordered, validate },
    language: languageMapping,
    region: regionMapping,
  };
}
