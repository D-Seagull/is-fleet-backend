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

type Tx = Prisma.TransactionClient;

/** Why a company can't be deleted right now (preview shows these). */
export type PurgeGate = 'ownCompany' | 'active' | 'systemUser' | 'hasAdmin';

export type PurgeCounts = Record<string, number>;

/** Thrown inside the preview's transaction to roll the dry run back. */
class DryRunRollback extends Error {
  constructor(
    readonly counts: PurgeCounts,
    readonly files: number,
  ) {
    super('dry-run rollback');
  }
}

// A demo company is small, but the purge is dozens of statements in one
// transaction — give it room (same budget as the road-places sync).
const TX_OPTS = { timeout: 120_000, maxWait: 20_000 };
const FILE_BATCH = 100;

/**
 * Permanent removal of a company and everything it owns — for clearing demo
 * firms out of the database. Deactivation stays the normal tool; this is the
 * irreversible one, so it is gated (platform ADMIN, company already
 * deactivated, typed name) and previewed by a real dry run.
 *
 * Almost every relation is RESTRICT, so rows go leaf → root inside ONE
 * transaction: any failure rolls everything back. Kept on purpose: AiUsage
 * (cost history; FK sets null) and the auth audit trail (SetNull).
 *
 * Person-to-person data of the company's users goes too, even with people of
 * other companies (DMs, ratings, reactions) — the sender row disappears, so it
 * can't be kept. Company records of OTHER companies that point at these users
 * (their trips, trip chats, groups…) block the delete instead: those aren't
 * ours to erase.
 *
 * Storage files are removed after the commit, best-effort.
 */
@Injectable()
export class CompanyPurgeService {
  private readonly logger = new Logger(CompanyPurgeService.name);

  constructor(
    private prisma: PrismaService,
    private storage: SupabaseStorageService,
    private gateway: MessagesGateway,
  ) {}

  /** What would go, plus everything that currently blocks it. */
  async preview(companyId: string, adminId: string) {
    const company = await this.loadCompany(companyId);
    const gates = await this.gates(company, adminId);
    const crossLinks = await this.crossLinks(this.prisma, companyId);
    const crossCompanyDms = await this.prisma.directMessage.count({
      where: {
        OR: [
          {
            sender: { companyId },
            receiver: { companyId: { not: companyId } },
          },
          {
            receiver: { companyId },
            sender: { companyId: { not: companyId } },
          },
        ],
      },
    });

    let counts: PurgeCounts;
    let files = 0;
    let dryRunError: string | null = null;
    const blocked = gates.length > 0 || Object.keys(crossLinks).length > 0;

    if (blocked) {
      counts = await this.estimate(companyId);
    } else {
      // The real delete, rolled back — exact numbers, and proof the FK order
      // holds for THIS company before anything is removed for real.
      counts = {};
      try {
        await this.prisma.$transaction(async (tx) => {
          const result = await this.purgeInTx(tx, companyId);
          throw new DryRunRollback(result.counts, new Set(result.files).size);
        }, TX_OPTS);
      } catch (e) {
        if (e instanceof DryRunRollback) {
          counts = e.counts;
          files = e.files;
        } else {
          dryRunError = this.describe(e);
          counts = await this.estimate(companyId);
          this.logger.warn(
            `purge dry run of ${companyId} failed: ${dryRunError}`,
          );
        }
      }
    }

    return {
      company,
      gates,
      crossLinks,
      crossCompanyDms,
      counts,
      files,
      dryRunError,
      canDelete: !blocked && dryRunError === null,
    };
  }

  /** The irreversible delete. `confirmName` must equal the company's name. */
  async hardDelete(companyId: string, adminId: string, confirmName: string) {
    const company = await this.loadCompany(companyId);
    if ((confirmName ?? '').trim() !== company.name.trim()) {
      throw new BadRequestException('errors.confirmNameMismatch');
    }
    const gates = await this.gates(company, adminId);
    if (gates.length > 0) {
      throw new ForbiddenException(GATE_ERRORS[gates[0]]);
    }

    const userIds = (
      await this.prisma.user.findMany({
        where: { companyId },
        select: { id: true },
      })
    ).map((u) => u.id);

    let result: { counts: PurgeCounts; files: string[] };
    try {
      result = await this.prisma.$transaction(async (tx) => {
        // Re-checked inside the transaction: nothing may have changed since
        // the preview was opened.
        const links = await this.crossLinks(tx, companyId);
        if (Object.keys(links).length > 0) {
          throw new ConflictException('errors.companyHasCrossLinks');
        }
        return this.purgeInTx(tx, companyId);
      }, TX_OPTS);
    } catch (e) {
      if (
        e instanceof Prisma.PrismaClientKnownRequestError &&
        e.code === 'P2003'
      ) {
        this.logger.error(
          `hard delete of ${companyId} blocked by a foreign key: ${JSON.stringify(e.meta)}`,
        );
        throw new ConflictException('errors.companyHasCrossLinks');
      }
      throw e;
    }

    for (const id of userIds) this.gateway.disconnectSockets(id);
    const filesFailed = await this.removeFiles(result.files);

    this.logger.warn(
      `COMPANY HARD-DELETED by admin ${adminId}: ${companyId} "${company.name}" ` +
        `${JSON.stringify(result.counts)} files=${new Set(result.files).size} filesFailed=${filesFailed}`,
    );
    return {
      deleted: true,
      counts: result.counts,
      files: new Set(result.files).size,
      filesFailed,
    };
  }

