import { ForbiddenException, NotFoundException } from '@nestjs/common';
import type { PrismaService } from '../prisma/prisma.service';
import { findPosition, parsePosition, shortLink } from './position';
import { SavedPlacesService } from './saved-places.service';

describe('parsePosition', () => {
  it.each([
    ['48.74, 7.36', [48.74, 7.36]],
    ['48.74 7.36', [48.74, 7.36]],
    ['https://www.google.com/maps?q=48.74,7.36', [48.74, 7.36]],
    ['https://www.google.com/maps/search/48.74,+7.36?entry=tts', [48.74, 7.36]],
    [
      'https://www.google.com/maps/place/TIR/@50.1,8.1,17z/data=!3d48.74!4d7.36',
      [48.74, 7.36],
    ],
    ['https://www.google.com/maps/@51.5,-0.12,15z', [51.5, -0.12]],
    [
      'https://consent.google.com/m?continue=https%3A%2F%2Fwww.google.com%2Fmaps%2Fsearch%2F48.74%2C%2B7.36',
      [48.74, 7.36],
    ],
  ])('reads %s', (text, at) => expect(parsePosition(text)).toEqual(at));

  it('reads degrees', () => {
    const [lat, lng] = parsePosition('52°31\'12.0"N 1°30\'00.0"W')!;
    expect(lat).toBeCloseTo(52.52, 4);
    expect(lng).toBeCloseTo(-1.5, 4);
  });

  it.each(['', 'Saverne', '99.5, 7.3', 'https://maps.app.goo.gl/abc'])(
    'refuses %s',
    (text) => expect(parsePosition(text)).toBeNull(),
  );
});

describe('shortLink', () => {
  it('takes only Google short links', () => {
    expect(shortLink('Parking https://maps.app.goo.gl/PMX3u-b?g=1')).toBe(
      'https://maps.app.goo.gl/PMX3u-b',
    );
    expect(shortLink('https://maps.app.goo.gl.evil.com/a')).toBeNull();
    expect(shortLink('http://localhost/maps.app.goo.gl/a')).toBeNull();
  });
});

describe('written coordinates', () => {
  it.each([
    `49°39'09"N 5°48'47.9"E`,
    `49° 39' 9" N, 5° 48' 47.9" E`,
    `49°39′09″N 5°48′47.9″E`,
    `49°39'09''N 5°48'47.9''E`,
    `N 49° 39.15' E 5° 48.798'`,
    `N49.6525 E5.8133`,
    '49.6525N, 5.8133E',
    '49.6525° N, 5.8133° E',
    '49.6525°, 5.8133°',
    'E 5.8133 N 49.6525',
    '49,6525 5,8133',
    '49,6525, 5,8133',
    '49,6525; 5,8133',
    '(49.6525, 5.8133)',
    '49.6525 5.8133',
    'GPS: 49.6525, 5.8133',
    'lat: 49.6525, lng: 5.8133',
  ])('reads %s', (text) => {
    const [lat, lng] = parsePosition(text)!;
    expect(lat).toBeCloseTo(49.6525, 3);
    expect(lng).toBeCloseTo(5.8133, 3);
  });

  it('knows west and south', () => {
    expect(parsePosition('52.5N 1.5W')).toEqual([52.5, -1.5]);
    expect(parsePosition('52.5 -1.5')).toEqual([52.5, -1.5]);
  });

  it.each([
    '55 040',
    '10 115',
    'E14 5AB',
    'E14 5',
    'N10 5',
    '253 01',
    '8/2',
    'Hauptstr. 5, 7',
  ])('leaves %s to the address search', (text) =>
    expect(parsePosition(text)).toBeNull(),
  );
});

describe('findPosition', () => {
  const fetchMock = jest.spyOn(global, 'fetch');
  afterAll(() => fetchMock.mockRestore());

  it('asks Google only about a short link', async () => {
    fetchMock.mockResolvedValue(
      new Response(null, {
        status: 302,
        headers: { location: 'https://www.google.com/maps?q=48.74,7.36' },
      }),
    );
    expect(await findPosition('48.74, 7.36')).toEqual([48.74, 7.36]);
    expect(await findPosition('Saverne')).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await findPosition('https://maps.app.goo.gl/abc')).toEqual([
      48.74, 7.36,
    ]);
  });
});

