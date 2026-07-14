import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  createAjvValidator,
  createZodValidator,
} from '../../../src/core/tool-registry/validator.js';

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
});
