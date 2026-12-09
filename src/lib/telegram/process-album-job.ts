/** Bounded, preflighted Telegram album download for the async job worker. */
import "server-only";

import { MAX_RATE_CONFIRMATION_PAGES } from "@/lib/ai/parse-document";
import { OPENROUTER_MAX_ALBUM_BYTES } from "@/lib/ai/openrouter";
import {
  downloadByFileId,
  ingestAlbum,
  type AlbumMember,
} from "@/lib/telegram/ingest";
import { PermanentIngestionInputError } from "@/lib/telegram/ingestion-errors";
import { TelegramFileTooLargeError } from "@/lib/telegram/download-file";

export interface TelegramAlbumJob {
  fileId: string;
  mimeType: string | null;
  filename: string | null;
  orgId: string;
}

export async function processTelegramAlbumJobs(
  jobs: readonly TelegramAlbumJob[]
): Promise<{ loadId: string; needsReview: boolean }> {
  if (jobs.length > MAX_RATE_CONFIRMATION_PAGES) {
    throw new PermanentIngestionInputError(
      `Album has ${jobs.length} pages; at most ${MAX_RATE_CONFIRMATION_PAGES} are supported.`
    );
  }

  const members: AlbumMember[] = [];
  let totalBytes = 0;
  // Two concurrent downloads keep a four-page album inside the route reservation
  // without an unbounded Promise.all fan-out. Source/page order is retained.
  for (let offset = 0; offset < jobs.length; offset += 2) {
    const chunk = await Promise.all(jobs.slice(offset, offset + 2).map(async (job) => {
      try {
        const { buffer, base64 } = await downloadByFileId(job.fileId);
        return {
          base64,
          buffer,
          mimeType: job.mimeType ?? "image/jpeg",
          filename: job.filename ?? "photo.jpg",
        };
      } catch (error) {
        if (error instanceof TelegramFileTooLargeError) {
          throw new PermanentIngestionInputError(error.message);
        }
        throw error;
      }
    }));
    for (const member of chunk) {
      totalBytes += member.buffer.length;
      if (totalBytes > OPENROUTER_MAX_ALBUM_BYTES) {
        throw new PermanentIngestionInputError("Album files total more than 40MB.");
      }
      members.push(member);
    }
  }
  return ingestAlbum(members, "Telegram Album (async)", jobs[0].orgId);
}
