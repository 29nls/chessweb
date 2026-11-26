// Pure UCI line parser. Extracted from browserEngine so it can be tested
// independently of the Web Worker and the output pipeline.
//
// Returns a structured event object, or null for lines we don't care about.
// The browser engine wraps these events with searchId and handles throttling/
// flushing; this module only does parsing.

const RE_PV = / pv (.+)/;
const RE_SCORE = /score (cp|mate) (-?\d+)/;
const RE_DEPTH = /depth (\d+)/;
const RE_NODES = /nodes (\d+)/;
const RE_NPS = /nps (\d+)/;
const RE_TBHITS = /tbhits (\d+)/;
const RE_MULTIPV = /multipv (\d+)/;

/**
 * Parse a single UCI line.
 * @param {string} line - trimmed UCI line
 * @returns { { type: 'info', ... } | { type: 'bestmove', move: string } | { type: 'uciok' } | { type: 'readyok' } | null }
 */
export function parseUciLine(line) {
  if (!line) return null;
  const trimmed = String(line).trim();
  if (!trimmed) return null;

  if (trimmed.startsWith('info')) {
    const matchPv = trimmed.match(RE_PV);
    const matchScore = trimmed.match(RE_SCORE);
    const matchDepth = trimmed.match(RE_DEPTH);
    const matchNodes = trimmed.match(RE_NODES);
    const matchNps = trimmed.match(RE_NPS);
    const matchTbhits = trimmed.match(RE_TBHITS);
    const matchMultiPv = trimmed.match(RE_MULTIPV);

    return {
      type: 'info',
      raw: trimmed,
      score: matchScore
        ? { type: matchScore[1], value: parseInt(matchScore[2], 10) }
        : null,
      pv: matchPv ? matchPv[1].split(' ') : [],
      depth: matchDepth ? parseInt(matchDepth[1], 10) : null,
      nodes: matchNodes ? parseInt(matchNodes[1], 10) : null,
      nps: matchNps ? parseInt(matchNps[1], 10) : null,
      tbhits: matchTbhits ? parseInt(matchTbhits[1], 10) : null,
      multipv: matchMultiPv ? parseInt(matchMultiPv[1], 10) : 1,
    };
  }

  if (trimmed.startsWith('bestmove')) {
    const move = trimmed.split(' ')[1];
    return { type: 'bestmove', move };
  }

  if (trimmed === 'uciok') return { type: 'uciok' };
  if (trimmed === 'readyok') return { type: 'readyok' };

  return null;
}