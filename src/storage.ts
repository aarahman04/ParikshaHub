import { S3Client, GetObjectCommand, PutObjectCommand, CreateBucketCommand, HeadBucketCommand } from '@aws-sdk/client-s3'
import { createHash } from 'node:crypto'

const bucket = 'pariksha'
const s3 = new S3Client({
  endpoint: process.env.OBJECT_URL ?? 'http://localhost:4569',
  region: 'us-east-1',
  forcePathStyle: true,
  credentials: { accessKeyId: 'local-objects', secretAccessKey: 'local-objects-demo' },
  requestChecksumCalculation: 'WHEN_REQUIRED',
  responseChecksumValidation: 'WHEN_REQUIRED',
})
export async function createBucket() {
  try {
    await s3.send(new HeadBucketCommand({ Bucket: bucket }), { abortSignal: AbortSignal.timeout(2000) })
  } catch {
    await s3.send(new CreateBucketCommand({ Bucket: bucket }), { abortSignal: AbortSignal.timeout(3000) })
  }
}
export const hashBytes = (value: Uint8Array) => createHash('sha256').update(value).digest('hex')
export async function put(key: string, bytes: Buffer, type = 'application/octet-stream') {
  await s3.send(new PutObjectCommand({
    Bucket: bucket, Key: key, Body: bytes, ContentType: type,
  }), { abortSignal: AbortSignal.timeout(10000) })
}
export async function get(key: string) {
  const object = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }), {
    abortSignal: AbortSignal.timeout(10000),
  })
  if (!object.Body) throw new Error('object content missing')
  return Buffer.from(await object.Body.transformToByteArray())
}
