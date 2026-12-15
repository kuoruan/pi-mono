/**
 * Identity theme: every styling hook returns its text unchanged, so render
 * assertions compare plain strings instead of ANSI. Vendored from upstream's
 * `@juicesharp/rpiv-test-utils` (MIT, juicesharp).
 */

import type { Theme } from "@earendil-works/pi-coding-agent";

export interface MockTheme {
  fg: (color: string, text: string) => string;
  bg: (color: string, text: string) => string;
  bold: (text: string) => string;
  strikethrough: (text: string) => string;
}

export function makeTheme(overrides: Partial<MockTheme> = {}): Theme {
  const theme: MockTheme = {
    fg: (_color, text) => text,
    bg: (_color, text) => text,
    bold: (text) => text,
    strikethrough: (text) => text,
    ...overrides,
  };
  return theme as unknown as Theme;
}
