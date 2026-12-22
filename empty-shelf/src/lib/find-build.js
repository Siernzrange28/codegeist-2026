'use strict';

// Read-only answer for the Rovo agent and MCP: what to pull for a run, given the bins that are really empty.
// The same reader and solver as the page. It never writes to Jira or storage.
const { InputError, getShelfState } = require('./jira');
const { isCloset } = require('./closet');
const {
  COUPLING16,
  PIPE_SIZE,
  createInitialState,
  evaluateState,
  findCatalogBin,
  fmt16,
  fmtSignedUsd,
  fmtUsd,
  mathText,
} = require('./solver');

const MAX_REQUEST = 300;

const ASK = {
  none: 'No length found. Ask how many inches the run is.',
  need_length: 'That is a pipe size, not a length. Ask how many inches long the run is.',
  choose: 'More than one length was given. Ask which one.',
  invalid: 'The length could not be read. Ask for it again in inches.',
  metric: 'The shelf is in inches. Ask for the length in inches.',
  range: 'That length is outside what this shelf can build. Ask for the length again.',
  other_pipe: `This shelf only has ${PIPE_SIZE} inch pipe. Do not build it from this shelf.`,
};

const readEmptyBins = (text, shelfBins) => {
  if (text === undefined || text === null || text === '') return [];
  if (typeof text !== 'string') throw new InputError('emptyBins must be text, for example "3, close".');
  return text
    .split(/[,;\n]/)
    .map((part) => part.replace(/["”]|\b(?:inch|inches|in)\b|\bbins?\b/gi, '').trim())
    .filter((part) => part && !/^none$/i.test(part))
    .map((part) => {
      // A length wins over a bin name here: "the 3 bin" means the 3 inch one.
      const bin = shelfBins.find((b) => b.label === part.toLowerCase()) ?? findCatalogBin(part, shelfBins);
      if (!bin) {
        const known = shelfBins.map((b) => b.label).join(', ');
        throw new InputError(`Unknown bin "${part.slice(0, 20)}". Bins on this shelf: ${known}.`);
      }
      return bin.label;
    });
};

const describe = (build, priceCents, bins) =>
  build && {
    pull: build.pieces.map((p) => p.label),
    from_bins: [...new Set(build.pieces.map((p) => bins.find((b) => b.label === p.label).binId))],
    couplings: build.joints,
    total_inches: fmt16(build.total),
    math: mathText(build, COUPLING16),
    price: fmtUsd(priceCents),
  };

const findBuild = async ({ request, emptyBins, projectKey } = {}) => {
  if (typeof request !== 'string' || !request.trim()) {
    throw new InputError('Give what the customer said, for example "I need a 20 inch run".');
  }
  if (request.length > MAX_REQUEST) throw new InputError(`Keep the request under ${MAX_REQUEST} characters.`);
  const state = createInitialState();
  let loaded = false;
  if (projectKey) {
    const shared = await getShelfState({ projectKey });
    if (isCloset(shared.bins)) {
      return {
        status: 'no_pipe_here',
        ask: 'This project shows an IT supply closet. There is no pipe on it, so there is no build to give.',
        items: shared.bins.map((bin) => ({
          item: bin.label,
          bin: bin.binId,
          system_says: bin.recordedStock,
          marked_empty: bin.observedStatus !== 'stocked',
        })),
      };
    }
    loaded = shared.loaded;
    state.bins = shared.bins.map((bin) => ({ ...bin }));
  }
  const saidEmpty = readEmptyBins(emptyBins, state.bins);
  const flagged = state.bins.filter((b) => b.observedStatus !== 'stocked').map((b) => b.label);
  for (const bin of state.bins) {
    if (saidEmpty.includes(bin.label)) bin.observedStatus = 'empty_unverified';
  }
  state.requestText = request;

  const result = evaluateState(state);
  const shelf = {
    pipe: `${PIPE_SIZE} inch`,
    demo_data: !loaded,
    shelf_source: projectKey ? 'shared shelf in this Jira project' : 'demo shelf at its starting stock',
    skipped_bins: result.excludedLabels,
    already_flagged_in_jira: projectKey ? flagged : null,
  };
  if (!result.parsed) {
    const { status, options } = result.request;
    return {
      ...shelf,
      status,
      ask: ASK[status] ?? ASK.invalid,
      lengths_heard: options.map((o) => `${fmt16(o.n16)} inches`),
    };
  }

  const { best, priceCents, under, underPriceCents, over, overPriceCents } = result.current;
  const target = { ...shelf, needed_inches: fmt16(result.parsed.n16), rounded: result.parsed.rounded };
  if (!best) {
    return {
      ...target,
      status: 'no_exact_fit',
      closest_short: describe(under, underPriceCents, state.bins) || null,
      closest_over: describe(over, overPriceCents, state.bins) || null,
    };
  }
  return {
    ...target,
    status: 'exact',
    build: describe(best, priceCents, state.bins),
    instead_of: result.delta
      ? { build: result.delta.baselineBuild, price_difference: fmtSignedUsd(result.delta.priceDiffCents) }
      : null,
  };
};

module.exports = { findBuild };
