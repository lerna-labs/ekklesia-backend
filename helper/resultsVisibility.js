import { checkVotingWindow } from './votingWindow.js';

/**
 * True while voting is open on a Hydra ballot without provisional results.
 * Public reads must then withhold per-option results and individual choices.
 *
 * @param {{ source?: string, provisionalResultsEnabled?: boolean, votePeriodStart?: Date|string, votePeriodEnd?: Date|string }} ballot
 * @param {Date} [now]
 * @returns {boolean}
 */
export function areResultsHidden(ballot, now = new Date()) {
  return (
    ballot?.source === 'hydra' &&
    !ballot.provisionalResultsEnabled &&
    checkVotingWindow(ballot, now).ok
  );
}
