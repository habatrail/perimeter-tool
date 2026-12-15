// Small pure UI helpers: load tickets and skipped-entity messages.

// Latest-only guard for async loads: take a token with next() before awaiting,
// and apply the result only if isCurrent(token) still holds afterwards.
export function createTicket() {
  let n = 0;
  return { next: () => ++n, isCurrent: (t) => t === n };
}

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

// Keys with their own explanation; anything else is listed as unsupported.
const SPECIAL = {
  PAPER_SPACE: n => `Skipped ${plural(n, 'paper space entity', 'paper space entities')}. Only model space geometry is measured.`,
  SPLINE_WEIGHTS_UNKNOWN: n => `Skipped ${plural(n, 'spline whose weights could not be read', 'splines whose weights could not be read')}, so ${n === 1 ? 'its length is' : 'their lengths are'} not in the total. Re-save the DXF with entity handles to include ${n === 1 ? 'it' : 'them'}.`,
  POLYLINE_MESH: n => `Skipped ${plural(n, 'polyface or mesh polyline', 'polyface or mesh polylines')} (3D surfaces, not cut paths).`,
};

export function describeSkipped(skipped, kind) {
  const msgs = [];
  const entries = Object.entries(skipped || {}).filter(([k]) => !(kind === 'pdf' && k === 'IMAGE'));
  const generic = entries.filter(([k]) => !SPECIAL[k]);
  if (generic.length) {
    msgs.push({ text: 'Skipped unsupported entities: ' + generic.map(([k, n]) => `${k} (${n})`).join(', ') + '.' });
  }
  for (const [k, n] of entries) if (SPECIAL[k]) msgs.push({ text: SPECIAL[k](n) });
  return msgs;
}
