import { randomUUID } from 'crypto';
import { isoOrUndefined } from '../common/utils/iso-time';
import {
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from 'src/prisma/prisma.service';
import { SupabaseStorageService } from 'src/supabase-storage/supabase-storage.service';
import { MessagesGateway } from '../messages/messages.gateway';
import { ReactionsService } from '../reactions/reactions.service';
import {
  assertCompanyTruck,
  isDriversCurrentTruck,
  assertTripAccess,
  assertTripNotDeleted,
  type Requester,
} from '../common/utils/access';
import { assertReplyTargets } from '../common/utils/reply-targets';
import { finishBatch } from '../common/utils/batch-rollback';
import { attachmentFileType, voicePreview, attachmentPreview } from '../common/utils/attachment-kind';
import { PushService } from '../push/push.service';
import { pushTitle } from '../push/push-titles';
import { t } from '../i18n/i18n';
import { fullName } from '../common/utils/full-name';
import { chatTag } from '../push/chat-tag';

@Injectable()
export class DocumentsService {
  constructor(
    private prisma: PrismaService,
    private storage: SupabaseStorageService,
    private gateway: MessagesGateway,
    private reactions: ReactionsService,
    private push: PushService,
  ) {}

  async uploadMany(
    tripId: string,
    uploader: Requester,
    files: Express.Multer.File[],
    replyToMessageId?: string | null,
    replyToDocumentId?: string | null,
    caption?: string | null,
    durationMs?: number | null,
    waveform?: string | null,
  ) {
    if (!files || files.length === 0) throw new Error('No files provided');

    // A trip of the uploader's company (a driver: their own) — never a
    // foreign trip id from the request body.
    await assertTripAccess(this.prisma, tripId, uploader, {
      currentDriverOnly: true,
    });
    // A quote must come from the trip's active chat session, as for text.
    const activeSession = await this.prisma.tripChatSession.findFirst({
      where: { tripId, endedAt: null },
      select: { id: true },
    });
    await assertReplyTargets(
      this.prisma,
      { trip: tripId, sessionId: activeSession?.id },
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
    // All-or-nothing: if any file fails, what already landed (storage object
    // and DB row) is rolled back, so the error the client sees really means
    // "nothing was saved" and a retry can't duplicate files.
    const stored: { storagePath: string; thumbPath: string | null }[] = [];
    const rowIds: string[] = [];
    const settled = await Promise.allSettled(
      files.map(async (file, index) => {
        const fileType = attachmentFileType(file.mimetype);

        const { storagePath, thumbPath } =
          await this.storage.uploadAttachment(file);
        stored.push({ storagePath, thumbPath: thumbPath ?? null });

        const doc = await this.prisma.tripDocument.create({
          data: {
            tripId,
            fileUrl: storagePath,
            publicId: storagePath,
            thumbPath,
            batchId,
            createdAt: new Date(sentAt + index),
            fileName: file.originalname,
            uploadedBy,
            fileType,
            // Only a voice message has a length.
            durationMs: fileType === 'AUDIO' ? (durationMs ?? null) : null,
            waveform: fileType === 'AUDIO' ? (waveform ?? null) : null,
            replyToMessageId: replyToMessageId ?? null,
            replyToDocumentId: replyToDocumentId ?? null,
            caption: caption?.trim() ? caption.trim() : null,
          },
          include: {
            uploader: { select: { id: true, firstName: true, lastName: true, avatar: true, status: true, statusUntil: true, lastSeenAt: true, role: true } },
            trip: {
              select: {
                id: true,
                title: true,
                orderNumber: true,
                companyId: true,
                driverId: true,
                managerId: true,
                truck: { select: { id: true, plate: true } },
              },
            },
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
      () =>
        this.prisma.tripDocument.deleteMany({ where: { id: { in: rowIds } } }),
      this.storage,
    );

    // Real-time push to everyone in the trip room — manager web + driver
    // app see the doc appear in chat without refetching.
    for (const doc of created) {
      this.gateway.emitNewDocument(tripId, doc);
    }

    // Fan out the unread-bell signal to stakeholders who aren't in the trip
    // room, so an attachment lights up their bell just like a text message.
    // One signal per batch (React Query coalesces the refetch anyway).
    const first = created[0];
    if (first) {
      const trip = first.trip;
      const uploader = first.uploader;
      const senderName = uploader
        ? `${uploader.firstName} ${uploader.lastName ?? ''}`.trim()
        : '';
      this.gateway.emitTripUnread(
        {
          tripId,
          truckId: trip?.truck?.id ?? null,
          // Newest file of the batch, server time (My Trucks ordering).
          createdAt: isoOrUndefined(created[created.length - 1]?.createdAt),
          senderId: uploadedBy,
          senderName,
          content:
            first.fileType === 'AUDIO'
              ? voicePreview(first.durationMs)
              : first.caption?.trim() || first.fileName,
        },
        {
          companyId: trip?.companyId ?? null,
          driverId: trip?.driverId ?? null,
          managerId: trip?.managerId ?? null,
        },
      );
    }

    // Any attachment pushes the other chat participant, as a text message
    // does (photos and files used to be silent — only voice rang).
    // `whenActive: 'skip'` - whoever is in the app already got it over the socket.
    if (first) void this.pushAttachment(first, created.length);

    return created;
  }

  private async pushAttachment(
    doc: {
      id: string;
      uploadedBy: string;
      fileType: string;
      fileName: string | null;
      caption: string | null;
      durationMs: number | null;
      uploader: { firstName: string | null; lastName: string | null } | null;
      trip: {
        id: string;
        companyId: string | null;
        driverId: string | null;
        managerId: string | null;
        truck: { id: string; plate: string } | null;
      } | null;
    },
    count: number,
  ) {
    try {
      const trip = doc.trip;
      if (!trip) return;
      const recipientId =
        doc.uploadedBy === trip.driverId ? trip.managerId : trip.driverId;
      if (!recipientId) return;
      // A driver moved to another company gets nothing from the old company.
      if (recipientId === trip.driverId) {
        const here = await this.prisma.user.findFirst({
          where: { id: recipientId, companyId: trip.companyId ?? undefined },
          select: { id: true },
        });
        if (!here) return;
      }
      const senderName = fullName(doc.uploader);
      const plate = trip.truck?.plate;
      await this.push.sendLocalizedToUsers(
        [recipientId],
        (lang) => ({
          title: pushTitle.trip(plate, senderName, t(lang, 'push.newMessage')),
          body: attachmentPreview(doc, count),
        }),
        {
          sound: 'push_message.mp3',
          channelId: 'chat',
          whenActive: 'skip',
          tag: chatTag.trip(trip.id),
          data: {
            type: 'MESSAGE',
            tripId: trip.id,
            truckId: trip.truck?.id,
            messageId: doc.id,
          },
        },
      );
    } catch (e) {
      this.logger.warn(`Attachment push failed: ${(e as Error).message}`);
    }
  }

  /**
   * Delete a whole album — every file sharing `id`'s batchId — with the same
   * rules and events as deleting each file. A file outside an album is just
   * deleted on its own. Only the uploader's files of the batch are touched.
   */
  async removeAlbum(id: string, requester: Requester) {
    const doc = await this.prisma.tripDocument.findUnique({
      where: { id },
      select: { batchId: true, uploadedBy: true, tripId: true },
    });
    if (!doc) throw new NotFoundException('errors.documentNotFound');
    await this.assertDocTrip(doc.tripId, requester);
    await assertTripNotDeleted(this.prisma, doc.tripId);
    if (!doc.batchId) return [await this.remove(id, requester)];

    const album = await this.prisma.tripDocument.findMany({
      where: { batchId: doc.batchId, uploadedBy: doc.uploadedBy },
      select: { id: true },
    });
    const removed: { id: string }[] = [];
    for (const d of album) {
      removed.push(await this.remove(d.id, requester));
    }
    return removed;
  }

  async remove(id: string, requester: Requester) {
    const document = await this.prisma.tripDocument.findUnique({
      where: { id },
    });
    if (!document) throw new NotFoundException('errors.documentNotFound');
    // Company first — "managers can delete anything" means in their company.
    await this.assertDocTrip(document.tripId, requester);
    await assertTripNotDeleted(this.prisma, document.tripId);

    // Drivers can only delete their own uploads; managers can delete anything.
    const isManager = ['ADMIN', 'TEAMLEAD', 'MANAGER'].includes(requester.role);
    if (!isManager && document.uploadedBy !== requester.id) {
      throw new ForbiddenException('errors.cannotDeleteDocument');
    }
    if (document.deletedAt) {
      return { id: document.id };
    }

    // Free the storage but keep the row so chat shows a "File deleted"
    // tombstone (mirrors message soft-delete behaviour).
    if (document.fileUrl) {
      try {
        await this.storage.deleteFile(document.fileUrl, document.thumbPath);
      } catch {
        // ignore — proceed with soft delete
      }
    }

    await this.prisma.tripDocument.update({
      where: { id },
      data: { deletedAt: new Date() },
    });
    this.gateway.emitDocumentDeleted(document.tripId, document.id);
    return { id: document.id };
  }

  /**
   * The document's trip must be visible to the requester (deleted trips
   * included — their files stay readable from the archive). Answers with the
   * document's not-found key so a foreign id looks like a missing one.
   */
  private async assertDocTrip(tripId: string, requester: Requester) {
    const ownTrip = await assertTripAccess(this.prisma, tripId, requester, {
      includeDeleted: true,
    }).then(
      () => true,
      () => false,
    );
    if (ownTrip) return;
    // A driver also opens every file of their CURRENT truck — incl. the ones
    // uploaded on the previous driver's trips, which the Documents tab lists.
    if (requester.role === 'DRIVER' && requester.companyId) {
      const trip = await this.prisma.trip.findFirst({
        where: { id: tripId, companyId: requester.companyId },
        select: { truckId: true },
      });
      if (
        trip &&
        (await isDriversCurrentTruck(this.prisma, trip.truckId, requester.id))
      ) {
        return;
      }
    }
    throw new NotFoundException('errors.documentNotFound');
  }

  async view(id: string, requester: Requester): Promise<{ url: string }> {
    const doc = await this.prisma.tripDocument.findUnique({ where: { id } });
    if (!doc) throw new NotFoundException('errors.documentNotFound');
    await this.assertDocTrip(doc.tripId, requester);
    const url = await this.storage.getSignedUrl(doc.fileUrl, 3600);
    return { url };
  }

  async download(id: string, requester: Requester): Promise<{ url: string }> {
    const doc = await this.prisma.tripDocument.findUnique({ where: { id } });
    if (!doc) throw new NotFoundException('errors.documentNotFound');
    await this.assertDocTrip(doc.tripId, requester);
    const url = await this.storage.getSignedUrl(doc.fileUrl, 3600, doc.fileName);
    return { url };
  }

  private readonly logger = new Logger(DocumentsService.name);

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
      `Marking tripDocument ${doc.id} deleted — file gone from storage: ${doc.fileUrl}`,
    );
    void this.prisma.tripDocument
      .update({ where: { id: doc.id }, data: { deletedAt } })
      .catch(() => undefined);
    return { deletedAt, signedUrl: '', thumbUrl: null };
  }

  private async withSignedUrl<
    T extends { id: string; fileUrl: string; deletedAt?: Date | null },
  >(doc: T) {
    return { ...doc, ...(await this.signOrHeal(doc)) };
  }

  async findByTrip(tripId: string, requester: Requester) {
    await assertTripAccess(this.prisma, tripId, requester, {
      includeDeleted: true,
    });
    // Docs query + reactions subquery in parallel — same wall-time gain
    // as the message endpoints. Reactions subquery filters by tripId so
    // it returns only the relevant rows.
    const [docs, reactionRows] = await Promise.all([
      this.prisma.tripDocument.findMany({
        where: { tripId },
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
        WHERE "targetType" = 'TRIP_DOC'
          AND "targetId" IN (SELECT id FROM "TripDocument" WHERE "tripId" = ${tripId})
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
        ...(await this.withSignedUrl(d)),
        reactions: reactionsByDoc.get(d.id) ?? [],
      })),
    );
  }

  async findByTruck(truckId: string, requester: Requester) {
    // Truck of the requester's company; the trips filter repeats the company
    // so an ADMIN-less miss can't slip through a shared truck id.
    await assertCompanyTruck(this.prisma, truckId, requester);
    // A driver lists only the truck they drive now (all of its documents,
    // the previous drivers' trips included) — never another truck's.
    if (
      requester.role === 'DRIVER' &&
      !(await isDriversCurrentTruck(this.prisma, truckId, requester.id))
    ) {
      throw new NotFoundException('errors.truckNotFound');
    }
    const docs = await this.prisma.tripDocument.findMany({
      where: {
        // Voice messages belong to the chat, not to the Documents list.
        fileType: { not: 'AUDIO' },
        trip: {
          // Deleted trips' files stay listed (read-only).
          truckId,
          ...(requester.role === 'ADMIN'
            ? {}
            : { companyId: requester.companyId ?? undefined }),
        },
      },
      include: {
        uploader: { select: { id: true, firstName: true, lastName: true, avatar: true, status: true, statusUntil: true, lastSeenAt: true, role: true } },
        // createdAt + stop addresses let the driver Documents screen search
        // by trip date and by postcode (postcode lives inside the address).
        trip: {
          select: {
            id: true,
            title: true,
            orderNumber: true,
            createdAt: true,
            stops: { select: { address: true } },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });
    return Promise.all(docs.map((d) => this.withSignedUrl(d)));
  }

  // All documents within a company. Used by the manager web UI to show a
  // single "all my docs" page grouped by trip.
  async findByCompany(companyId: string) {
    const docs = await this.prisma.tripDocument.findMany({
      // Voice messages belong to the chat, not to the Documents list.
      where: { fileType: { not: 'AUDIO' }, trip: { companyId } },
      include: {
        uploader: { select: { id: true, firstName: true, lastName: true, avatar: true, status: true, statusUntil: true, lastSeenAt: true, role: true } },
        trip: {
          select: {
            id: true,
            title: true,
            orderNumber: true,
            truck: { select: { id: true, plate: true } },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });
    return Promise.all(docs.map((d) => this.withSignedUrl(d)));
  }
}
