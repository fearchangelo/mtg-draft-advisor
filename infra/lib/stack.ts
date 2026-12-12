import * as path from 'node:path';
import { CfnOutput, Duration, RemovalPolicy, Stack, type StackProps } from 'aws-cdk-lib';
import { HttpApi, HttpMethod, HttpStage } from 'aws-cdk-lib/aws-apigatewayv2';
import { HttpLambdaIntegration } from 'aws-cdk-lib/aws-apigatewayv2-integrations';
import {
  AllowedMethods,
  CachePolicy,
  Distribution,
  OriginProtocolPolicy,
  OriginRequestHeaderBehavior,
  OriginRequestPolicy,
  OriginRequestQueryStringBehavior,
  OriginRequestCookieBehavior,
  PriceClass,
  ViewerProtocolPolicy,
} from 'aws-cdk-lib/aws-cloudfront';
import { HttpOrigin, S3BucketOrigin } from 'aws-cdk-lib/aws-cloudfront-origins';
import { AttributeType, BillingMode, Table } from 'aws-cdk-lib/aws-dynamodb';
import { PolicyStatement } from 'aws-cdk-lib/aws-iam';
import { Architecture, Code, Function as LambdaFunction, Runtime } from 'aws-cdk-lib/aws-lambda';
import { NodejsFunction, OutputFormat } from 'aws-cdk-lib/aws-lambda-nodejs';
import { LogGroup, RetentionDays } from 'aws-cdk-lib/aws-logs';
import { BlockPublicAccess, Bucket, BucketEncryption } from 'aws-cdk-lib/aws-s3';
import { BucketDeployment, CacheControl, Source } from 'aws-cdk-lib/aws-s3-deployment';
import type { Construct } from 'constructs';

const ROOT = path.join(__dirname, '..', '..');

/** Claude Haiku 4.5 through Bedrock's global cross-region inference profile. */
const MODEL_ID = 'global.anthropic.claude-haiku-4-5-20251001-v1:0';
const FOUNDATION_MODEL = 'anthropic.claude-haiku-4-5-20251001-v1:0';

/**
 * Pay-per-use only: S3 + CloudFront for the app and its card data; one Lambda behind an HTTP API for "Why this pick?"
 * and for starting tournaments; a worker Lambda and a Java Lambda running Forge to play them. DynamoDB holds the
 * answer cache, tournament status and the daily spend counters. Idle cost ~$0.
 */
