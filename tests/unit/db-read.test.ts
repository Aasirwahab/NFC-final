import { describe, expect, it } from 'vitest';
import { DbReadError, readMany, readOne } from '@/lib/db/read';

describe('reading a database result', () => {
  it('returns the row, and null for a row that is not there', () => {
    expect(readOne('x', { data: { id: 1 }, error: null })).toEqual({ id: 1 });
    expect(readOne('x', { data: null, error: null })).toBeNull();
  });

  it('returns rows, and [] when there are none', () => {
    expect(readMany('x', { data: [1, 2], error: null })).toEqual([1, 2]);
    expect(readMany('x', { data: null, error: null })).toEqual([]);
    expect(readMany('x', { data: [], error: null })).toEqual([]);
  });

  it('throws a typed error on failure, even if data is also present', () => {
    const failed = { data: null, error: { message: 'connection reset' } };
    expect(() => readOne('session read', failed)).toThrow(DbReadError);
    expect(() => readMany('session read', failed)).toThrow('session read failed: connection reset');
    expect(() => readOne('x', { data: { id: 1 }, error: { message: 'boom' } })).toThrow(
      DbReadError,
    );
  });
});
