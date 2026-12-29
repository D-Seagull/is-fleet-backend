import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from 'src/prisma/prisma.service';
import { SupabaseStorageService } from 'src/supabase-storage/supabase-storage.service';
import { MessagesGateway } from 'src/messages/messages.gateway';
import { fullName } from 'src/common/utils/full-name';
import {
  DryRunRollback,
  PURGE_TX_OPTS,
  describeError,
  fileBag,
  removeFiles,
  uniqueFiles,
  type PurgeCounts,
} from './purge-common';

type Tx = Prisma.TransactionClient;

/** Why a user can't be hard-deleted (preview shows these). */
export type UserPurgeGate = 'self' | 'systemUser' | 'admin';

const GATE_ERRORS: Record<UserPurgeGate, string> = {
  self: 'errors.cannotDeleteSelf',
  systemUser: 'errors.userIsSystem',
  admin: 'errors.userIsAdmin',
};

/**
 * Permanent removal of ONE person and everything hanging on them — for
 * clearing test accounts out of live companies. The ordinary "delete account"
 * only anonymises (company records must survive); this one doesn't:
 *  - trips where they are the driver or the manager go WHOLE (stops, chat,
 *    documents, finance, order files, alarms of those trips);
 *  - groups they created go whole (messages, files, members, announcements);
 *  - their own posts elsewhere go (trip / group / direct messages and files,
 *    comments, finance edits, order files, alarms, announcements, notes);
 *  - person-level rows go (ratings, reactions, reads, tokens, codes, bug
 *    reports, requests, transfers, board pins / memos);
 *  - pointers at them are released (truck driver / manager, colleagues'
 *    manager / teamlead, foreign trip-chat sessions, replies to their posts).
 * One transaction, previewed by a real dry run; storage after the commit.
 */
@Injectable()
export class UserPurgeService {
  private readonly logger = new Logger(UserPurgeService.name);

  constructor(
    private prisma: PrismaService,
    private storage: SupabaseStorageService,
    private gateway: MessagesGateway,
  ) {}

  async preview(userId: string, adminId: string) {
    const user = await this.loadUser(userId);
    const gates = this.gates(user, adminId);

    let counts: PurgeCounts = {};
    let files = 0;
    let dryRunError: string | null = null;
    if (gates.length === 0) {
      try {
        await this.prisma.$transaction(async (tx) => {
          const r = await this.purgeInTx(tx, userId);
          throw new DryRunRollback(r.counts, uniqueFiles(r.files));
        }, PURGE_TX_OPTS);
      } catch (e) {
        if (e instanceof DryRunRollback) {
          counts = e.counts;
          files = e.files;
        } else {
          dryRunError = describeError(e);
          this.logger.warn(
            `user purge dry run of ${userId} failed: ${dryRunError}`,
          );
        }
      }
    }

    return {
      user: {
        id: user.id,
        name: user.name,
        role: user.role,
        company: user.company,
      },
      gates,
      counts,
      files,
      dryRunError,
      canDelete: gates.length === 0 && dryRunError === null,
    };
  }

  /** The irreversible delete. `confirmName` must equal the person's name. */
  async hardDelete(userId: string, adminId: string, confirmName: string) {
    const user = await this.loadUser(userId);
    if ((confirmName ?? '').trim() !== user.name.trim()) {
      throw new BadRequestException('errors.confirmNameMismatch');
    }
    const gates = this.gates(user, adminId);
    if (gates.length > 0) throw new ForbiddenException(GATE_ERRORS[gates[0]]);

    let result: { counts: PurgeCounts; files: string[] };
    try {
      result = await this.prisma.$transaction(
        (tx) => this.purgeInTx(tx, userId),
        PURGE_TX_OPTS,
      );
    } catch (e) {
      if (
        e instanceof Prisma.PrismaClientKnownRequestError &&
        e.code === 'P2003'
      ) {
        this.logger.error(
          `hard delete of user ${userId} blocked by a foreign key: ${JSON.stringify(e.meta)}`,
        );
        throw new ConflictException('errors.userHasLinks');
      }
      throw e;
    }

    this.gateway.disconnectSockets(userId);
    const filesFailed = await removeFiles(
      this.storage,
      this.logger,
      result.files,
    );
    this.logger.warn(
      `USER HARD-DELETED by admin ${adminId}: ${userId} "${user.name}" ` +
        `(${user.role}, company ${user.company?.name ?? '—'}) ` +
        `${JSON.stringify(result.counts)} files=${uniqueFiles(result.files)} filesFailed=${filesFailed}`,
    );
    return {
      deleted: true,
      counts: result.counts,
      files: uniqueFiles(result.files),
      filesFailed,
    };
  }

  // ─── internals ────────────────────────────────────────────────────────────

