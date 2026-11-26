import { parseUciLine } from './uciParser';

describe('parseUciLine', () => {
  test('returns null for empty/blank input', () => {
    expect(parseUciLine('')).toBeNull();
    expect(parseUciLine('   ')).toBeNull();
    expect(parseUciLine(null)).toBeNull();
  });

  test('parses info line with score, depth, pv', () => {
    const r = parseUciLine('info depth 12 score cp 34 pv e2e4 e7e5');
    expect(r.type).toBe('info');
    expect(r.score).toEqual({ type: 'cp', value: 34 });
    expect(r.depth).toBe(12);
    expect(r.pv).toEqual(['e2e4', 'e7e5']);
    expect(r.multipv).toBe(1);
  });

  test('parses mate score', () => {
    const r = parseUciLine('info depth 8 score mate 3 pv e2e4');
    expect(r.score).toEqual({ type: 'mate', value: 3 });
  });

  test('parses bestmove ignoring ponder suffix', () => {
    const r = parseUciLine('bestmove e2e4 ponder e7e5');
    expect(r).toEqual({ type: 'bestmove', move: 'e2e4' });
  });

  test('parses uciok and readyok', () => {
    expect(parseUciLine('uciok')).toEqual({ type: 'uciok' });
    expect(parseUciLine('readyok')).toEqual({ type: 'readyok' });
  });

  test('returns null for unknown lines', () => {
    expect(parseUciLine('option name Threads type spin')).toBeNull();
  });

  test('handles multipv', () => {
    const r = parseUciLine('info depth 10 multipv 2 score cp 10 pv d2d4');
    expect(r.multipv).toBe(2);
  });
});