import { CreateBucketCommand, GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { env } from './config';

// MinIO (self-hosted, S3 API). Large files live here, never in Postgres.
const s3 = new S3Client({
  endpoint: env('S3_ENDPOINT', 'http://minio:9000'), region: 'us-east-1', forcePathStyle: true,
  credentials: { accessKeyId: env('S3_KEY', 'minio'), secretAccessKey: env('S3_SECRET', 'minio12345') },
});
const Bucket = 'parikshahub';

export const ensureBucket = () => s3.send(new CreateBucketCommand({ Bucket })).catch((e) => {
  if (!/BucketAlready/.test(e.name)) throw e;
});
export const put = (Key: string, Body: Buffer, ContentType = 'application/octet-stream') =>
  s3.send(new PutObjectCommand({ Bucket, Key, Body, ContentType }));
export async function get(Key: string): Promise<Buffer> {
  const o = await s3.send(new GetObjectCommand({ Bucket, Key }));
  return Buffer.from(await o.Body!.transformToByteArray());
}
