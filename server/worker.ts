/**
 * Plays a tournament: invoked asynchronously by the API, it calls the Forge runner (a Java Lambda) for the bracket,
 * and stores the setup with Forge's raw logs as results/<id>.json in the site bucket; the page formats them.
 */

import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { InvokeCommand, LambdaClient } from '@aws-sdk/client-lambda';
import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { DynamoDBDocumentClient, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { runnerInput, type RawBracket, type StoredPod } from '../src/advisor/transcript';
import type { TournamentJob } from './tournament';

const TABLE = process.env.TABLE_NAME!;
const BUCKET = process.env.BUCKET_NAME!;
const RUNNER = process.env.RUNNER_FUNCTION!;

const db = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const lambda = new LambdaClient({});
const s3 = new S3Client({});

async function setStatus(id: string, status: 'done' | 'failed', error?: string) {
  await db.send(
    new UpdateCommand({
      TableName: TABLE,
      Key: { pk: `TOURNEY#${id}` },
      UpdateExpression: 'SET #s = :s, finished = :f' + (error ? ', #e = :e' : ''),
      ExpressionAttributeNames: { '#s': 'status', ...(error ? { '#e': 'error' } : {}) },
      ExpressionAttributeValues: { ':s': status, ':f': Date.now(), ...(error ? { ':e': error } : {}) },
    }),
  );
}

export async function handler(job: TournamentJob): Promise<void> {
  const started = Date.now();
  try {
    const out = await lambda.send(
      new InvokeCommand({
        FunctionName: RUNNER,
        InvocationType: 'RequestResponse',
        Payload: Buffer.from(JSON.stringify(runnerInput(job.setup))),
      }),
    );
    const body = Buffer.from(out.Payload ?? []).toString('utf8');
    if (out.FunctionError) throw new Error(`runner ${out.FunctionError}: ${body.slice(0, 500)}`);
    const raw = JSON.parse(body) as RawBracket;
    const stored: StoredPod = { setup: job.setup, raw, human: job.human };
    await s3.send(
      new PutObjectCommand({
        Bucket: BUCKET,
        Key: `results/${job.id}.json`,
        Body: JSON.stringify(stored),
        ContentType: 'application/json',
        CacheControl: 'public, max-age=31536000, immutable',
      }),
    );
    await setStatus(job.id, 'done');
    console.log(JSON.stringify({ event: 'tournament', id: job.id, ms: Date.now() - started, champion: raw.champion }));
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    console.error(JSON.stringify({ event: 'tournament_failed', id: job.id, message }));
    await setStatus(job.id, 'failed', 'The simulation failed. Try again, or change the deck a little.');
  }
}
