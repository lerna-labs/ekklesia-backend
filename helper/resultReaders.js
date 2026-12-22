// Shared read-side logic for results. Used by both the anonymous
// /api/v1/results/* routes (frontend-facing) and the API-key-gated
// /api/v1/public/results/* routes (integrator-facing).
//
// Both readers accept either the canonical Mongo `_id` or the upstream
// `proposalSource.externalBallotId` / `externalProposal.id` set by the
// proposals module at import time. The `canonical` field in the
// returned data carries the resolved `_id` so callers can populate the
// JSON `canonical` field and `Link: rel=canonical` header.

import { Result } from '../schema/Result.js';
import { Question } from '../schema/Question.js';
import { Ballot } from '../schema/Ballot.js';
import { resolveBallot, resolveProposal } from './idResolver.js';
import { areResultsHidden } from './resultsVisibility.js';

const VISIBILITY_FIELDS = {
  source: 1,
  provisionalResultsEnabled: 1,
  votePeriodStart: 1,
  votePeriodEnd: 1,
};

/**
 * Shape a single Result doc for wire response. Currently a passthrough
 * after stripping Mongo internals; exposed as a seam so future field
 * normalization (label localization, rounding, etc.) lives in one place.
 */
export function serializeResult(doc, { hidden = false } = {}) {
  if (!doc) return null;
  const { __v, ...rest } = doc;
  if (!hidden) return rest;
  return {
    ...rest,
    results: [],
    resultsByGroup: {},
    certifiedResults: null,
    certifiedResultsByGroup: null,
    participatingAbstainers: null,
    hydraEvidenceCid: null,
    hydraResultsCid: null,
    resultsHidden: true,
  };
}

export async function readBallotResults(ballotId) {
  const resolved = await resolveBallot(ballotId, {
    selectFields: VISIBILITY_FIELDS,
  });
  if (!resolved) {
    return { error: { status: 404, message: 'Ballot not found' } };
  }
  if (resolved.ambiguous) {
    return {
      error: {
        status: 409,
        code: 'ID_COLLISION',
        message: 'External ballot id matches multiple ballots; use the canonical _id',
        candidates: resolved.ambiguous,
      },
    };
  }
  const canonicalId = resolved.doc._id;
  const proposals = await Question.find({ ballotId: canonicalId }, { _id: 1 }).lean();
  const ids = proposals.map((p) => p._id);
  const results = await Result.find({ proposalId: { $in: ids } }).lean();
  const hidden = areResultsHidden(resolved.doc);
  return {
    data: results.map((row) => serializeResult(row, { hidden })),
    canonical: { id: String(canonicalId), source: resolved.source },
  };
}

export async function readProposalResult(proposalId) {
  const resolved = await resolveProposal(proposalId, {
    selectFields: { _id: 1, ballotId: 1 },
  });
  if (!resolved) {
    return { error: { status: 404, message: 'Proposal not found' } };
  }
  if (resolved.ambiguous) {
    return {
      error: {
        status: 409,
        code: 'ID_COLLISION',
        message: 'External proposal id matches multiple proposals; use the canonical _id',
        candidates: resolved.ambiguous,
      },
    };
  }
  const canonicalId = resolved.doc._id;
  const row = await Result.findOne({ proposalId: canonicalId }).lean();
  if (!row) return { error: { status: 404, message: 'No results yet' } };
  const ballot = await Ballot.findById(resolved.doc.ballotId, VISIBILITY_FIELDS).lean();
  return {
    data: serializeResult(row, { hidden: areResultsHidden(ballot) }),
    canonical: { id: String(canonicalId), source: resolved.source },
  };
}