  // ─── internals ────────────────────────────────────────────────────────────

  private async loadCompany(id: string) {
    const company = await this.prisma.company.findUnique({
      where: { id },
      select: { id: true, name: true, isActive: true },
    });
    if (!company) throw new NotFoundException('errors.companyNotFound');
    return company;
  }

  private async gates(
    company: { id: string; isActive: boolean },
    adminId: string,
  ): Promise<PurgeGate[]> {
    const [admin, systemUsers, admins] = await Promise.all([
      this.prisma.user.findUnique({
        where: { id: adminId },
        select: { companyId: true },
      }),
      this.prisma.user.count({
        where: { companyId: company.id, isSystem: true },
      }),
      this.prisma.user.count({
        where: { companyId: company.id, role: 'ADMIN' },
      }),
    ]);
    const gates: PurgeGate[] = [];
    if (admin?.companyId === company.id) gates.push('ownCompany');
    if (company.isActive) gates.push('active');
    if (systemUsers > 0) gates.push('systemUser');
    // Platform admin accounts are never collateral of a demo clean-up.
    if (admins > 0) gates.push('hasAdmin');
    return gates;
  }

  /**
   * Records of OTHER companies that point at this company's users. Non-zero
   * entries block the delete (only non-zero ones are returned).
   */
  private async crossLinks(db: Tx, companyId: string) {
    const inU = { companyId };
    const other = { companyId: { not: companyId } };
    const [
      trips,
      tripChats,
      tripMessages,
      tripDocuments,
      tripComments,
      tripFinance,
      orderFiles,
      groups,
      groupMessages,
      groupDocuments,
      alarms,
      announcements,
      announcementDrafts,
      advanceRequests,
    ] = await Promise.all([
      db.trip.count({
        where: { ...other, OR: [{ driver: inU }, { manager: inU }] },
      }),
      db.tripChatSession.count({
        where: { trip: other, OR: [{ driver: inU }, { manager: inU }] },
      }),
      db.message.count({ where: { trip: other, sender: inU } }),
      db.tripDocument.count({ where: { trip: other, uploader: inU } }),
      db.tripComment.count({ where: { trip: other, driver: inU } }),
      db.tripFinance.count({ where: { trip: other, updatedBy: inU } }),
      db.tripOrderFile.count({ where: { trip: other, uploadedBy: inU } }),
      db.group.count({ where: { ...other, creator: inU } }),
      db.groupMessage.count({ where: { group: other, sender: inU } }),
      db.groupMessageDocument.count({ where: { group: other, uploader: inU } }),
      db.alarm.count({
        where: { ...other, OR: [{ creator: inU }, { target: inU }] },
      }),
      db.announcement.count({ where: { ...other, creator: inU } }),
      db.announcementDraft.count({ where: { ...other, creator: inU } }),
      db.advanceRequest.count({ where: { ...other, driver: inU } }),
    ]);
    const all: PurgeCounts = {
      trips,
      tripChats,
      tripMessages,
      tripDocuments,
      tripComments,
      tripFinance,
      orderFiles,
      groups,
      groupMessages,
      groupDocuments,
      alarms,
      announcements,
      announcementDrafts,
      advanceRequests,
    };
    return Object.fromEntries<number>(
      Object.entries(all).filter(([, n]) => n > 0),
    );
  }

  /** Rough scale when the dry run can't run (company blocked). */
  private async estimate(companyId: string): Promise<PurgeCounts> {
    const [users, trucks, trips, groups] = await Promise.all([
      this.prisma.user.count({ where: { companyId } }),
      this.prisma.truck.count({ where: { companyId } }),
      this.prisma.trip.count({ where: { companyId } }),
      this.prisma.group.count({ where: { companyId } }),
    ]);
    return { users, trucks, trips, groups };
  }

