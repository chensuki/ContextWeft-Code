import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  createAjvValidator,
  createZodValidator,
} from '../../../src/core/tool-registry/validator.js';

function captureCompileError(schema: Readonly<Record<string, unknown>>): Error {
  try {
    createAjvValidator(schema);
  } catch (error) {
    if (error instanceof Error) return error;
    throw new Error('Expected validator compilation to throw an Error');
  }
  throw new Error('Expected validator compilation to fail');
}

describe('ToolInputValidator', () => {
  it('exposes the same parse contract for Zod and JSON Schema', () => {
    const zod = createZodValidator(z.object({ value: z.string() }));
    const ajv = createAjvValidator({
      type: 'object',
      properties: { value: { type: 'string' } },
      required: ['value'],
      additionalProperties: false,
    });

    expect(zod.parse({ value: 'ok' })).toEqual({ success: true, data: { value: 'ok' } });
    expect(ajv.parse({ value: 'ok' })).toEqual({ success: true, data: { value: 'ok' } });
    expect(zod.parse({ value: 1 })).toEqual({
      success: false,
      message: 'input (path depth 1): invalid_type',
    });
    expect(ajv.parse({ value: 1 })).toEqual({
      success: false,
      message: 'input (path depth 1): type',
    });
    expect(ajv.jsonSchema).toMatchObject({ type: 'object' });
  });

  it('does not expose Zod dynamic object keys or values in validation errors', () => {
    const secretKey = 'path-secret-123';
    const secretValue = 'value-secret-456';
    const validator = createZodValidator(z.record(z.number()));

    const result = validator.parse({ [secretKey]: secretValue });

    expect(result.success).toBe(false);
    if (result.success) throw new Error('Expected Zod validation to fail');
    expect(result.message).toBe('input (path depth 1): invalid_type');
    expect(result.message).not.toContain(secretKey);
    expect(result.message).not.toContain(secretValue);
  });

  it('does not expose AJV additional property keys or values in validation errors', () => {
    const secretKey = 'path-secret-789';
    const secretValue = 'value-secret-012';
    const validator = createAjvValidator({
      type: 'object',
      additionalProperties: { type: 'number' },
    });

    const result = validator.parse({ [secretKey]: secretValue });

    expect(result.success).toBe(false);
    if (result.success) throw new Error('Expected AJV validation to fail');
    expect(result.message).toBe('input (path depth 1): type');
    expect(result.message).not.toContain(secretKey);
    expect(result.message).not.toContain(secretValue);
  });

  it('sanitizes AJV compilation errors from unknown dynamic formats', () => {
    const secret = 'format-secret-345';
    const schema = { type: 'string', format: secret };

    const error = captureCompileError(schema);

    expect(error.name).toBe('InvalidToolJsonSchemaError');
    expect(error.message).toBe('Invalid tool JSON Schema');
    expect(Object.hasOwn(error, 'cause')).toBe(false);
    expect(error.message).not.toContain(secret);
    expect(error.message).not.toContain(JSON.stringify(schema));
  });

  it('sanitizes AJV compilation errors from invalid dynamic patterns', () => {
    const secret = 'pattern-secret-678';
    const schema = { type: 'string', pattern: `[${secret}` };

    const error = captureCompileError(schema);

    expect(error.name).toBe('InvalidToolJsonSchemaError');
    expect(error.message).toBe('Invalid tool JSON Schema');
    expect(Object.hasOwn(error, 'cause')).toBe(false);
    expect(error.message).not.toContain(secret);
    expect(error.message).not.toContain(JSON.stringify(schema));
  });

  it('returns Zod data after defaults and transforms are applied', () => {
    const validator = createZodValidator(
      z.object({ count: z.string().default('2').transform(Number) }),
    );

    expect(validator.parse({})).toEqual({ success: true, data: { count: 2 } });
  });

  it('does not coerce, add defaults, remove properties, or mutate AJV input', () => {
    const validator = createAjvValidator({
      type: 'object',
      properties: { count: { type: 'number', default: 7 } },
      additionalProperties: false,
    });
    const missingDefault: Record<string, unknown> = {};
    const invalidInput = { count: '3', extra: 'kept' };
    const snapshot = { ...invalidInput };

    expect(validator.parse(missingDefault)).toEqual({ success: true, data: {} });
    expect(missingDefault).toEqual({});
    expect(validator.parse(invalidInput).success).toBe(false);
    expect(invalidInput).toEqual(snapshot);
  });
});
