/**
 * The API behind CloudFront:
 * - POST /api/explain: "Why this pick?". Answers are cached by position.
 * - POST /api/tournament: starts a simulated tournament for a finished draft; GET /api/tournament/{id} polls it.
 * DynamoDB counters cap spend: per visitor per day and for the whole site per day, separately for each.
 */

import { createHash } from 'node:crypto';
import { AnthropicBedrock } from '@anthropic-ai/bedrock-sdk';
import { ConditionalCheckFailedException, DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { InvokeCommand, LambdaClient } from '@aws-sdk/client-lambda';
import { DynamoDBDocumentClient, GetCommand, PutCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import type { APIGatewayProxyEventV2, APIGatewayProxyResultV2 } from 'aws-lambda';
import { loadSet, type RawSet, type SetData } from '../src/advisor/data';
import TRK from '../public/data/TRK.json';
import { adviceFor, BadRequest, describe, parseRequest, PROMPT_VERSION, SYSTEM } from './explain';
import { parseTournament } from './tournament';

const SETS: Record<string, SetData> = { TRK: loadSet(TRK as unknown as RawSet) };
const TABLE = process.env.TABLE_NAME!;
const MODEL = process.env.MODEL_ID ?? 'global.anthropic.claude-haiku-4-5-20251001-v1:0';
const DAILY_CAP = Number(process.env.DAILY_CAP ?? 300);
const VISITOR_CAP = Number(process.env.VISITOR_CAP ?? 30);
const TOURNEY_DAILY_CAP = Number(process.env.TOURNEY_DAILY_CAP ?? 20);
const TOURNEY_VISITOR_CAP = Number(process.env.TOURNEY_VISITOR_CAP ?? 8);
const WORKER = process.env.WORKER_FUNCTION!;
const MAX_BODY = 16 * 1024;
/** A tournament still "running" after this long has died (the runner's own limit is 15 minutes). */
const STALE_MS = 16 * 60 * 1000;
const lambda = new LambdaClient({});

const db = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const claude = new AnthropicBedrock({ awsRegion: process.env.AWS_REGION, maxRetries: 1, timeout: 20_000 });

const json = (statusCode: number, body: unknown): APIGatewayProxyResultV2 => ({
  statusCode,
  headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  body: JSON.stringify(body),
});

const today = () => new Date().toISOString().slice(0, 10);
const inDays = (d: number) => Math.floor(Date.now() / 1000) + d * 86400;

/** Adds one to a counter unless it has reached the cap. False when it has. */
async function take(pk: string, cap: number): Promise<boolean> {
  try {
    await db.send(
      new UpdateCommand({
        TableName: TABLE,
        Key: { pk },
        UpdateExpression: 'ADD n :one SET #ttl = if_not_exists(#ttl, :ttl)',
        ConditionExpression: 'attribute_not_exists(n) OR n < :cap',
        ExpressionAttributeNames: { '#ttl': 'ttl' },
        ExpressionAttributeValues: { ':one': 1, ':cap': cap, ':ttl': inDays(2) },
      }),
    );
    return true;
  } catch (e) {
    if (e instanceof ConditionalCheckFailedException) return false;
    throw e;
  }
}

/** CloudFront-Viewer-Address is "ip:port", set by CloudFront itself. */
function visitor(event: APIGatewayProxyEventV2): string | null {
  const addr = event.headers['cloudfront-viewer-address'];
  if (!addr) return null;
  const ip = addr.slice(0, addr.lastIndexOf(':'));
  return createHash('sha256').update(`${ip}|${today()}`).digest('hex').slice(0, 20);
}

export async function handler(event: APIGatewayProxyEventV2): Promise<APIGatewayProxyResultV2> {
  const who = visitor(event);
  if (!who) return json(403, { error: 'forbidden' });
  if (event.routeKey === 'GET /api/tournament/{id}') return tournamentStatus(event.pathParameters?.id ?? '');
  const raw = event.isBase64Encoded ? Buffer.from(event.body ?? '', 'base64').toString('utf8') : (event.body ?? '');
  if (raw.length > MAX_BODY) return json(413, { error: 'too large' });
  if (event.routeKey === 'POST /api/tournament') return startTournament(who, raw);
  return explainPick(who, raw);
}

async function tournamentStatus(id: string): Promise<APIGatewayProxyResultV2> {
  if (!/^[0-9a-f]{32}$/.test(id)) return json(400, { error: 'bad id' });
  const item = (await db.send(new GetCommand({ TableName: TABLE, Key: { pk: `TOURNEY#${id}` } }))).Item;
  if (!item) return json(404, { error: 'No such tournament' });
  if (item.status === 'running' && Date.now() - item.created > STALE_MS) {
    return json(200, { id, status: 'failed', error: 'The simulation took too long. Try again.' });
  }
  return json(200, {
    id,
    status: item.status,
    error: item.error,
    playing: item.playing,
    gamesDone: item.gamesDone,
    result: item.status === 'done' ? `results/${id}.json` : undefined,
  });
}

async function startTournament(who: string, raw: string): Promise<APIGatewayProxyResultV2> {
  let job;
  try {
    job = parseTournament(SETS, JSON.parse(raw));
  } catch (e) {
    if (e instanceof BadRequest || e instanceof SyntaxError) return json(400, { error: e.message });
    throw e;
  }
  // The same draft and deck always give the same games, so a finished or running one is reused.
  const existing = (await db.send(new GetCommand({ TableName: TABLE, Key: { pk: `TOURNEY#${job.id}` } }))).Item;
  if (existing && (existing.status !== 'failed' && Date.now() - existing.created < STALE_MS || existing.status === 'done')) {
    return json(200, { id: job.id, status: existing.status });
  }
  if (!(await take(`TVISITOR#${who}#${today()}`, TOURNEY_VISITOR_CAP))) {
    return json(429, { error: `You have run ${TOURNEY_VISITOR_CAP} tournaments today. Come back tomorrow.` });
  }
  if (!(await take(`TDAILY#${today()}`, TOURNEY_DAILY_CAP))) {
    return json(429, { error: 'The site has run today’s tournaments. Come back tomorrow.' });
  }
  await db.send(
    new PutCommand({
      TableName: TABLE,
      Item: { pk: `TOURNEY#${job.id}`, status: 'running', created: Date.now(), ttl: inDays(90) },
    }),
  );
  await lambda.send(new InvokeCommand({ FunctionName: WORKER, InvocationType: 'Event', Payload: Buffer.from(JSON.stringify(job)) }));
  console.log(JSON.stringify({ event: 'tournament_started', id: job.id }));
  return json(202, { id: job.id, status: 'running' });
}

async function explainPick(who: string, raw: string): Promise<APIGatewayProxyResultV2> {
  let parsed;
  try {
    parsed = parseRequest(SETS, JSON.parse(raw));
  } catch (e) {
    if (e instanceof BadRequest || e instanceof SyntaxError) return json(400, { error: e.message });
    throw e;
  }
  const { set, req } = parsed;
  const key = createHash('sha256').update(JSON.stringify({ v: PROMPT_VERSION, MODEL, req })).digest('hex');

  const cached = await db.send(new GetCommand({ TableName: TABLE, Key: { pk: `EXPLAIN#${key}` } }));
  if (cached.Item) return json(200, { text: cached.Item.text, cached: true });

  if (!(await take(`VISITOR#${who}#${today()}`, VISITOR_CAP))) {
    return json(429, { error: 'You have used today’s explanations. The pick ranking still works without them.' });
  }
  if (!(await take(`DAILY#${today()}`, DAILY_CAP))) {
    return json(429, { error: 'The site has used today’s explanation budget. The pick ranking still works without it.' });
  }

  const advice = adviceFor(set, req);
  let message;
  try {
    message = await claude.messages.create({
      model: MODEL,
      max_tokens: 400,
      system: SYSTEM,
      messages: [{ role: 'user', content: describe(set, req, advice) }],
    });
  } catch (e) {
    console.error(JSON.stringify({ event: 'model_error', message: e instanceof Error ? e.message : String(e) }));
    return json(503, { error: 'Explanations are unavailable right now. The pick ranking still works without them.' });
  }
  if (message.stop_reason === 'refusal') return json(502, { error: 'No explanation for this one.' });
  const text = message.content
    .flatMap((b) => (b.type === 'text' ? [b.text] : []))
    .join('\n')
    .trim();
  if (!text) return json(502, { error: 'Empty explanation' });

  await db.send(
    new PutCommand({
      TableName: TABLE,
      Item: { pk: `EXPLAIN#${key}`, text, model: MODEL, usage: message.usage, ttl: inDays(30) },
    }),
  );
  console.log(JSON.stringify({ event: 'explained', usage: message.usage, pick: req.history.length }));
  return json(200, { text, cached: false });
}