describe('SavedPlacesService', () => {
  const existing = {
    id: 's1',
    name: 'TIR',
    coords: '48.74, 7.36',
    kind: 'PARKING',
  };
  const setup = () => {
    const prisma = {
      user: { findUnique: jest.fn().mockResolvedValue({ companyId: 'c1' }) },
      savedParking: {
        findMany: jest.fn().mockResolvedValue([existing]),
        create: jest.fn(({ data }: { data: object }) => Promise.resolve(data)),
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
        findUnique: jest.fn().mockResolvedValue(existing),
      },
    };
    return {
      prisma,
      service: new SavedPlacesService(prisma as unknown as PrismaService),
    };
  };

  it('saves a new place for the company of the one who sent it', async () => {
    const { service } = setup();
    const res = await service.save('driver', {
      position: '50.1, 8.2',
      name: ' Hof ',
      fee: false,
    });
    expect(res).toEqual({
      created: true,
      parking: expect.objectContaining({
        companyId: 'c1',
        createdById: 'driver',
        name: 'Hof',
        coords: '50.10000, 8.20000',
        kind: 'PARKING',
        fee: false,
      }) as object,
    });
  });

  it('does not touch a place saved on the same spot', async () => {
    const { service, prisma } = setup();
    const res = await service.save('driver', {
      position: '48.7401, 7.3601',
      name: 'Other',
    });
    expect(res).toEqual({ created: false, parking: existing });
    expect(prisma.savedParking.create).not.toHaveBeenCalled();
  });

  it('keeps an industrial zone apart from a parking on the same spot', async () => {
    const { service } = setup();
    const res = await service.save('m', {
      position: '48.74, 7.36',
      kind: 'INDUSTRIAL',
    });
    expect(res.created).toBe(true);
  });

  it('adds the coordinates to a taken or missing name', async () => {
    const { service } = setup();
    const a = await service.save('m', { position: '50.1, 8.2', name: 'TIR' });
    expect(a.parking.name).toBe('TIR (50.100, 8.200)');
    const b = await service.save('m', { position: '50.1, 8.2' });
    expect(b.parking.name).toBe('P (50.100, 8.200)');
  });

  it('keeps the comment, an empty one clears it, none leaves it', async () => {
    const { service, prisma } = setup();
    const { parking } = await service.save('driver', {
      position: '50.1, 8.2',
      note: '  narrow entrance ',
    });
    expect(parking.note).toBe('narrow entrance');

    prisma.savedParking.updateMany.mockResolvedValue({ count: 1 });
    await service.update('m', 's1', { note: ' ' });
    await service.update('m', 's1', { fee: false });
    const data = prisma.savedParking.updateMany.mock.calls.map(
      ([q]: [{ data: { note?: string | null } }]) => q.data.note,
    );
    expect(data).toEqual([null, undefined]);
  });

  it('looks at the places of all companies, corrects any of them', async () => {
    const { service, prisma } = setup();
    await expect(
      service.update('m', 's9', { fee: true }),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.savedParking.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 's9' } }),
    );
    await service.save('m', { position: '50.1, 8.2' });
    const [query] = prisma.savedParking.findMany.mock.calls[0] as [object];
    expect(query).not.toHaveProperty('where');
  });

  it('refuses a person without a company, unless it is an admin', async () => {
    const { service, prisma } = setup();
    prisma.user.findUnique.mockResolvedValue({
      companyId: null,
      role: 'MANAGER',
    });
    await expect(
      service.save('m', { position: '50.1, 8.2' }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    prisma.user.findUnique.mockResolvedValue({
      companyId: null,
      role: 'ADMIN',
    });
    expect(
      (await service.save('a', { position: '50.1, 8.2' })).parking,
    ).toMatchObject({ companyId: null });
  });
});
