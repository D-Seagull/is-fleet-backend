import { ConfigService } from '@nestjs/config';
import { SupabaseStorageService } from './supabase-storage.service';

const createSignedUrl = jest.fn();
jest.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    storage: {
      from: () => ({
        createSignedUrl: (...args: unknown[]) =>
          createSignedUrl(...args) as unknown,
      }),
    },
  }),
}));

const ok = { data: { signedUrl: 'https://signed' }, error: null };
const hiccup = {
  data: null,
  error: {
    name: 'StorageApiError',
    message: '<none>',
    status: 500,
    statusCode: '500',
  },
};
const gone = {
  data: null,
  error: { message: 'Object not found', status: 400, statusCode: '404' },
};

describe('SupabaseStorageService signing', () => {
  let service: SupabaseStorageService;

  beforeEach(() => {
    createSignedUrl.mockReset();
    service = new SupabaseStorageService({
      getOrThrow: () => 'x',
    } as unknown as ConfigService);
  });

  it('survives a brief storage failure', async () => {
    createSignedUrl.mockResolvedValueOnce(hiccup).mockResolvedValueOnce(ok);
    await expect(service.getSignedUrlOrNull('a.jpg')).resolves.toBe(
      'https://signed',
    );
    expect(createSignedUrl).toHaveBeenCalledTimes(2);
  });

  it('still throws when storage stays down, naming the status', async () => {
    createSignedUrl.mockResolvedValue(hiccup);
    await expect(service.getSignedUrlOrNull('a.jpg')).rejects.toThrow(
      /<none> \(StorageApiError, HTTP 500, code 500\)/,
    );
    expect(createSignedUrl).toHaveBeenCalledTimes(3);
  });

  it('reports a missing file at once, without retrying', async () => {
    createSignedUrl.mockResolvedValue(gone);
    await expect(service.getSignedUrlOrNull('a.jpg')).resolves.toBeNull();
    expect(createSignedUrl).toHaveBeenCalledTimes(1);
  });
});
