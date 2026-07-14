import type { z } from 'zod';
import { zodToJsonSchema } from 'zod-to-json-schema';

/** Converts a runtime Zod schema into an inline draft-07 schema for Function Calling. */
export function toLlmJsonSchema(schema: z.ZodType): Readonly<Record<string, unknown>> {
  const converted = zodToJsonSchema(schema, {
    target: 'jsonSchema7',
    $refStrategy: 'none',
  });
  const { $schema: _draft, definitions: _definitions, ...inline } = converted;
  return inline;
}