  /**
   * Deletes the company leaf → root. Returns per-table counts and every
   * storage path the deleted rows held (removed only after the commit).
   */
  private async purgeInTx(tx: Tx, companyId: string) {
    const ofC = { companyId };
    const inU = { companyId };
    const c: PurgeCounts = {};
    const files: string[] = [];
    const keep = (...paths: Array<string | null | undefined>) => {
      for (const p of paths) if (p) files.push(p);
    };

    const tripMsgs = { OR: [{ trip: ofC }, { sender: inU }] };
    const tripDocs = { OR: [{ trip: ofC }, { uploader: inU }] };
    const dms = { OR: [{ sender: inU }, { receiver: inU }] };
    const dmDocs = { OR: [{ uploader: inU }, { otherUser: inU }] };
    const groupMsgs = { OR: [{ group: ofC }, { sender: inU }] };
    const groupDocs = { OR: [{ group: ofC }, { uploader: inU }] };

    // 1. Snapshot the storage paths before their rows go.
    const company = await tx.company.findUnique({
      where: { id: companyId },
      select: { logoPublicId: true },
    });
    keep(company?.logoPublicId);
    const [users, groups, tDocs, dDocs, gDocs, orders, bugs] =
      await Promise.all([
        tx.user.findMany({ where: ofC, select: { avatarPublicId: true } }),
        tx.group.findMany({ where: ofC, select: { avatarPublicId: true } }),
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
          where: { trip: ofC },
          select: { storagePath: true },
        }),
        tx.bugReport.findMany({
          where: { OR: [ofC, { reporter: inU }] },
          select: { screenshots: true },
        }),
      ]);
    for (const u of users) keep(u.avatarPublicId);
    for (const g of groups) keep(g.avatarPublicId);
    for (const d of [...tDocs, ...dDocs, ...gDocs]) {
      keep(d.fileUrl, d.publicId, d.thumbPath);
    }
    for (const o of orders) keep(o.storagePath);
    for (const b of bugs) keep(...b.screenshots);

    // 2. Break the cycles and release pointers from outside the company.
    await tx.truck.updateMany({
      where: ofC,
      data: { currentDriverId: null, managerId: null },
    });
    await tx.truck.updateMany({
      where: { currentDriver: inU },
      data: { currentDriverId: null },
    });
    await tx.truck.updateMany({
      where: { manager: inU },
      data: { managerId: null },
    });
    await tx.user.updateMany({
      where: ofC,
      data: { managerId: null, teamleadId: null },
    });
    await tx.user.updateMany({
      where: { manager: inU },
      data: { managerId: null },
    });
    await tx.user.updateMany({
      where: { teamlead: inU },
      data: { teamleadId: null },
    });
    await tx.message.updateMany({
      where: tripMsgs,
      data: { replyToId: null, replyToDocumentId: null },
    });
    await tx.tripDocument.updateMany({
      where: tripDocs,
      data: { replyToMessageId: null, replyToDocumentId: null },
    });
    await tx.directMessage.updateMany({
      where: dms,
      data: { replyToId: null, replyToDocumentId: null },
    });
    await tx.directMessageDocument.updateMany({
      where: dmDocs,
      data: { replyToMessageId: null, replyToDocumentId: null },
    });
    await tx.groupMessage.updateMany({
      where: groupMsgs,
      data: { replyToId: null, replyToDocumentId: null },
    });
    await tx.groupMessageDocument.updateMany({
      where: groupDocs,
      data: { replyToMessageId: null, replyToDocumentId: null },
    });

    // 3. Rows without a foreign key that would be left pointing at nothing.
    c.reactions = await tx.$executeRaw`
      DELETE FROM "MessageReaction" r
      WHERE r."userId" IN (SELECT id FROM "User" WHERE "companyId" = ${companyId})
         OR (r."targetType" = 'TRIP' AND r."targetId" IN (
              SELECT m.id FROM "Message" m
              JOIN "Trip" t ON t.id = m."tripId"
              WHERE t."companyId" = ${companyId}))
         OR (r."targetType" = 'DM' AND r."targetId" IN (
              SELECT d.id FROM "DirectMessage" d
              WHERE d."senderId" IN (SELECT id FROM "User" WHERE "companyId" = ${companyId})
                 OR d."receiverId" IN (SELECT id FROM "User" WHERE "companyId" = ${companyId})))
         OR (r."targetType" = 'GROUP' AND r."targetId" IN (
              SELECT gm.id FROM "GroupMessage" gm
              JOIN "Group" g ON g.id = gm."groupId"
              WHERE g."companyId" = ${companyId}))`;
    await tx.$executeRaw`
      DELETE FROM "HiddenConversation"
      WHERE "peerId" IN (SELECT id FROM "User" WHERE "companyId" = ${companyId})`;

    // 4. Trips (stops, finance, order files, status events and chat
    //    sessions cascade with the trip).
    c.alarms = (
      await tx.alarm.deleteMany({
        where: {
          OR: [ofC, { trip: ofC }, { creator: inU }, { target: inU }],
        },
      })
    ).count;
    c.tripMessages = (await tx.message.deleteMany({ where: tripMsgs })).count;
    c.tripDocuments = (
      await tx.tripDocument.deleteMany({ where: tripDocs })
    ).count;
    c.tripComments = (
      await tx.tripComment.deleteMany({
        where: { OR: [{ trip: ofC }, { driver: inU }] },
      })
    ).count;
    c.trips = (await tx.trip.deleteMany({ where: ofC })).count;

    // 5. Groups and announcements.
    await tx.groupMessageRead.deleteMany({
      where: { OR: [{ user: inU }, { message: { group: ofC } }] },
    });
    c.groupMessages = (
      await tx.groupMessage.deleteMany({ where: groupMsgs })
    ).count;
    c.groupDocuments = (
      await tx.groupMessageDocument.deleteMany({ where: groupDocs })
    ).count;
    await tx.groupManager.deleteMany({
      where: { OR: [{ group: ofC }, { manager: inU }] },
    });
    await tx.groupTruck.deleteMany({
      where: { OR: [{ group: ofC }, { truck: ofC }] },
    });
    await tx.announcementRead.deleteMany({
      where: { OR: [{ user: inU }, { announcement: ofC }] },
    });
    c.announcements = (
      await tx.announcement.deleteMany({
        where: { OR: [ofC, { creator: inU }] },
      })
    ).count;
    await tx.announcementDraft.deleteMany({
      where: { OR: [ofC, { creator: inU }] },
    });
    c.groups = (await tx.group.deleteMany({ where: ofC })).count;

    // 6. Trucks (board pins, memos and day plans cascade).
    await tx.truckNote.deleteMany({
      where: { OR: [{ truck: ofC }, { user: inU }] },
    });
    await tx.dayPlan.deleteMany({ where: ofC });
    c.trucks = (await tx.truck.deleteMany({ where: ofC })).count;

    // 7. People: their direct chats, ratings, requests, reports — then them.
    //    Tokens, push tokens, transfers and hidden chats cascade.
    c.directDocuments = (
      await tx.directMessageDocument.deleteMany({ where: dmDocs })
    ).count;
    c.directMessages = (
      await tx.directMessage.deleteMany({ where: dms })
    ).count;
    await tx.driverRating.deleteMany({
      where: { OR: [{ driver: inU }, { ratedBy: inU }] },
    });
    await tx.managerRating.deleteMany({
      where: { OR: [{ manager: inU }, { ratedBy: inU }] },
    });
    await tx.otpCode.deleteMany({ where: { user: inU } });
    await tx.advanceRequest.deleteMany({
      where: { OR: [ofC, { driver: inU }] },
    });
    c.bugReports = (
      await tx.bugReport.deleteMany({ where: { OR: [ofC, { reporter: inU }] } })
    ).count;
    await tx.savedParking.deleteMany({ where: ofC });
    await tx.driverTransfer.deleteMany({ where: { fromCompanyId: companyId } });
    c.users = (await tx.user.deleteMany({ where: ofC })).count;

    // 8. The company itself (AiUsage keeps its rows, companyId → null).
    await tx.company.delete({ where: { id: companyId } });

    return { counts: c, files };
  }

  /** Best-effort; returns how many paths could not be removed. */
  private async removeFiles(paths: string[]): Promise<number> {
    // Old rows may carry a full URL instead of a storage key — skip those.
    const unique = [...new Set(paths)].filter((p) => !/^https?:\/\//i.test(p));
    let failed = 0;
    for (let i = 0; i < unique.length; i += FILE_BATCH) {
      const [first, ...rest] = unique.slice(i, i + FILE_BATCH);
      try {
        await this.storage.deleteFile(first, ...rest);
      } catch (e) {
        failed += 1 + rest.length;
        this.logger.warn(
          `purge: ${1 + rest.length} files kept in storage: ${(e as Error).message}`,
        );
      }
    }
    return failed;
  }

  private describe(e: unknown): string {
    if (e instanceof Prisma.PrismaClientKnownRequestError) {
      return `${e.code} ${JSON.stringify(e.meta ?? {})}`;
    }
    return e instanceof Error ? e.message : String(e);
  }
}

const GATE_ERRORS: Record<PurgeGate, string> = {
  ownCompany: 'errors.cannotDeleteOwnCompany',
  active: 'errors.companyMustBeDeactivated',
  systemUser: 'errors.companyHasSystemUser',
  hasAdmin: 'errors.companyHasAdmin',
};
