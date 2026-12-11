import { App, Tags } from 'aws-cdk-lib';
import { DraftAdvisorStack } from '../lib/stack';

const app = new App();
const stack = new DraftAdvisorStack(app, 'DraftAdvisorStack', {
  env: { account: process.env.CDK_DEFAULT_ACCOUNT, region: process.env.CDK_DEFAULT_REGION ?? 'ca-central-1' },
  description: 'Draft Advisor: static site, explain API (Lambda + Bedrock) and a DynamoDB cache',
});
Tags.of(stack).add('project', 'draft-advisor');
