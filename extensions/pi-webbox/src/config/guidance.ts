/**
 * The guidance fields a user may override in `config.json`.
 *
 * The runtime invariants live in the schema, so one pass enforces them and the
 * config file's salvage rule decides what a violation costs: a field must be
 * non-empty (no trimming — a whitespace-only override is a valid, if odd,
 * choice), and a guideline list must be non-empty with non-empty entries. A
 * bad entry costs the whole list, never half of it, because salvage deletes an
 * array at the field that holds it rather than at the bad index.
 */

import { type Static, Type } from "typebox";

/**
 * The overridable prompt surface of one tool: `additionalProperties: true` lets
 * a consumer wrapper carry sibling keys without them leaking in here.
 */
export const GuidanceFieldsSchema = Type.Object(
  {
    promptSnippet: Type.Optional(Type.String({ minLength: 1 })),
    promptGuidelines: Type.Optional(Type.Array(Type.String({ minLength: 1 }), { minItems: 1 })),
    description: Type.Optional(Type.String({ minLength: 1 })),
  },
  { additionalProperties: true },
);

export type GuidanceFields = Static<typeof GuidanceFieldsSchema>;
