import { Ajv2020, type ErrorObject } from 'ajv/dist/2020.js';
import type { z } from 'zod';
import { toLlmJsonSchema } from '../../llm/schema.js';

export type ToolValidationResult =
  | { readonly success: true; readonly data: unknown }
  | { readonly success: false; readonly message: string };

export interface ToolInputValidator {
  readonly jsonSchema: Readonly<Record<string, unknown>>;
  parse(input: unknown): ToolValidationResult;
}

class InvalidToolJsonSchemaError extends Error {
  constructor() {
    super('Invalid tool JSON Schema');
    this.name = 'InvalidToolJsonSchemaError';
  }
}

function ajvErrorMessage(errors: readonly ErrorObject[] | null | undefined): string {
  if (!errors || errors.length === 0) return 'input: validation failed';
  return errors
    .map((error) => `${anonymousLocation(jsonPointerDepth(error.instancePath))}: ${error.keyword}`)
    .join('; ');
}

function anonymousLocation(depth: number): string {
  return `input (path depth ${depth})`;
}

function jsonPointerDepth(instancePath: string): number {
  return instancePath === '' ? 0 : instancePath.split('/').length - 1;
}

function compileAjvSchema(schema: Readonly<Record<string, unknown>>) {
  try {
    return new Ajv2020({ allErrors: true }).compile(schema);
  } catch {
    throw new InvalidToolJsonSchemaError();
  }
}

/** Adapts a Zod schema to the SDK-independent tool input validator contract. */
export function createZodValidator(schema: z.ZodTypeAny): ToolInputValidator {
  return {
    jsonSchema: toLlmJsonSchema(schema),
    parse(input) {
      const result = schema.safeParse(input);
      if (result.success) return { success: true, data: result.data };
      return {
        success: false,
        message: result.error.issues
          .map((issue) => `${anonymousLocation(issue.path.length)}: ${issue.code}`)
          .join('; '),
      };
    },
  };
}

/** Compiles a JSON Schema with the 2020-12 dialect for dynamic tool validation. */
export function createAjvValidator(schema: Readonly<Record<string, unknown>>): ToolInputValidator {
  const validate = compileAjvSchema(schema);
  return {
    jsonSchema: schema,
    parse(input) {
      if (validate(input)) return { success: true, data: input };
      return { success: false, message: ajvErrorMessage(validate.errors) };
    },
  };
}
