// Server-side R2 helpers. The browser never sees these keys; it only gets
// short-lived signed links for uploading one part at a time.
import {
  AbortMultipartUploadCommand, CompleteMultipartUploadCommand, CreateMultipartUploadCommand,
  DeleteObjectCommand, DeleteObjectsCommand, GetObjectCommand, HeadObjectCommand,
  ListMultipartUploadsCommand, ListObjectsV2Command, ListPartsCommand, PutObjectCommand, S3Client,
  UploadPartCommand,
} from "@aws-sdk/client-s3";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

function env(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set (see .env.example)`);
  return value;
}

export const uploadsBucket = () => env("R2_UPLOADS_BUCKET");
export const mediaBucket = () => env("R2_MEDIA_BUCKET");
export const publicMediaUrl = (key: string) => `${env("R2_PUBLIC_URL").replace(/\/$/, "")}/${key}`;

let client: S3Client | undefined;
export function s3(): S3Client {
  if (!client) {
    // R2_ENDPOINT is only for local testing against a fake S3
    const endpoint = process.env.R2_ENDPOINT || `https://${env("R2_ACCOUNT_ID")}.r2.cloudflarestorage.com`;
    client = new S3Client({
      region: "auto",
      endpoint,
      forcePathStyle: Boolean(process.env.R2_ENDPOINT),
      credentials: { accessKeyId: env("R2_ACCESS_KEY_ID"), secretAccessKey: env("R2_SECRET_ACCESS_KEY") },
      // Newer AWS SDKs add checksums by default, which would break browser uploads with signed links
      requestChecksumCalculation: "WHEN_REQUIRED",
      responseChecksumValidation: "WHEN_REQUIRED",
    });
  }
  return client;
}

// ---- multipart upload (originals, private bucket) ----

export async function startUpload(key: string, contentType: string): Promise<string> {
  const res = await s3().send(new CreateMultipartUploadCommand({ Bucket: uploadsBucket(), Key: key, ContentType: contentType }));
  if (!res.UploadId) throw new Error("R2 did not return an upload id");
  return res.UploadId;
}

export function signPartUrl(key: string, uploadId: string, partNumber: number): Promise<string> {
  return getSignedUrl(
    s3(),
    new UploadPartCommand({ Bucket: uploadsBucket(), Key: key, UploadId: uploadId, PartNumber: partNumber }),
    { expiresIn: 60 * 60 }
  );
}

export type UploadedPart = { partNumber: number; etag: string; size: number };

export async function listUploadedParts(key: string, uploadId: string): Promise<UploadedPart[]> {
  const parts: UploadedPart[] = [];
  let marker: string | undefined;
  do {
    const res = await s3().send(new ListPartsCommand({
      Bucket: uploadsBucket(), Key: key, UploadId: uploadId, PartNumberMarker: marker,
    }));
    for (const p of res.Parts || []) parts.push({ partNumber: p.PartNumber!, etag: p.ETag!, size: p.Size ?? 0 });
    marker = res.IsTruncated ? res.NextPartNumberMarker : undefined;
  } while (marker);
  return parts.sort((a, b) => a.partNumber - b.partNumber);
}

export async function completeUpload(key: string, uploadId: string, parts: UploadedPart[]) {
  await s3().send(new CompleteMultipartUploadCommand({
    Bucket: uploadsBucket(), Key: key, UploadId: uploadId,
    MultipartUpload: { Parts: parts.map((p) => ({ PartNumber: p.partNumber, ETag: p.etag })) },
  }));
}

export async function abortUpload(key: string, uploadId: string) {
  await s3().send(new AbortMultipartUploadCommand({ Bucket: uploadsBucket(), Key: key, UploadId: uploadId }));
}

// Size of a finished original, or null if it isn't there
export async function sourceSize(key: string): Promise<number | null> {
  try {
    const res = await s3().send(new HeadObjectCommand({ Bucket: uploadsBucket(), Key: key }));
    return res.ContentLength ?? null;
  } catch (err) {
    if ((err as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode === 404) return null;
    throw err;
  }
}

// A 10-minute read-only link, so ffprobe can read the original's header
export function signSourceReadUrl(key: string): Promise<string> {
  return getSignedUrl(s3(), new GetObjectCommand({ Bucket: uploadsBucket(), Key: key }), { expiresIn: 600 });
}

export async function deleteSource(key: string) {
  await s3().send(new DeleteObjectCommand({ Bucket: uploadsBucket(), Key: key }));
}

// Delete every finished file of a video (used by delete and the daily reset)
export async function deleteMediaFolder(prefix: string): Promise<number> {
  let deleted = 0;
  let token: string | undefined;
  do {
    const list = await s3().send(new ListObjectsV2Command({ Bucket: mediaBucket(), Prefix: prefix, ContinuationToken: token }));
    const keys = (list.Contents || []).map((o) => ({ Key: o.Key! }));
    if (keys.length) {
      await s3().send(new DeleteObjectsCommand({ Bucket: mediaBucket(), Delete: { Objects: keys, Quiet: true } }));
      deleted += keys.length;
    }
    token = list.IsTruncated ? list.NextContinuationToken : undefined;
  } while (token);
  return deleted;
}

// Video ids that have a folder in the media bucket (videos/<id>/...)
export async function listMediaVideoIds(): Promise<string[]> {
  const ids: string[] = [];
  let token: string | undefined;
  do {
    const res = await s3().send(new ListObjectsV2Command({
      Bucket: mediaBucket(), Prefix: "videos/", Delimiter: "/", ContinuationToken: token,
    }));
    for (const p of res.CommonPrefixes || []) ids.push(p.Prefix!.slice("videos/".length, -1));
    token = res.IsTruncated ? res.NextContinuationToken : undefined;
  } while (token);
  return ids;
}

// Every original in the uploads bucket, plus unfinished multipart uploads
export async function listSources(): Promise<{ keys: string[]; unfinished: { key: string; uploadId: string }[] }> {
  const keys: string[] = [];
  let token: string | undefined;
  do {
    const res = await s3().send(new ListObjectsV2Command({ Bucket: uploadsBucket(), Prefix: "originals/", ContinuationToken: token }));
    for (const o of res.Contents || []) keys.push(o.Key!);
    token = res.IsTruncated ? res.NextContinuationToken : undefined;
  } while (token);
  const multi = await s3().send(new ListMultipartUploadsCommand({ Bucket: uploadsBucket(), Prefix: "originals/" }));
  const unfinished = (multi.Uploads || []).map((u) => ({ key: u.Key!, uploadId: u.UploadId! }));
  return { keys, unfinished };
}

// Upload a local file as an original in one go (used by the seed script, not by browsers)
export async function putSourceFile(key: string, localPath: string, contentType: string) {
  const { size } = await stat(localPath);
  await s3().send(new PutObjectCommand({
    Bucket: uploadsBucket(), Key: key, Body: createReadStream(localPath), ContentLength: size, ContentType: contentType,
  }));
}
