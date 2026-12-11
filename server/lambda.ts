/**
 * POST /api/explain behind CloudFront. Answers are cached by position, and two DynamoDB counters
 * cap spend: one per visitor per day and one for the whole site per day.
 */

import { createHash } from 'node:crypto';
import { AnthropicBedrock } from '@anthropic-ai/bedrock-sdk';
import { ConditionalCheckFailedException, DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, PutCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import type { APIGatewayProxyEventV2, APIGatewayProxyResultV2 } from 'aws-lambda';
import { loadSet, type RawSet, type SetData } from '../src/advisor/data';
import TRK from '../public/data/TRK.json';
import { adviceFor, BadRequest, describe, parseRequest, PROMPT_VERSION, SYSTEM } from './explain';

const SETS: Record<string, SetData> = { TRK: loadSet(TRK as unknown as RawSet) };
const TABLE = process.env.TABLE_NAME!;
const MODEL = process.env.MODEL_ID ?? 'global.anthropic.claude-haiku-4-5-20251001-v1:0';
const DAILY_CAP = Number(process.env.DAILY_CAP ?? 300);
const VISITOR_CAP = Number(process.env.VISITOR_CAP ?? 30);
const MAX_BODY = 16 * 1024;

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
  const raw = event.isBase64Encoded ? Buffer.from(event.body ?? '', 'base64').toString('utf8') : (event.body ?? '');
  if (raw.length > MAX_BODY) return json(413, { error: 'too large' });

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
