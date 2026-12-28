import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import type { PrismaService } from '../prisma/prisma.service';
import {
  SavePositionNoteDto,
  SaveRouteNoteDto,
  SaveVehicleNoteDto,
} from './dto/map-notes.dto';
import { MapNotesService } from './map-notes.service';

const setup = (
  rows: { kind: string; value: unknown }[] = [],
  sent: { lat: number; lng: number; takenAt: Date } | null = null,
) => {
  const mapNote = {
    findMany: jest.fn().mockResolvedValue(rows),
    upsert: jest.fn().mockResolvedValue({}),
    deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
  };
  const user = {
    findUnique: jest.fn().mockResolvedValue({ companyId: 'c1' }),
  };
  const truck = {
    findFirst: jest
      .fn()
      .mockResolvedValue({ currentDriver: { position: sent } }),
  };
  return {
    mapNote,
    truck,
    service: new MapNotesService({
      mapNote,
      user,
      truck,
    } as unknown as PrismaService),
  };
};

describe('MapNotesService', () => {
  it("reads only the caller's notes", async () => {
    const { service, mapNote } = setup();
    expect(await service.get('u1', 't1', 'trip1')).toEqual({
      route: null,
      vehicle: null,
      position: null,
    });
    expect(mapNote.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ userId: 'u1' }) as object,
      }),
    );
  });

  it('forgets a position after 12 hours', async () => {
    const at = [51, 14];
    const position = (hours: number) => ({
      kind: 'POSITION',
      value: { at, time: Date.now() - hours * 3_600_000, next: null },
    });
    const fresh = await setup([position(11)]).service.get('u', 't', 't');
    expect(fresh.position).toMatchObject({ at });
    const old = await setup([position(13)]).service.get('u', 't', 't');
    expect(old.position).toBeNull();
  });

  it("shows the newer of the hand-set position and the driver's", async () => {
    const hour = 3_600_000;
    const now = Date.now();
    const note = (at: unknown, ago: number) => ({
      kind: 'POSITION',
      value: { at, time: now - ago * hour, next: 's1' },
    });
    const sent = { lat: 50, lng: 10, takenAt: new Date(now - 2 * hour) };
    const get = async (rows: { kind: string; value: unknown }[]) =>
      (await setup(rows, sent).service.get('u', 't', 't')).position;

    expect(await get([])).toEqual({
      at: [50, 10],
      time: now - 2 * hour,
      next: null,
    });
    expect(await get([note([51, 14], 3)])).toMatchObject({
      at: [50, 10],
      next: 's1',
    });
    expect(await get([note([51, 14], 1)])).toMatchObject({ at: [51, 14] });
    // Taken off by hand after it was sent.
    expect(await get([note(null, 1)])).toBeNull();
    expect(await get([note(null, 3)])).toMatchObject({ at: [50, 10] });
  });

  it("asks for the driver's position only within the caller's company", async () => {
    const { service, truck } = setup();
    await service.get('u', 't1', 't1');
    expect(truck.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 't1', companyId: 'c1' } }),
    );
    truck.findFirst.mockClear();
    await service.get('u', 'free', 'free');
    expect(truck.findFirst).not.toHaveBeenCalled();
  });

  it('keeps a changed route, removes an empty one', async () => {
    const { service, mapNote } = setup();
    const vias = [{ id: 'v', at: [51, 14] as [number, number], after: '' }];
    await service.saveRoute('u', { trip: 'a', vias });
    expect(mapNote.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ update: { value: { vias } } }),
    );
    await service.saveRoute('u', { trip: 'a', vias: [], order: [] });
    expect(mapNote.deleteMany).toHaveBeenCalledWith({
      where: { userId: 'u', kind: 'ROUTE', of: 'a' },
    });
  });

  it('does not trust a clock that runs ahead', async () => {
    const { service, mapNote } = setup();
    await service.savePosition('u', {
      truck: 't',
      at: [51, 14],
      time: Date.now() + 9e9,
    });
    const [{ update }] = mapNote.upsert.mock.calls[0] as [
      { update: { value: { time: number } } },
    ];
    expect(update.value.time).toBeLessThanOrEqual(Date.now());
  });
});

describe('map note DTOs', () => {
  const errors = (cls: new () => object, body: object) =>
    validateSync(plainToInstance(cls, body)).length;
  const via = { id: 'v', at: [51, 14], after: '' };

  it('checks the route', () => {
    const ok = { trip: 'a-1', vias: [via], placed: { s1: [51, 14] } };
    expect(errors(SaveRouteNoteDto, ok)).toBe(0);
    expect(errors(SaveRouteNoteDto, { ...ok, trip: 'a/b' })).toBe(1);
    expect(
      errors(SaveRouteNoteDto, { ...ok, vias: [{ ...via, at: [99, 1] }] }),
    ).toBe(1);
    expect(errors(SaveRouteNoteDto, { ...ok, placed: { s1: 'x' } })).toBe(1);
    expect(errors(SaveRouteNoteDto, { ...ok, placed: [] })).toBe(1);
  });

  it('checks the sizes and the position', () => {
    const v = {
      truck: 't',
      height: 4,
      length: 16.5,
      weight: 40,
      avoidFerries: false,
    };
    expect(errors(SaveVehicleNoteDto, v)).toBe(0);
    expect(errors(SaveVehicleNoteDto, { ...v, height: 9 })).toBe(1);
    expect(errors(SavePositionNoteDto, { truck: 't', at: null })).toBe(0);
    expect(errors(SavePositionNoteDto, { truck: 't', at: [1] })).toBe(1);
  });
});
