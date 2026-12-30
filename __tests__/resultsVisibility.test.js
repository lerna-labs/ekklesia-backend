/**
 * Public reads of a Hydra ballot without provisional results must not show
 * the split between options or a voter's choice while voting is open.
 *
 * Requires MongoDB; skips when none is reachable.
 */

import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import express from 'express';
import cookieParser from 'cookie-parser';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import mongoose from 'mongoose';
import { Ballot } from '../schema/Ballot.js';
import { Question } from '../schema/Question.js';
import { Vote } from '../schema/Vote.js';
import { Result } from '../schema/Result.js';
import proposalsRouter from '../routes/api/v0/proposals.js';
import ballotsRouter from '../routes/api/v0/ballots.js';
import votersRouter from '../routes/api/v0/voters.js';
import { readBallotResults, readProposalResult } from '../helper/resultReaders.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(__dirname, '..', '.env.development') });

const mongoUri = process.env.MONGODB_URI_TEST || process.env.MONGODB_URI || null;
const VOTER_ID = 'drep1yfd95kj6tfd95kj6tfd95kj6tfd95kj6tfd95kj6tfd95kshgzrcx';
const JWT_SECRET = 'results-visibility-test-secret-0123456789';
const HOUR = 60 * 60 * 1000;

const CASES = [
  { name: 'Hydra, provisional off, open', source: 'hydra', provisional: false, hidden: true },
  { name: 'Hydra, provisional on, open', source: 'hydra', provisional: true, hidden: false },
  {
    name: 'Hydra, provisional off, ended',
    source: 'hydra',
    provisional: false,
    ended: true,
    hidden: false,
  },
  { name: 'legacy, open', source: 'legacy', provisional: false, hidden: false },
];

let mongoReady = false;
let previousSecret;
const fixtures = new Map();

const app = express();
app.use(cookieParser());
app.use('/proposals', proposalsRouter);
app.use('/ballots', ballotsRouter);
app.use('/voters', votersRouter);

async function seed({ name, source, provisional, ended }) {
  const now = Date.now();
  const end = new Date(ended ? now - HOUR : now + HOUR);
  const ballot = await Ballot.create({
    title: `Test results visibility: ${name}`,
    description: 'Results visibility',
    voterType: 'drep',
    voterDescription: 'Test voters',
    votePeriodStart: new Date(now - 2 * HOUR),
    votePeriodEnd: end,
    proposalPeriodStart: new Date(now - 3 * HOUR),
    proposalPeriodEnd: new Date(now - 2 * HOUR),
    voteAuthorityId: 'test-authority',
    voteAuthorityAddress: 'addr_test_authority',
    status: ended ? 'closed' : 'live',
    source,
    provisionalResultsEnabled: provisional,
  });
  const base = { ballotId: ballot._id, description: 'Test', requireAnswer: true };
  const choice = await Question.create({
    ...base,
    title: 'Choice',
    voteType: 'choice',
    voteOptions: [
      { id: 1, cost: 1, label: 'Yes' },
      { id: 2, cost: 1, label: 'No' },
    ],
  });
  const scale = await Question.create({
    ...base,
    title: 'Scale',
    voteType: 'scale',
    voteOptions: [
      { id: 1, cost: 1, label: '1' },
      { id: 5, cost: 1, label: '5' },
    ],
  });
  for (const [proposal, value] of [
    [choice, 2],
    [scale, 4],
  ]) {
    await Vote.create({
      ballotId: ballot._id,
      proposalId: proposal._id,
      userId: VOTER_ID,
      vote: [value],
      submittedVote: [value],
      submittedAt: new Date(),
    });
  }
  const results = [{ id: 2, label: 'No', count: 1, votingPower: 1 }];
  await Result.create({
    proposalId: choice._id,
    ballotId: ballot._id,
    ballotSource: source,
    results,
    resultsByGroup: { drep: { results, totalVotes: 1 } },
    participatingAbstainers: { voterCount: { drep: 0 } },
  });
  return { ballot, choice, scale };
}

