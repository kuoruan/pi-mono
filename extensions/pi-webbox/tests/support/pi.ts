/**
 * The test host: a mock `pi` adapter and tool/command ctx shared by the suites
 * that drive the extension's registrations.
 *
 * Trimmed from upstream's `@juicesharp/rpiv-test-utils` (MIT, juicesharp) to the
 * surface this package actually reads: `registerTool`, `registerCommand`, and
 * the `hasUI` / `ui.select` / `ui.input` / `ui.notify` members of the command
 * ctx. Member shapes are declared precisely so SDK drift fails at compile time;
 * each crossing into the SDK's full type is one boundary cast.
 */

import type {
  ExtensionAPI,
  ExtensionCommandContext,
  ExtensionToolContext,
  ExtensionUIContext,
  RegisteredCommand,
  ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { vi, type MockedFunction } from "vitest";

export interface CapturedPi {
  tools: Map<string, ToolDefinition>;
  commands: Map<string, Omit<RegisteredCommand, "name" | "sourceInfo">>;
}

export interface MockPi {
  pi: ExtensionAPI;
  captured: CapturedPi;
}

export function createMockPi(): MockPi {
  const captured: CapturedPi = { tools: new Map(), commands: new Map() };

  const pi = {
    registerTool: vi.fn<(tool: ToolDefinition) => void>((tool) => {
      captured.tools.set(tool.name, tool);
    }),
    registerCommand: vi.fn<
      (name: string, command: Omit<RegisteredCommand, "name" | "sourceInfo">) => void
    >((name, command) => {
      captured.commands.set(name, command);
    }),
  } as unknown as ExtensionAPI;

  return { pi, captured };
}

/** Options for {@link createMockCtx}. */
export interface MockCtxOptions {
  hasUI?: boolean;
}

/**
 * A ctx whose prompt surfaces are vitest mocks: the tests script them with
 * `mockResolvedValueOnce` and read their calls, so the mock is part of the type
 * rather than something every suite casts into place.
 */
export interface MockCtx extends ExtensionToolContext {
  ui: ExtensionUIContext & {
    select: MockedFunction<ExtensionUIContext["select"]>;
    input: MockedFunction<ExtensionUIContext["input"]>;
    notify: MockedFunction<ExtensionUIContext["notify"]>;
  };
}

/**
 * A ctx satisfying both the tool `execute()` slot and the command handler: the
 * extension only reads `hasUI` and the prompt surfaces, so the returned
 * mocks are what the `/webbox` tests script with `mockResolvedValueOnce`.
 *
 * @param options - The `hasUI` flag the command flow branches on.
 * @returns A fresh ctx whose prompt surfaces are vitest mocks.
 */
export function createMockCtx(options: MockCtxOptions = {}): MockCtx {
  const ui = {
    select: vi.fn<ExtensionUIContext["select"]>(async () => undefined),
    input: vi.fn<ExtensionUIContext["input"]>(async () => undefined),
    notify: vi.fn<ExtensionUIContext["notify"]>(),
  };

  return {
    hasUI: options.hasUI ?? false,
    cwd: "/tmp/pi-webbox-test-cwd",
    ui,
  } as unknown as MockCtx;
}

/**
 * Runs the `/webbox` command handler against a captured registration.
 *
 * @param captured - The registered command set.
 * @param args - The command argument string.
 * @param ctx - The mock command context.
 */
export async function runWebboxCommand(
  captured: CapturedPi,
  args: string,
  ctx: MockCtx,
): Promise<void> {
  await captured.commands.get("webbox")?.handler(args, ctx as unknown as ExtensionCommandContext);
}

/**
 * Scripts the next `select` prompts by provider label, tolerating the readiness
 * suffix the picker appends (`Brave (no API key)`, `One (configured)`).
 *
 * @param ctx - The ctx whose `select` is being scripted.
 * @param labels - One provider label per prompt, or `undefined` to cancel.
 */
export function answerSelects(ctx: MockCtx, ...labels: Array<string | undefined>): void {
  for (const label of labels) {
    ctx.ui.select.mockImplementationOnce(async (_title: string, choices: string[]) => {
      if (label === undefined) return undefined;
      const choice = choices.find(
        (candidate) => candidate === label || candidate.startsWith(`${label} (`),
      );
      if (choice === undefined) {
        throw new Error(`No select choice matching "${label}" in: ${choices.join(", ")}`);
      }
      return choice;
    });
  }
}
