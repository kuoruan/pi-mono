/**
 * A `/webbox config` draft: the config being edited, with provider entries
 * updated through the same base-URL rules and proto-safe map writes that the
 * file format requires. The interactive flow reads intermediate values from
 * here and calls `build()` once the choices are complete.
 */

import type { BaseUrlSpec, ProviderTool } from "#src/catalog/types.ts";
import { applyBaseUrlEdit, configuredBaseUrlEntry } from "#src/config/base-urls.ts";
import { isNullOrUndef } from "#src/support/values.ts";

import type { WebToolsConfig } from "./schema.ts";

/**
 * Writes one provider entry into a config map, copying it first so callers
 * never mutate a stored config in place. A provider named `__proto__` lands as
 * an own property through `defineProperty`, not assignment.
 *
 * @param map - The map being edited.
 * @param name - The provider whose entry changes.
 * @param value - The entry to store, or `undefined` to remove it.
 * @returns The edited copy.
 */
export function updateProviderEntry<T extends Record<string, unknown>>(
  map: T,
  name: string,
  value: T[string] | undefined,
): T {
  const next: T = { ...map };
  if (value === undefined) delete next[name];
  else
    Object.defineProperty(next, name, {
      value,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  return next;
}

/** Slot values staged for the final write. */
type DraftSlotValue = string | string[] | null;

interface DraftSlots {
  search?: string | string[] | null;
  fetch?: string | string[] | null;
  answer?: string | null;
}

/** A mutable draft of one config, with provider-entry edits applied. */
export class ConfigDraft {
  private config: WebToolsConfig;
  private readonly slots: DraftSlots = {};

  private constructor(current: WebToolsConfig) {
    this.config = current;
  }

  /**
   * Starts a draft from the parsed config.
   *
   * @param current - The config on disk at load time.
   * @returns A draft reading from that config.
   */
  static from(current: WebToolsConfig): ConfigDraft {
    return new ConfigDraft(current);
  }

  /**
   * The current intermediate config, for prompt-time readiness checks.
   *
   * @returns The config with provider-entry edits applied so far.
   */
  get current(): WebToolsConfig {
    return this.config;
  }

  /**
   * Stages one slot's selected provider value.
   *
   * @param tool - The slot being written.
   * @param value - Provider name, ordered chain, or `null` for disabled.
   */
  setSlot(tool: "search" | "fetch", value: string | string[] | null): void;
  setSlot(tool: "answer", value: string | null): void;
  setSlot(tool: ProviderTool, value: DraftSlotValue): void {
    if (tool === "answer") {
      if (Array.isArray(value)) {
        throw new TypeError("answer provider must be a single provider or null");
      }
      this.slots.answer = value;
      return;
    }
    this.slots[tool] = value;
  }

  /**
   * Writes or clears one provider's API key.
   *
   * @param providerName - The provider whose key changes.
   * @param value - The key to store, or `undefined` to remove it.
   */
  setApiKey(providerName: string, value: string | undefined): void {
    this.config = {
      ...this.config,
      apiKeys: updateProviderEntry(this.config.apiKeys ?? {}, providerName, value),
    };
  }

  /**
   * Writes or clears one provider's base URL for a scope.
   *
   * @param providerName - The provider whose URL changes.
   * @param spec - The provider's declared base-URL form.
   * @param scope - The capability being written, or `undefined` for the provider's own.
   * @param value - The URL to store, or `undefined` to remove it.
   */
  setBaseUrl(
    providerName: string,
    spec: BaseUrlSpec | undefined,
    scope: ProviderTool | undefined,
    value: string | undefined,
  ): void {
    this.config = {
      ...this.config,
      baseUrls: updateProviderEntry(
        this.config.baseUrls ?? {},
        providerName,
        applyBaseUrlEdit(configuredBaseUrlEntry(this.config, providerName), spec, scope, value),
      ),
    };
  }

  /**
   * Produces the config to persist, merging staged slots over any object-form
   * provider selection the file already held.
   *
   * @returns The built config.
   */
  build(): WebToolsConfig {
    if (Object.keys(this.slots).length === 0) return this.config;
    const existing =
      typeof this.config.provider === "object" &&
      !isNullOrUndef(this.config.provider) &&
      !Array.isArray(this.config.provider)
        ? this.config.provider
        : {};
    return {
      ...this.config,
      provider: { ...existing, ...this.slots },
    };
  }
}