const runDescribe = mongoUri ? describe : describe.skip;
runDescribe('results visibility while voting is open', () => {
  beforeAll(async () => {
    previousSecret = process.env.JWT_SECRET;
    process.env.JWT_SECRET = JWT_SECRET;
    try {
      await mongoose.connect(mongoUri, { serverSelectionTimeoutMS: 2000 });
      mongoReady = true;
    } catch (err) {
      console.warn(`[resultsVisibility] skipping: MongoDB unreachable (${err.message})`);
      return;
    }
    for (const c of CASES) fixtures.set(c.name, await seed(c));
  }, 30_000);

  afterAll(async () => {
    if (previousSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previousSecret;
    if (!mongoReady) return;
    try {
      for (const { ballot } of fixtures.values()) {
        await Result.deleteMany({ ballotId: ballot._id });
        await Vote.deleteMany({ ballotId: ballot._id });
        await Question.deleteMany({ ballotId: ballot._id });
        await Ballot.deleteMany({ _id: ballot._id });
      }
    } finally {
      await mongoose.disconnect();
    }
  });

  describe.each(CASES)('$name', ({ name, hidden }) => {
    const maybeTest = (title, fn) =>
      test(title, async () => {
        if (!mongoReady) return;
        await fn(fixtures.get(name));
      });

    const marker = hidden ? true : undefined;

    maybeTest('proposal detail', async ({ choice }) => {
      const { body } = await request(app).get(`/proposals/${choice._id}`).expect(200);
      expect(body.resultsHidden).toBe(marker);
      expect(body.totalVotes).toBe(1);
      if (hidden) expect(body.results).toBeNull();
      else expect(body.results).toHaveLength(1);
    });

    maybeTest('proposal results', async ({ choice }) => {
      const { body } = await request(app).get(`/proposals/${choice._id}/results`).expect(200);
      expect(body.resultsHidden).toBe(marker);
      expect(body.totalVotes).toBe(1);
      expect(body.results.map((r) => r.count)).toEqual(hidden ? [] : [0, 1]);
    });

    maybeTest('grouped results, stored and computed', async ({ choice, scale }) => {
      for (const proposal of [choice, scale]) {
        const { body } = await request(app)
          .get(`/proposals/${proposal._id}/results/grouped`)
          .expect(200);
        expect(body.resultsHidden).toBe(marker);
        const [group] = Object.values(body.groups);
        expect(group.totalVotes).toBe(1);
        expect(group.results).toHaveLength(hidden ? 0 : 1);
      }
    });

    maybeTest('ballot proposal list', async ({ ballot }) => {
      const { body } = await request(app).get(`/ballots/${ballot._id}/proposals/`).expect(200);
      const byTitle = Object.fromEntries(body.data.map((p) => [p.title, p]));
      for (const p of body.data) {
        expect(p.resultsHidden).toBe(marker);
        expect(p.voteCount).toBe(1);
        expect(p).not.toHaveProperty('validVotes');
      }
      if (hidden) {
        expect(byTitle.Choice.result).toBeNull();
        expect(byTitle.Scale.result).toBeNull();
      } else {
        expect(byTitle.Choice.result.results).toHaveLength(1);
        expect(byTitle.Scale.result.median).toBe(4);
      }
    });

    maybeTest('voter detail, anonymous and own', async ({ ballot }) => {
      const choicesFor = async (cookie) => {
        const req = request(app).get(`/voters/${VOTER_ID}`);
        const res = await (cookie ? req.set('Cookie', cookie) : req).expect(200);
        const entry = res.body.votes.find((b) => b._id === String(ballot._id));
        const byTitle = Object.fromEntries(entry.proposals.map((p) => [p.title, p]));
        return { res, choice: byTitle.Choice };
      };

      const anonymous = await choicesFor();
      expect(anonymous.choice.vote).toEqual(hidden ? [] : ['No']);
      expect(anonymous.choice.resultsHidden).toBe(marker);

      const token = jwt.sign({ userId: VOTER_ID }, JWT_SECRET, { algorithm: 'HS256' });
      const own = await choicesFor(`token=${token}`);
      expect(own.choice.vote).toEqual(['No']);
      expect(own.choice.resultsHidden).toBeUndefined();
      expect(own.res.headers['cache-control']).toBe('no-store');
    });

    maybeTest('v1 result readers', async ({ ballot, choice }) => {
      const one = await readProposalResult(String(choice._id));
      const all = await readBallotResults(String(ballot._id));
      for (const row of [one.data, ...all.data]) {
        expect(row.resultsHidden).toBe(marker);
        expect(row.results).toHaveLength(hidden ? 0 : 1);
        expect(Object.keys(row.resultsByGroup)).toHaveLength(hidden ? 0 : 1);
        if (hidden) expect(row.participatingAbstainers).toBeNull();
      }
    });
  });
});
