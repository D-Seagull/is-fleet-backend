import { randomUUID } from 'crypto';
import {
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from 'src/prisma/prisma.service';
import { SupabaseStorageService } from 'src/supabase-storage/supabase-storage.service';
import { DirectMessagesGateway } from '../direct-messages/direct-messages.gateway';
import { ReactionsService } from '../reactions/reactions.service';
import { assertCanMessageUser, type Requester } from '../common/utils/access';
import { assertReplyTargets } from '../common/utils/reply-targets';
import { finishBatch } from '../common/utils/batch-rollback';
import { attachmentFileType, attachmentPreview } from '../common/utils/attachment-kind';
import { PushService } from '../push/push.service';
import { pushTitle } from '../push/push-titles';
import { t } from '../i18n/i18n';
import { fullName } from '../common/utils/full-name';
import { chatTag } from '../push/chat-tag';

@Injectable()
export class DirectMessageDocumentsService {
  constructor(
    private prisma: PrismaService,
    private storage: SupabaseStorageService,
    private gateway: DirectMessagesGateway,
    private reactions: ReactionsService,
    private push: PushService,
  ) {}

  async uploadMany(
    uploader: Requester,
    otherUserId: string,
    files: Express.Multer.File[],
    replyToMessageId?: string | null,
    replyToDocumentId?: string | null,
    caption?: string | null,
    durationMs?: number | null,
    waveform?: string | null,
  ) {
    if (!files || files.length === 0) throw new Error('No files provided');

    // Only to someone the uploader may DM — not to any user id on the platform.
    await assertCanMessageUser(this.prisma, otherUserId, uploader);
    await assertReplyTargets(
      this.prisma,
      { dm: [uploader.id, otherUserId] },
      { messageId: replyToMessageId, documentId: replyToDocumentId },
    );
    const uploadedBy = uploader.id;

    // Several files in one message form an album: they share a batchId so
    // clients draw them as one bubble. A single file stays a plain one.
    const batchId = files.length > 1 ? randomUUID() : null;

    // Files upload in parallel and finish in any order; stamp createdAt by
    // position so the album keeps the order they were sent in (the sender's
    // instant preview already shows them that way).
    const sentAt = Date.now();
    const stored: { storagePath: string; thumbPath: string | null }[] = [];
    const rowIds: string[] = [];
    const settled = await Promise.allSettled(
      files.map(async (file, index) => {
        const fileType = attachmentFileType(file.mimetype);

        const { storagePath, thumbPath } =
          await this.storage.uploadAttachment(file);
        stored.push({ storagePath, thumbPath: thumbPath ?? null });

        const doc = await this.prisma.directMessageDocument.create({
          data: {
            uploadedBy,
            otherUserId,
            fileUrl: storagePath,
            publicId: storagePath,
            thumbPath,
            batchId,
            createdAt: new Date(sentAt + index),
            fileName: file.originalname,
            fileType,
            // Only a voice message has a length.
            durationMs: fileType === 'AUDIO' ? (durationMs ?? null) : null,
            waveform: fileType === 'AUDIO' ? (waveform ?? null) : null,
            replyToMessageId: replyToMessageId ?? null,
            replyToDocumentId: replyToDocumentId ?? null,
            // Caption — same text for every file in this upload batch. Empty
            // strings get normalised to null so the bubble doesn't render a
            // blank caption row.
            caption: caption?.trim() ? caption.trim() : null,
          },
          include: {
            uploader: { select: { id: true, firstName: true, lastName: true, avatar: true, status: true, statusUntil: true, lastSeenAt: true, role: true } },
            otherUser: { select: { id: true, firstName: true, lastName: true, avatar: true, status: true, statusUntil: true, lastSeenAt: true, role: true } },
            replyTo: {
              select: {
                id: true,
                content: true,
                deletedAt: true,
                sender: { select: { id: true, firstName: true, lastName: true, avatar: true } },
              },
            },
            replyToDocument: {
              select: {
                id: true,
                fileName: true,
                fileType: true,
                batchId: true,
                deletedAt: true,
                uploader: { select: { id: true, firstName: true, lastName: true, avatar: true } },
              },
            },
          },
        });

        rowIds.push(doc.id);

        const [signedUrl, thumbUrl] = await Promise.all([
          this.storage.getSignedUrl(storagePath, 3600),
          this.storage.getThumbUrl(thumbPath),
        ]);
        return { ...doc, signedUrl, thumbUrl };
      }),
    );
    const created = await finishBatch(
      settled,
      stored,
      () => this.prisma.directMessageDocument.deleteMany({ where: { id: { in: rowIds } } }),
      this.storage,
    );

    // Real-time push: обом учасникам у DM-room
    for (const doc of created) {
      this.gateway.emitNewDirectDocument(uploadedBy, otherUserId, doc);
    }

    // Any attachment pushes the other person, as a text message does (photos
    // and files used to be silent — only voice rang). `whenActive: 'skip'` -
    // someone in the app already got it over the socket.
    const first = created[0];
    if (first) {
      void this.push
        .sendLocalizedToUsers(
          [otherUserId],
          (lang) => ({
            title: pushTitle.direct(
              fullName(first.uploader),
              t(lang, 'push.newMessage'),
            ),
            body: attachmentPreview(first, created.length),
          }),
          {
            sound: 'push_message.mp3',
            channelId: 'chat',
            whenActive: 'skip',
            tag: chatTag.dm(uploadedBy),
            data: {
              type: 'DM_MESSAGE',
              userId: uploadedBy,
              messageId: first.id,
            },
          },
        )
        .catch((e: Error) =>
          this.logger.warn(`Attachment push failed: ${e.message}`),
        );
    }

    return created;
  }

  async findByConversation(meId: string, otherUserId: string) {
    // Docs + reactions in parallel. Reactions subquery filters to the same
    // conversation via the same OR clause.
    const [docs, reactionRows] = await Promise.all([
      this.prisma.directMessageDocument.findMany({
        where: {
          OR: [
            { uploadedBy: meId, otherUserId: otherUserId },
            { uploadedBy: otherUserId, otherUserId: meId },
          ],
        },
        include: {
          uploader: { select: { id: true, firstName: true, lastName: true, avatar: true, status: true, statusUntil: true, lastSeenAt: true, role: true } },
          replyTo: {
            select: {
              id: true,
              content: true,
              deletedAt: true,
              sender: { select: { id: true, firstName: true, lastName: true, avatar: true } },
            },
          },
          replyToDocument: {
            select: {
              id: true,
              fileName: true,
              fileType: true,
              batchId: true,
              deletedAt: true,
              uploader: { select: { id: true, firstName: true, lastName: true, avatar: true } },
            },
          },
        },
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.$queryRaw<
        Array<{ id: string; targetId: string; userId: string; emoji: string }>
      >(Prisma.sql`
        SELECT id, "targetId", "userId", emoji
        FROM "MessageReaction"
        WHERE "targetType" = 'DM_DOC'
          AND "targetId" IN (
            SELECT id FROM "DirectMessageDocument"
            WHERE ("uploadedBy" = ${meId} AND "otherUserId" = ${otherUserId})
               OR ("uploadedBy" = ${otherUserId} AND "otherUserId" = ${meId})
          )
      `),
    ]);

    const reactionsByDoc = new Map<
      string,
      Array<{ id: string; userId: string; emoji: string }>
    >();
    for (const r of reactionRows) {
      let arr = reactionsByDoc.get(r.targetId);
      if (!arr) {
        arr = [];
        reactionsByDoc.set(r.targetId, arr);
      }
      arr.push({ id: r.id, userId: r.userId, emoji: r.emoji });
    }

    return Promise.all(
      docs.map(async (d) => ({
        ...d,
        ...(await this.signOrHeal(d)),
        reactions: reactionsByDoc.get(d.id) ?? [],
      })),
    );
  }

  private readonly logger = new Logger(DirectMessageDocumentsService.name);

  /**
   * Signed URL for a list row — and a repair when the file turns out to be
   * gone.
   *
   * A file deleted straight from the Supabase bucket leaves `deletedAt` null,
   * so the row goes on claiming a file that no longer exists. Storage has just
   * told us otherwise, so record it: every client already renders `deletedAt`
   * as a "file deleted" tombstone, which is exactly what this is. Without the
   * write the ghost would come back on every single read.
   *
   * Only ever reached when storage explicitly reported the object missing —
   * an unreachable bucket throws further up and never lands here, so an
   * outage cannot mass-delete anything.
   *
   * The write is fire-and-forget: the response already carries the corrected
   * value, and a failed repair just means we try again on the next read.
   */
  private async signOrHeal(doc: {
    id: string;
    fileUrl: string;
    thumbPath?: string | null;
    deletedAt?: Date | null;
  }): Promise<{
    deletedAt: Date | null;
    signedUrl: string;
    thumbUrl: string | null;
  }> {
    if (doc.deletedAt)
      return { deletedAt: doc.deletedAt, signedUrl: '', thumbUrl: null };

    const [url, thumbUrl] = await Promise.all([
      this.storage.getSignedUrlOrNull(doc.fileUrl, 3600),
      this.storage.getThumbUrl(doc.thumbPath),
    ]);
    if (url) return { deletedAt: null, signedUrl: url, thumbUrl };

    const deletedAt = new Date();
    this.logger.warn(
      `Marking directMessageDocument ${doc.id} deleted — file gone from storage: ${doc.fileUrl}`,
    );
    void this.prisma.directMessageDocument
      .update({ where: { id: doc.id }, data: { deletedAt } })
      .catch(() => undefined);
    return { deletedAt, signedUrl: '', thumbUrl: null };
  }

  /** A DM file is visible to its two participants only. */
  private async findOwnDoc(id: string, userId: string) {
    const doc = await this.prisma.directMessageDocument.findUnique({
      where: { id },
    });
    if (!doc || (doc.uploadedBy !== userId && doc.otherUserId !== userId)) {
      throw new NotFoundException('errors.documentNotFound');
    }
    return doc;
  }

  async view(id: string, userId: string): Promise<{ url: string }> {
    const doc = await this.findOwnDoc(id, userId);
    const url = await this.storage.getSignedUrl(doc.fileUrl, 3600);
    return { url };
  }

  async download(id: string, userId: string): Promise<{ url: string }> {
    const doc = await this.findOwnDoc(id, userId);
    const url = await this.storage.getSignedUrl(
      doc.fileUrl,
      3600,
      doc.fileName,
    );
    return { url };
  }

  /**
   * Delete a whole album — every file sharing `id`'s batchId — with the same
   * rules and events as deleting each file. A file outside an album is just
   * deleted on its own. Only the uploader's files of the batch are touched.
   */
  async removeAlbum(id: string, userId: string) {
    const doc = await this.prisma.directMessageDocument.findUnique({
      where: { id },
      select: { batchId: true, uploadedBy: true },
    });
    if (!doc) throw new NotFoundException('errors.documentNotFound');
    if (!doc.batchId) return [await this.remove(id, userId)];

    const album = await this.prisma.directMessageDocument.findMany({
      where: { batchId: doc.batchId, uploadedBy: doc.uploadedBy },
      select: { id: true },
    });
    const removed: { id: string }[] = [];
    for (const d of album) {
      removed.push(await this.remove(d.id, userId));
    }
    return removed;
  }

  async remove(id: string, userId: string) {
    const doc = await this.prisma.directMessageDocument.findUnique({
      where: { id },
    });
    if (!doc) throw new NotFoundException('errors.documentNotFound');

    // Тільки той, хто завантажив, може видалити (як домовились).
    if (doc.uploadedBy !== userId) {
      throw new ForbiddenException('errors.cannotDeleteDocument');
    }
    if (doc.deletedAt) {
      // Already deleted — idempotent.
      return { id: doc.id };
    }

    // Free the storage but keep the row so the chat shows a tombstone.
    if (doc.fileUrl) {
      try {
        await this.storage.deleteFile(doc.fileUrl, doc.thumbPath);
      } catch {
        // Storage may have been cleaned up already — soft delete should still proceed.
      }
    }

    await this.prisma.directMessageDocument.update({
      where: { id },
      data: { deletedAt: new Date() },
    });
    this.gateway.emitDirectDocumentDeleted(
      doc.uploadedBy,
      doc.otherUserId,
      doc.id,
    );
    return { id: doc.id };
  }
}