export class DraftAdvisorStack extends Stack {
  constructor(scope: Construct, id: string, props?: StackProps) {
    super(scope, id, props);

    const table = new Table(this, 'Table', {
      partitionKey: { name: 'pk', type: AttributeType.STRING },
      billingMode: BillingMode.PAY_PER_REQUEST,
      timeToLiveAttribute: 'ttl',
      // Only a cache and daily counters live here.
      removalPolicy: RemovalPolicy.DESTROY,
    });

    const bucket = new Bucket(this, 'SiteBucket', {
      blockPublicAccess: BlockPublicAccess.BLOCK_ALL,
      encryption: BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      removalPolicy: RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
      // Tournament results are kept for three months.
      lifecycleRules: [{ prefix: 'results/', expiration: Duration.days(90) }],
    });

    const bundling = {
      format: OutputFormat.ESM,
      minify: true,
      sourceMap: true,
      target: 'node22',
      // The AWS SDK v3 ships with the Lambda runtime; the Anthropic SDK is bundled.
      externalModules: ['@aws-sdk/*'],
      banner: "import { createRequire } from 'module'; const require = createRequire(import.meta.url);",
    };

    // Forge (the mimimagic fork) plays one game per call from the worker: sim/build.sh builds this package.
    const runner = new LambdaFunction(this, 'ForgeRunner', {
      runtime: Runtime.JAVA_21,
      architecture: Architecture.ARM_64,
      handler: 'forge.arc.PodRunner::handle',
      code: Code.fromAsset(path.join(ROOT, 'sim', 'build', 'lambda')),
      memorySize: 3008,
      timeout: Duration.minutes(14),
      // The fork's Monte Carlo search at standard strength: desktop's maximum took 7.5 minutes a bracket here.
      environment: { JAVA_TOOL_OPTIONS: '-Djava.awt.headless=true -Duser.home=/tmp', FLAT_MC: 'on' },
      retryAttempts: 0,
      logGroup: new LogGroup(this, 'ForgeRunnerLogs', { retention: RetentionDays.ONE_WEEK, removalPolicy: RemovalPolicy.DESTROY }),
    });

    const worker = new NodejsFunction(this, 'TournamentWorker', {
      entry: path.join(ROOT, 'server', 'worker.ts'),
      handler: 'handler',
      projectRoot: ROOT,
      depsLockFilePath: path.join(ROOT, 'package-lock.json'),
      runtime: Runtime.NODEJS_22_X,
      architecture: Architecture.ARM_64,
      memorySize: 512,
      timeout: Duration.minutes(15),
      retryAttempts: 0,
      environment: { TABLE_NAME: table.tableName, BUCKET_NAME: bucket.bucketName, RUNNER_FUNCTION: runner.functionName },
      logGroup: new LogGroup(this, 'TournamentWorkerLogs', { retention: RetentionDays.ONE_WEEK, removalPolicy: RemovalPolicy.DESTROY }),
      bundling,
    });
    runner.grantInvoke(worker);
    table.grantReadWriteData(worker);
    bucket.grantPut(worker, 'results/*');

    const fn = new NodejsFunction(this, 'ExplainHandler', {
      entry: path.join(ROOT, 'server', 'lambda.ts'),
      handler: 'handler',
      projectRoot: ROOT,
      depsLockFilePath: path.join(ROOT, 'package-lock.json'),
      runtime: Runtime.NODEJS_22_X,
      architecture: Architecture.ARM_64,
      memorySize: 512,
      timeout: Duration.seconds(25),
      environment: {
        TABLE_NAME: table.tableName,
        MODEL_ID,
        DAILY_CAP: '300',
        VISITOR_CAP: '30',
        WORKER_FUNCTION: worker.functionName,
        TOURNEY_DAILY_CAP: '20',
        TOURNEY_VISITOR_CAP: '8',
      },
      logGroup: new LogGroup(this, 'ExplainHandlerLogs', {
        retention: RetentionDays.ONE_WEEK,
        removalPolicy: RemovalPolicy.DESTROY,
      }),
      bundling,
    });
    table.grantReadWriteData(fn);
    worker.grantInvoke(fn);
    // A global inference profile may route to the model in any region.
    fn.addToRolePolicy(
      new PolicyStatement({
        actions: ['bedrock:InvokeModel'],
        resources: [
          `arn:aws:bedrock:${this.region}:${this.account}:inference-profile/${MODEL_ID}`,
          `arn:aws:bedrock:*::foundation-model/${FOUNDATION_MODEL}`,
          `arn:aws:bedrock:::foundation-model/${FOUNDATION_MODEL}`,
        ],
      }),
    );

    const api = new HttpApi(this, 'Api', { apiName: 'draft-advisor', createDefaultStage: false });
    const integration = new HttpLambdaIntegration('ExplainIntegration', fn);
    api.addRoutes({ path: '/api/explain', methods: [HttpMethod.POST], integration });
    api.addRoutes({ path: '/api/tournament', methods: [HttpMethod.POST], integration });
    api.addRoutes({ path: '/api/tournament/{id}', methods: [HttpMethod.GET], integration });
    new HttpStage(this, 'ApiStage', {
      httpApi: api,
      stageName: '$default',
      autoDeploy: true,
      throttle: { rateLimit: 5, burstLimit: 10 },
    });

    const apiRequests = new OriginRequestPolicy(this, 'ApiRequests', {
      comment: 'Draft Advisor API: content type and the viewer address CloudFront sets',
      headerBehavior: OriginRequestHeaderBehavior.allowList('Content-Type', 'CloudFront-Viewer-Address'),
      queryStringBehavior: OriginRequestQueryStringBehavior.none(),
      cookieBehavior: OriginRequestCookieBehavior.none(),
    });

    const distribution = new Distribution(this, 'Site', {
      defaultBehavior: {
        origin: S3BucketOrigin.withOriginAccessControl(bucket),
        viewerProtocolPolicy: ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        allowedMethods: AllowedMethods.ALLOW_GET_HEAD,
        cachePolicy: CachePolicy.CACHING_OPTIMIZED,
        compress: true,
      },
      additionalBehaviors: {
        'api/*': {
          origin: new HttpOrigin(`${api.apiId}.execute-api.${this.region}.amazonaws.com`, {
            protocolPolicy: OriginProtocolPolicy.HTTPS_ONLY,
          }),
          viewerProtocolPolicy: ViewerProtocolPolicy.HTTPS_ONLY,
          allowedMethods: AllowedMethods.ALLOW_ALL,
          cachePolicy: CachePolicy.CACHING_DISABLED,
          originRequestPolicy: apiRequests,
        },
      },
      defaultRootObject: 'index.html',
      priceClass: PriceClass.PRICE_CLASS_100,
      comment: 'Draft Advisor',
    });

    const dist = path.join(ROOT, 'dist');
    // Vite fingerprints everything under assets/, so those can be cached for good.
    new BucketDeployment(this, 'DeployAssets', {
      sources: [Source.asset(dist, { exclude: ['*', '!assets', '!assets/**'] })],
      destinationBucket: bucket,
      cacheControl: [CacheControl.fromString('public, max-age=31536000, immutable')],
      prune: false,
    });
    // Card data is rebuilt now and then under the same name.
    new BucketDeployment(this, 'DeployData', {
      sources: [Source.asset(dist, { exclude: ['*', '!data', '!data/**'] })],
      destinationBucket: bucket,
      cacheControl: [CacheControl.fromString('public, max-age=3600')],
      prune: false,
      distribution,
      distributionPaths: ['/data/*'],
    });
    new BucketDeployment(this, 'DeployEntry', {
      sources: [Source.asset(dist, { exclude: ['*', '!index.html'] })],
      destinationBucket: bucket,
      cacheControl: [CacheControl.fromString('no-cache')],
      prune: false,
      distribution,
      distributionPaths: ['/index.html', '/'],
    });

    new CfnOutput(this, 'SiteUrl', { value: `https://${distribution.distributionDomainName}` });
    new CfnOutput(this, 'ApiUrl', { value: api.apiEndpoint });
    new CfnOutput(this, 'TableName', { value: table.tableName });
  }
}