  private async loadUser(id: string) {
    const u = await this.prisma.user.findUnique({
      where: { id },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        role: true,
        isSystem: true,
        company: { select: { id: true, name: true } },
      },
    });
    if (!u) throw new NotFoundException('errors.userNotFound');
    return { ...u, name: fullName(u) };
  }

  private gates(
    user: { id: string; role: string; isSystem: boolean },
    adminId: string,
  ): UserPurgeGate[] {
    const gates: UserPurgeGate[] = [];
    if (user.id === adminId) gates.push('self');
    if (user.isSystem) gates.push('systemUser');
    // Platform admin accounts are never removed this way.
    if (user.role === 'ADMIN') gates.push('admin');
    return gates;
  }

  private async purgeInTx(tx: Tx, userId: string) {
    const c: PurgeCounts = {};
    const { files, keep } = fileBag();

    // What goes whole: their trips and the groups they created.
    const myTrips = { OR: [{ driverId: userId }, { managerId: userId }] };
    const groupIds = (
      await tx.group.findMany({
        where: { createdBy: userId },
        select: { id: true },
      })
    ).map((g) => g.id);
    const myGroups = { id: { in: groupIds } };

    const tripMsgs = { OR: [{ trip: myTrips }, { senderId: userId }] };
    const tripDocs = { OR: [{ trip: myTrips }, { uploadedBy: userId }] };
    const dms = { OR: [{ senderId: userId }, { receiverId: userId }] };
    const dmDocs = { OR: [{ uploadedBy: userId }, { otherUserId: userId }] };
    const groupMsgs = {
      OR: [{ groupId: { in: groupIds } }, { senderId: userId }],
    };
    const groupDocs = {
      OR: [{ groupId: { in: groupIds } }, { uploadedBy: userId }],
    };
    const announcements = {
      OR: [{ createdBy: userId }, { groupId: { in: groupIds } }],
    };

    // 1. Storage paths, before their rows go.
    const [me, groups, tDocs, dDocs, gDocs, orders, bugs] = await Promise.all([
      tx.user.findUnique({
        where: { id: userId },
        select: { avatarPublicId: true },
      }),
      tx.group.findMany({ where: myGroups, select: { avatarPublicId: true } }),
      tx.tripDocument.findMany({
        where: tripDocs,
        select: { fileUrl: true, publicId: true, thumbPath: true },
      }),
      tx.directMessageDocument.findMany({
        where: dmDocs,
        select: { fileUrl: true, publicId: true, thumbPath: true },
      }),
      tx.groupMessageDocument.findMany({
        where: groupDocs,
        select: { fileUrl: true, publicId: true, thumbPath: true },
      }),
      tx.tripOrderFile.findMany({
        where: { OR: [{ trip: myTrips }, { uploadedById: userId }] },
        select: { storagePath: true },
      }),
      tx.bugReport.findMany({
        where: { reporterId: userId },
        select: { screenshots: true },
      }),
    ]);
    keep(me?.avatarPublicId);
    for (const g of groups) keep(g.avatarPublicId);
    for (const d of [...tDocs, ...dDocs, ...gDocs]) {
      keep(d.fileUrl, d.publicId, d.thumbPath);
    }
    for (const o of orders) keep(o.storagePath);
    for (const b of bugs) keep(...b.screenshots);

    // 2. Release pointers at them, and replies (by anyone) to what goes.
    await tx.truck.updateMany({
      where: { currentDriverId: userId },
      data: { currentDriverId: null },
    });
    await tx.truck.updateMany({
      where: { managerId: userId },
      data: { managerId: null },
    });
    await tx.user.updateMany({
      where: { managerId: userId },
      data: { managerId: null },
    });
    await tx.user.updateMany({
      where: { teamleadId: userId },
      data: { teamleadId: null },
    });
    // Chat sessions of trips that stay (their own trips' sessions cascade).
    await tx.tripChatSession.updateMany({
      where: { driverId: userId, trip: { NOT: myTrips } },
      data: { driverId: null },
    });
    await tx.tripChatSession.updateMany({
      where: { managerId: userId, trip: { NOT: myTrips } },
      data: { managerId: null },
    });
    await tx.message.updateMany({
      where: { replyTo: tripMsgs },
      data: { replyToId: null },
    });
    await tx.message.updateMany({
      where: { replyToDocument: tripDocs },
      data: { replyToDocumentId: null },
    });
    await tx.tripDocument.updateMany({
      where: { replyTo: tripMsgs },
      data: { replyToMessageId: null },
    });
    await tx.tripDocument.updateMany({
      where: { replyToDocument: tripDocs },
      data: { replyToDocumentId: null },
    });
    await tx.directMessage.updateMany({
      where: { replyTo: dms },
      data: { replyToId: null },
    });
    await tx.directMessage.updateMany({
      where: { replyToDocument: dmDocs },
      data: { replyToDocumentId: null },
    });
    await tx.directMessageDocument.updateMany({
      where: { replyTo: dms },
      data: { replyToMessageId: null },
    });
    await tx.directMessageDocument.updateMany({
      where: { replyToDocument: dmDocs },
      data: { replyToDocumentId: null },
    });
    await tx.groupMessage.updateMany({
      where: { replyTo: groupMsgs },
      data: { replyToId: null },
    });
    await tx.groupMessage.updateMany({
      where: { replyToDocument: groupDocs },
      data: { replyToDocumentId: null },
    });
    await tx.groupMessageDocument.updateMany({
      where: { replyTo: groupMsgs },
      data: { replyToMessageId: null },
    });
    await tx.groupMessageDocument.updateMany({
      where: { replyToDocument: groupDocs },
      data: { replyToDocumentId: null },
    });

    // 3. Rows without a foreign key that would point at nothing.
    c.reactions = await tx.$executeRaw`
      DELETE FROM "MessageReaction" r
      WHERE r."userId" = ${userId}
         OR (r."targetType" = 'TRIP' AND r."targetId" IN (
              SELECT m.id FROM "Message" m
              JOIN "Trip" t ON t.id = m."tripId"
              WHERE t."driverId" = ${userId} OR t."managerId" = ${userId}
                 OR m."senderId" = ${userId}))
         OR (r."targetType" = 'DM' AND r."targetId" IN (
              SELECT d.id FROM "DirectMessage" d
              WHERE d."senderId" = ${userId} OR d."receiverId" = ${userId}))
         OR (r."targetType" = 'GROUP' AND r."targetId" IN (
              SELECT gm.id FROM "GroupMessage" gm
              JOIN "Group" g ON g.id = gm."groupId"
              WHERE g."createdBy" = ${userId} OR gm."senderId" = ${userId}))`;
    await tx.$executeRaw`
      DELETE FROM "HiddenConversation" WHERE "peerId" = ${userId}`;

    // 4. Trips: their posts anywhere, then their trips whole (stops,
    //    finance, order files, status events and sessions cascade).
    c.alarms = (
      await tx.alarm.deleteMany({
        where: {
          OR: [
            { createdById: userId },
            { targetUserId: userId },
            { trip: myTrips },
          ],
        },
      })
    ).count;
    c.tripMessages = (await tx.message.deleteMany({ where: tripMsgs })).count;
    c.tripDocuments = (
      await tx.tripDocument.deleteMany({ where: tripDocs })
    ).count;
    await tx.tripComment.deleteMany({
      where: { OR: [{ trip: myTrips }, { driverId: userId }] },
    });
    // Finance / order files they touched on trips that stay.
    await tx.tripFinance.deleteMany({ where: { updatedById: userId } });
    await tx.tripOrderFile.deleteMany({ where: { uploadedById: userId } });
    c.trips = (await tx.trip.deleteMany({ where: myTrips })).count;

    // 5. Groups they created (whole) and their posts in other groups.
    await tx.groupMessageRead.deleteMany({
      where: { OR: [{ userId }, { message: groupMsgs }] },
    });
    c.groupMessages = (
      await tx.groupMessage.deleteMany({ where: groupMsgs })
    ).count;
    c.groupDocuments = (
      await tx.groupMessageDocument.deleteMany({ where: groupDocs })
    ).count;
    await tx.groupManager.deleteMany({
      where: { OR: [{ managerId: userId }, { groupId: { in: groupIds } }] },
    });
    await tx.groupTruck.deleteMany({ where: { groupId: { in: groupIds } } });
    await tx.announcementRead.deleteMany({
      where: { OR: [{ userId }, { announcement: announcements }] },
    });
    await tx.announcement.deleteMany({ where: announcements });
    await tx.announcementDraft.deleteMany({ where: announcements });
    c.groups = (await tx.group.deleteMany({ where: myGroups })).count;

    // 6. Person-level rows; tokens, push tokens, transfers, hidden chats,
    //    board pins and truck memos cascade with the user.
    await tx.truckNote.deleteMany({ where: { userId } });
    c.directDocuments = (
      await tx.directMessageDocument.deleteMany({ where: dmDocs })
    ).count;
    c.directMessages = (
      await tx.directMessage.deleteMany({ where: dms })
    ).count;
    await tx.driverRating.deleteMany({
      where: { OR: [{ driverId: userId }, { ratedById: userId }] },
    });
    await tx.managerRating.deleteMany({
      where: { OR: [{ managerId: userId }, { ratedById: userId }] },
    });
    await tx.otpCode.deleteMany({ where: { userId } });
    await tx.advanceRequest.deleteMany({ where: { driverId: userId } });
    c.bugReports = (
      await tx.bugReport.deleteMany({ where: { reporterId: userId } })
    ).count;

    await tx.user.delete({ where: { id: userId } });
    c.users = 1;
    return { counts: c, files };
  }
}
