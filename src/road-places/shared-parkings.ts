import { ForbiddenException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { PrismaService } from '../prisma/prisma.service';
import { kmBetween, type LatLng } from './geo';
import { parsePosition } from './position';

/** Closer than this to a saved one = the same place. */
const SAME_KM = 0.1;

/** What every company may know about a parking: not who added it. */
export const PARKING_FIELDS = {
  id: true,
  name: true,
  address: true,
  coords: true,
  guarded: true,
  kind: true,
  fee: true,
  note: true,
} satisfies Prisma.SavedParkingSelect;

export interface ParkingEditor {
  /** null = an admin outside any company. */
  companyId: string | null;
  isAdmin: boolean;
}

export async function parkingEditor(
  prisma: PrismaService,
  userId: string,
): Promise<ParkingEditor> {
  const me = await prisma.user.findUnique({
    where: { id: userId },
    select: { companyId: true, role: true },
  });
  const isAdmin = me?.role === 'ADMIN';
  if (!me || (!me.companyId && !isAdmin))
    throw new ForbiddenException('errors.forbidden');
  return { companyId: me.companyId, isAdmin };
}

/** The saved place on this very spot, if there is one. */
export function onSameSpot<T extends { kind: string; coords: string | null }>(
  saved: T[],
  kind: string,
  at: LatLng,
): T | undefined {
  return saved.find((s) => {
    const p = s.kind === kind && s.coords ? parsePosition(s.coords) : null;
    return p && kmBetween(p, at) < SAME_KM;
  });
}
