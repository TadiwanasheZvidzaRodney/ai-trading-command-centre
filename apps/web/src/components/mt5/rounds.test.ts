import { it, expect } from 'vitest';
import { batches } from './Automatic';
it('keeps round boundaries and does not insert an empty round', () => {
  const ids = Array.from({ length: 61 }, (_, i) => i);
  expect(batches([])).toEqual([]);
  expect(batches(ids.slice(0, 60)).map((g) => g.length)).toEqual([30, 30]);
  expect(batches(ids).map((g) => g.length)).toEqual([30, 30, 1]);
  expect(batches(ids).flat()).toEqual(ids);
});
