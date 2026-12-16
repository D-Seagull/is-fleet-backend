import {
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from 'src/prisma/prisma.service';
import { EDIT_WINDOW_MS } from 'src/common/constants';
import { CreateMessageDto } from './dto/create-message.dto';
import { TranslationService } from 'src/translation/translation.service';
import { TripChatSessionsService } from './trip-chat-sessions.service';
import { PushService } from '../push/push.service';
import { Inject, forwardRef } from '@nestjs/common';
import { MessagesGateway } from './messages.gateway';
import { fullName } from '../common/utils/full-name';
import { t } from '../i18n/i18n';
import { pushTitle } from '../push/push-titles';
import {
  assertTripAccess,
  driverStillInCompany,
  type Requester,
} from '../common/utils/access';
import { assertReplyTargets } from '../common/utils/reply-targets';
import { voicePreviewSql } from 'src/common/utils/attachment-kind';
import { chatTag } from '../push/chat-tag';

@Injectable()
export class MessagesService {
  private readonly logger = new Logger(MessagesService.name);
  constructor(
    private prisma: PrismaService,
    private translation: TranslationService,
    private sessions: TripChatSessionsService,
    private push: PushService,
    @Inject(forwardRef(() => MessagesGateway))
    private gateway: MessagesGateway,
  ) {}
  async create(senderId: string, dto: CreateMessageDto) {
    // Privacy: only the trip's current driver or current manager may write.
    // Otherwise an old participant could still post into the active session
    // they're no longer part of (and the new participants would receive it).
    const trip = await this.prisma.trip.findFirst({
      where: { id: dto.tripId, deletedAt: null },
      include: {
        driver: { select: { id: true, language: true } },
        manager: { select: { id: true, language: true } },
      },
    });
    if (!trip) throw new NotFoundException('errors.tripNotFound');
    if (senderId !== trip.driverId && senderId !== trip.managerId) {
      throw new ForbiddenException(
        'errors.onlyDriverOrManagerChat',
      );
    }
    // A driver transferred to another company no longer belongs in this chat.
    if (senderId === trip.driverId) {
      const stillHere = await this.prisma.user.findFirst({
        where: { id: senderId, companyId: trip.companyId },
        select: { id: true },
      });
      if (!stillHere) {
        throw new ForbiddenException('errors.onlyDriverOrManagerChat');
      }
    }

    // Translation is intentionally stubbed for now — the feature isn't wired
    // up end-to-end yet and the Google Translate API call was blocking the
    // send-path with ~200-800ms of round-trip per message. When translation
    // comes back, do it AFTER persist + emit (so the sender isn't blocked)
    // and broadcast a separate `messageTranslated` patch event.
    const translatedContent: string | null = null;

    const session = await this.sessions.getActiveSessionOrThrow(dto.tripId);

    // A quote must come from this trip AND this chat session (audit M1) —
    // except the sender's own messages from an earlier session.
    await assertReplyTargets(
      this.prisma,
      { trip: dto.tripId, sessionId: session.id, authorId: senderId },
      { messageId: dto.replyToId, documentId: dto.replyToDocumentId },
    );

    const message = await this.prisma.message.create({
      data: {
        tripId: dto.tripId,
        sessionId: session.id,
        senderId,
        content: dto.content,
        translatedContent,
        replyToId: dto.replyToId ?? null,
        replyToDocumentId: dto.replyToDocumentId ?? null,
      },
      include: {
        sender: {
          select: { id: true, firstName: true, lastName: true, avatar: true, status: true, statusUntil: true, lastSeenAt: true, role: true },
        },
        // Recipients filter on the client side: drop the message if my id is
        // neither driverId nor managerId (and I'm not a manager-tier user).
        session: {
          select: { driverId: true, managerId: true },
        },
        // Gateway uses trip.truckId to route the lightweight
        // tripUnreadChanged signal to the truck-watchers room (Phase 2
        // fan-out reduction) without an extra DB round-trip.
        // companyId → the company-admin room of the TRIP's company.
        trip: {
          select: {
            truckId: true,
            companyId: true,
            truck: { select: { plate: true } },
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

    // Push the OTHER session participant. While they use the app (phone on
    // screen or desktop in use) the `newMessage` socket event already shows
    // it — `whenActive: 'skip'` holds the push back then.
    const recipientId =
      senderId === trip.driverId ? trip.managerId : trip.driverId;
    // A driver moved to another company gets nothing from the old company.
    const recipientIsStale =
      recipientId === trip.driverId &&
      !(await this.prisma.user.findFirst({
        where: { id: recipientId, companyId: trip.companyId },
        select: { id: true },
      }));
    if (recipientId && !recipientIsStale) {
      void (async () => {
        const senderName = fullName(message.sender);
        const plate = message.trip?.truck?.plate;
        await this.push.sendLocalizedToUsers(
          [recipientId],
          (lang) => ({
            title: pushTitle.trip(
              plate,
              senderName,
              t(lang, 'push.newMessage'),
            ),
            body: dto.content.slice(0, 200),
          }),
          {
            sound: 'push_message.mp3',
            channelId: 'chat',
            whenActive: 'skip',
            tag: chatTag.trip(dto.tripId),
            data: {
              type: 'MESSAGE',
              tripId: dto.tripId,
              // The manager app opens a trip chat through its truck.
              truckId: message.trip?.truckId,
              messageId: message.id,
            },
          },
        );
      })();
    }

    return message;
  }

  // 24-hour edit window — author-only, rejects deleted/system messages and
  // stale edits. Returns the updated message ready for emit to the trip room.
  async editMessage(messageId: string, userId: string, content: string) {
    const trimmed = content.trim();
    if (!trimmed) {
      throw new ForbiddenException('errors.messageNotEmpty');
    }
    const msg = await this.prisma.message.findUnique({
      where: { id: messageId },
    });
    if (!msg) throw new NotFoundException('errors.messageNotFound');
    if (msg.senderId !== userId) {
      throw new ForbiddenException('errors.editOwnMessages');
    }
    if (msg.deletedAt) {
      throw new ForbiddenException('errors.cannotEditDeleted');
    }
    if (msg.isSystem) {
      throw new ForbiddenException('errors.systemMessagesNotEditable');
    }
    const ageMs = Date.now() - msg.createdAt.getTime();
    if (ageMs > EDIT_WINDOW_MS) {
      throw new ForbiddenException('errors.editWindowPassed');
    }
    return this.prisma.message.update({
      where: { id: messageId },
      data: { content: trimmed, editedAt: new Date() },
      include: {
        sender: { select: { id: true, firstName: true, lastName: true, avatar: true, status: true, statusUntil: true, lastSeenAt: true, role: true } },
        session: { select: { driverId: true, managerId: true } },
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
  }

  // Drivers can only delete their own; managers can delete any. Returns the
  // tripId so the controller can broadcast `messageDeleted` to the room.
  async remove(
    id: string,
    requester: Requester,
  ): Promise<{ tripId: string }> {
    const msg = await this.prisma.message.findUnique({ where: { id } });
    if (!msg) throw new NotFoundException('errors.messageNotFound');
    // "Managers can delete any" — any in their own company.
    const msgTrip = await assertTripAccess(this.prisma, msg.tripId, requester, {
      includeDeleted: true,
    }).catch(() => {
      throw new NotFoundException('errors.messageNotFound');
    });
    // A deleted trip's chat is read-only.
    if (msgTrip.deletedAt) throw new ForbiddenException('errors.tripDeleted');

    const isManager = ['ADMIN', 'TEAMLEAD', 'MANAGER'].includes(requester.role);
    if (!isManager && msg.senderId !== requester.id) {
      throw new ForbiddenException('errors.cannotDeleteMessage');
    }

    // Soft delete — keep the row so the bubble can show "Message deleted".
    await this.prisma.message.update({
      where: { id },
      data: { deletedAt: new Date(), content: "" },
    });
    return { tripId: msg.tripId };
  }

  // Unread summary for the manager — one SQL round-trip. CTEs:
  //   unread      → in-scope unread messages flagged active/past
  //   trip_counts → per-trip count + truckId + is_active flag
  //   truck_totals→ per-truck aggregates + jsonb_object_agg for tripUnread
  //   ranked/latest → latest unread message per truck (window function)
  // json_build_object hydrates the snippet inline so JS just renames keys.
  async getUnreadSummary(
    companyId: string,
    requesterId: string,
    requesterRole: string,
  ) {
    // Unread badges are for the LIVE chat only — mirrors
    // TripChatSessionsService.getVisibleSessionIds:
    //  - ADMIN: no filter (sees the whole company).
    //  - Anyone else: unread only from trips where they are the CURRENT
    //    participant. Replaced managers/drivers and team leads get no
    //    badges here — those chats are reachable via the archive.
    const sessionFilter =
      requesterRole === 'ADMIN'
        ? Prisma.empty
        : Prisma.sql`AND (t."driverId" = ${requesterId} OR t."managerId" = ${requesterId})
            AND m."sessionId" IN (
              SELECT id FROM "TripChatSession"
              WHERE "driverId" = ${requesterId} OR "managerId" = ${requesterId}
            )`;

    // Trip documents have no chat session, so they can't reuse the
    // session-scoped filter above — gate them on current trip participation
    // instead (same "live chat only" intent, minus the per-session check).
    const docParticipantFilter =
      requesterRole === 'ADMIN'
        ? Prisma.empty
        : Prisma.sql`AND (t."driverId" = ${requesterId} OR t."managerId" = ${requesterId})`;

    type Row = {
      truckId: string;
      plate: string;
      total_unread: number;
      active_trip_unread: number;
      past_trips_unread: number;
      trip_unread: Record<string, number>;
      latest_message: {
        content: string;
        senderName: string;
        tripId: string;
        isActiveTrip: boolean;
        createdAt: string;
      } | null;
    };

    const rows = await this.prisma.$queryRaw<Row[]>(Prisma.sql`
      WITH unread AS (
        SELECT m.id, m."tripId", m."senderId", m.content, m."createdAt",
               t."truckId",
               (t.status IN ('ASSIGNED','ACCEPTED','ON_WAY','ON_SITE','LOADED'))
                 AS is_active
        FROM "Message" m
        JOIN "Trip" t ON t.id = m."tripId"
        WHERE m."isRead" = false
          AND m."senderId" != ${requesterId}
          AND t."companyId" = ${companyId}
          AND t."deletedAt" IS NULL
          ${sessionFilter}
        UNION ALL
        -- Attachments count toward unread too. Trip docs use a single shared
        -- isRead flag; fall back to the filename when there's no caption.
        SELECT td.id, td."tripId", td."uploadedBy" AS "senderId",
               CASE WHEN td."fileType" = 'AUDIO' THEN ${voicePreviewSql('td')}
                    ELSE COALESCE(NULLIF(td.caption, ''), td."fileName") END AS content,
               td."createdAt",
               t."truckId",
               (t.status IN ('ASSIGNED','ACCEPTED','ON_WAY','ON_SITE','LOADED'))
                 AS is_active
        FROM "TripDocument" td
        JOIN "Trip" t ON t.id = td."tripId"
        WHERE td."isRead" = false
          AND td."uploadedBy" != ${requesterId}
          AND td."deletedAt" IS NULL
          AND t."companyId" = ${companyId}
          AND t."deletedAt" IS NULL
          ${docParticipantFilter}
      ),
      trip_counts AS (
        SELECT "tripId", "truckId", is_active, COUNT(*)::int AS cnt
        FROM unread
        GROUP BY "tripId", "truckId", is_active
      ),
      truck_totals AS (
        SELECT "truckId",
               SUM(cnt)::int AS total_unread,
               SUM(CASE WHEN is_active THEN cnt ELSE 0 END)::int AS active_trip_unread,
               SUM(CASE WHEN is_active THEN 0 ELSE cnt END)::int AS past_trips_unread,
               jsonb_object_agg("tripId"::text, cnt) AS trip_unread
        FROM trip_counts
        GROUP BY "truckId"
      ),
      ranked AS (
        SELECT *, ROW_NUMBER() OVER (
          PARTITION BY "truckId" ORDER BY "createdAt" DESC
        ) AS rn
        FROM unread
      ),
      latest AS (SELECT * FROM ranked WHERE rn = 1)
      SELECT
        tt."truckId",
        tr.plate,
        tt.total_unread,
        tt.active_trip_unread,
        tt.past_trips_unread,
        tt.trip_unread,
        CASE WHEN l.id IS NULL THEN NULL ELSE
          json_build_object(
            'content', l.content,
            'senderName', TRIM(CONCAT_WS(' ', s."firstName", s."lastName")),
            'tripId', l."tripId",
            'isActiveTrip', l.is_active,
            'createdAt', l."createdAt"
          )
        END AS latest_message
      FROM truck_totals tt
      JOIN "Truck" tr ON tr.id = tt."truckId"
      LEFT JOIN latest l ON l."truckId" = tt."truckId"
      LEFT JOIN "User" s ON s.id = l."senderId"
      ORDER BY tt.total_unread DESC
    `);

    // Apply the "Driver" fallback for empty senderName (matches the old
    // fullName(...) || 'Driver' behaviour).
    const items = rows.map((r) => {
      let latestMessage = r.latest_message;
      if (latestMessage && !latestMessage.senderName) {
        latestMessage = { ...latestMessage, senderName: 'Driver' };
      }
      return {
        truckId: r.truckId,
        plate: r.plate,
        totalUnread: r.total_unread,
        activeTripUnread: r.active_trip_unread,
        pastTripsUnread: r.past_trips_unread,
        tripUnread: r.trip_unread,
        latestMessage,
      };
    });

    return {
      total: items.reduce((s, i) => s + i.totalUnread, 0),
      items,
    };
  }

  // Unread summary for the driver — one SQL round-trip. CTEs:
  //   unread      → in-scope unread messages (driver's trips, sessions
  //                 they participated in) flagged active/past
  //   trip_counts → per-trip aggregates
  //   ranked/latest → latest unread message per trip (window function)
  // json_build_object hydrates the snippet inline.
  async getDriverUnreadSummary(driverId: string) {
    type Row = {
      tripId: string;
      unread: number;
      is_active: boolean;
      trip_title: string;
      latest_message: {
        content: string;
        senderName: string;
        createdAt: string;
      } | null;
    };

    const rows = await this.prisma.$queryRaw<Row[]>(Prisma.sql`
      WITH unread AS (
        SELECT m.id, m."tripId", m."senderId", m.content, m."createdAt",
               t.title AS trip_title,
               (t.status IN ('ASSIGNED','ACCEPTED','ON_WAY','ON_SITE','LOADED'))
                 AS is_active
        FROM "Message" m
        JOIN "Trip" t ON t.id = m."tripId"
        WHERE m."isRead" = false
          AND m."senderId" != ${driverId}
          AND t."driverId" = ${driverId}
          AND t."deletedAt" IS NULL
          AND t."companyId" = (SELECT "companyId" FROM "User" WHERE id = ${driverId})
          AND m."sessionId" IN (
            SELECT id FROM "TripChatSession" WHERE "driverId" = ${driverId}
          )
        UNION ALL
        -- Attachments count toward unread too (single shared isRead flag).
        SELECT td.id, td."tripId", td."uploadedBy" AS "senderId",
               CASE WHEN td."fileType" = 'AUDIO' THEN ${voicePreviewSql('td')}
                    ELSE COALESCE(NULLIF(td.caption, ''), td."fileName") END AS content,
               td."createdAt",
               t.title AS trip_title,
               (t.status IN ('ASSIGNED','ACCEPTED','ON_WAY','ON_SITE','LOADED'))
                 AS is_active
        FROM "TripDocument" td
        JOIN "Trip" t ON t.id = td."tripId"
        WHERE td."isRead" = false
          AND td."uploadedBy" != ${driverId}
          AND td."deletedAt" IS NULL
          AND t."driverId" = ${driverId}
          AND t."deletedAt" IS NULL
          AND t."companyId" = (SELECT "companyId" FROM "User" WHERE id = ${driverId})
      ),
      trip_counts AS (
        SELECT "tripId", trip_title, is_active, COUNT(*)::int AS unread
        FROM unread
        GROUP BY "tripId", trip_title, is_active
      ),
      ranked AS (
        SELECT *, ROW_NUMBER() OVER (
          PARTITION BY "tripId" ORDER BY "createdAt" DESC
        ) AS rn
        FROM unread
      ),
      latest AS (SELECT * FROM ranked WHERE rn = 1)
      SELECT
        tc."tripId",
        tc.unread,
        tc.is_active,
        tc.trip_title,
        CASE WHEN l.id IS NULL THEN NULL ELSE
          json_build_object(
            'content', l.content,
            'senderName', TRIM(CONCAT_WS(' ', s."firstName", s."lastName")),
            'createdAt', l."createdAt"
          )
        END AS latest_message
      FROM trip_counts tc
      LEFT JOIN latest l ON l."tripId" = tc."tripId"
      LEFT JOIN "User" s ON s.id = l."senderId"
      ORDER BY l."createdAt" DESC NULLS LAST
    `);

    let activeTripUnread = 0;
    let pastTripsUnread = 0;
    const tripUnread: Record<string, number> = {};

    const items = rows.map((r) => {
      if (r.is_active) activeTripUnread += r.unread;
      else pastTripsUnread += r.unread;
      tripUnread[r.tripId] = r.unread;
      let latestMessage = r.latest_message;
      if (latestMessage && !latestMessage.senderName) {
        latestMessage = { ...latestMessage, senderName: 'Manager' };
      }
      return {
        tripId: r.tripId,
        unread: r.unread,
        isActiveTrip: r.is_active,
        tripTitle: r.trip_title,
        latestMessage,
      };
    });

    return {
      total: activeTripUnread + pastTripsUnread,
      activeTripUnread,
      pastTripsUnread,
      tripUnread,
      items,
    };
  }

  // Mark every unread message AND document in a trip *not authored/uploaded
  // by* `readerId` as read. Returns the IDs that were just flipped, so the
  // gateway can emit a precise event to the senders rather than refetching
  // the whole history.
  //
  // Was: findMany + updateMany per resource (4 round-trips total).
  // Now: UPDATE ... RETURNING id (the IDs come back from the same query),
  // and both resources flipped in parallel — 2 round-trips wall time
  // instead of 4.
  async markTripRead(
    tripId: string,
    readerId: string,
  ): Promise<{ messageIds: string[]; documentIds: string[] }> {
    // ✓✓ means "the recipient read it", so only a PARTICIPANT of the
    // conversation may set it — the session's driver or manager, whatever
    // their role. An admin / teamlead / other manager merely viewing the chat
    // (admins can see every session) used to flip the driver's messages to
    // read although the trip's manager never saw them.
    const sessionIds = (
      await this.prisma.tripChatSession.findMany({
        where: {
          tripId,
          OR: [{ driverId: readerId }, { managerId: readerId }],
        },
        select: { id: true },
      })
    ).map((s) => s.id);
    // Trip documents have no session — only the trip's current driver or
    // manager may mark them read.
    const trip = await this.prisma.trip.findFirst({
      where: { id: tripId },
      select: { driverId: true, managerId: true },
    });
    const canReadDocs =
      !!trip && (trip.driverId === readerId || trip.managerId === readerId);

    const messagesPromise: Promise<Array<{ id: string }>> =
      sessionIds.length === 0
        ? Promise.resolve([])
        : this.prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
            UPDATE "Message"
            SET "isRead" = true
            WHERE "sessionId" IN (${Prisma.join(sessionIds)})
              AND "isRead" = false
              AND "senderId" != ${readerId}
            RETURNING id
          `);

    const documentsPromise: Promise<Array<{ id: string }>> = !canReadDocs
      ? Promise.resolve([])
      : this.prisma.$queryRaw<Array<{ id: string }>>(
          Prisma.sql`
            UPDATE "TripDocument"
            SET "isRead" = true
            WHERE "tripId" = ${tripId}
              AND "isRead" = false
              AND "uploadedBy" != ${readerId}
            RETURNING id
          `,
        );

    const [updatedMessages, updatedDocs] = await Promise.all([
      messagesPromise,
      documentsPromise,
    ]);

    // Read here or on another device: the reader's phones drop the tray entry.
    if (updatedMessages.length + updatedDocs.length > 0) {
      void this.push.signalChatRead(readerId, chatTag.trip(tripId));
    }
    return {
      messageIds: updatedMessages.map((r) => r.id),
      documentIds: updatedDocs.map((r) => r.id),
    };
  }
}
