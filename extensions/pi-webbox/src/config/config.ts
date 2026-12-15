/**
 * Where this extension's config lives, and the one typed reader/writer over it.
 * The file is global only; the read path never throws.
 */

import { join } from "node:path";

import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { Value } from "typebox/value";

import { loadJsonFile, saveJsonFile } from "./json-file.ts";
import { salvageConfig } from "./salvage.ts";
import { type WebToolsConfig, WebToolsConfigSchema } from "./schema.ts";

const EXTENSION_DIR_NAME = "webbox";
const CACHE_DIR_NAME = "cache";
const CONTENT_DIR_NAME = "content";
const PROVIDERS_DIR_NAME = "providers";
const CONFIG_FILE_NAME = "config.json";

/** The directories one extension root owns, resolved once per load. */
export interface WebboxPaths {
  rootDir: string;
  configFile: string;
  providersDir: string;
  cacheDir: string;
}

/** Environment view used by credential resolution; defaults to `process.env`. */
export type ConfigEnvironment = Readonly<Record<string, string | undefined>>;

/** The config reader/writer one load owns. */
export interface ConfigStore {
  readonly paths: WebboxPaths;
  readonly env: ConfigEnvironment;
  read(): WebToolsConfig;
  write(config: WebToolsConfig): boolean;
}

/**
 * The directory this extension owns inside the agent dir, holding the config
 * file and the provider modules.
 *
 * @returns `<agent-dir>/webbox`.
 */
export function getExtensionDir(): string {
  return join(getAgentDir(), EXTENSION_DIR_NAME);
}

export function resolveWebboxPaths(rootDir: string = getExtensionDir()): WebboxPaths {
  return {
    rootDir,
    configFile: join(rootDir, CONFIG_FILE_NAME),
    providersDir: join(rootDir, PROVIDERS_DIR_NAME),
    cacheDir: join(rootDir, CACHE_DIR_NAME, CONTENT_DIR_NAME),
  };
}

/**
 * The absolute config path for the current environment.
 *
 * @param rootDir - Extension root override; defaults to `<agent-dir>/webbox`.
 * @returns `<agent-dir>/webbox/config.json`.
 */
export function getConfigPath(rootDir?: string): string {
  return resolveWebboxPaths(rootDir).configFile;
}

/**
 * Reads a config file with fail-soft salvage.
 *
 * @param path - Absolute config file path.
 * @returns The parsed config, or `{}` when missing or unusable.
 */
function readConfigFile(path: string): WebToolsConfig {
  const raw = loadJsonFile(path);
  if (Value.Check(WebToolsConfigSchema, raw)) return raw;
  return salvageConfig(raw) ?? {};
}

/**
 * Writes a config file atomically.
 *
 * @param path - Absolute config file path.
 * @param config - Config value to persist.
 * @returns Whether the write succeeded.
 */
function writeConfigFile(path: string, config: WebToolsConfig): boolean {
  return saveJsonFile(path, config);
}

/**
 * Creates a config store over one root directory and environment view.
 *
 * @param options - Root override and environment view.
 * @returns The store.
 */
export function createConfigStore(
  options: {
    rootDir?: string;
    env?: ConfigEnvironment;
  } = {},
): ConfigStore {
  const env = options.env ?? process.env;
  const paths = resolveWebboxPaths(options.rootDir);
  return {
    paths,
    env,
    read: () => readConfigFile(paths.configFile),
    write: (config) => writeConfigFile(paths.configFile, config),
  };
}

/**
 * Reads the config from an explicit store, or from the production default.
 *
 * @param store - Store to read; defaults to the current environment's store.
 * @returns The parsed config.
 */
export function readConfig(store?: ConfigStore): WebToolsConfig {
  return (store ?? defaultConfigStore()).read();
}

/**
 * Writes the config through an explicit store, or the production default.
 *
 * @param config - Config value to persist.
 * @param store - Store to write; defaults to the current environment's store.
 * @returns Whether the write succeeded.
 */
export function writeConfig(config: WebToolsConfig, store?: ConfigStore): boolean {
  return (store ?? defaultConfigStore()).write(config);
}

function defaultConfigStore(): ConfigStore {
  return createConfigStore();
}
