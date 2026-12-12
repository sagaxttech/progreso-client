import { TestBed } from '@angular/core/testing';
import { AuthChangeEvent, Session, SupabaseClient } from '@supabase/supabase-js';
import { Database } from '../supabase/database.types';
import { SUPABASE } from '../supabase/supabase-client';
import { SupabaseAuthRepository } from './supabase-auth.repository';

describe('SupabaseAuthRepository auth-state subscription', () => {
  let callback: ((event: AuthChangeEvent, session: Session | null) => void) | undefined;
  let unsubscribe: ReturnType<typeof vi.fn>;
  let repository: SupabaseAuthRepository;

  beforeEach(() => {
    unsubscribe = vi.fn();
    const supabase = {
      auth: {
        onAuthStateChange: vi.fn(
          (listener: (event: AuthChangeEvent, session: Session | null) => void) => {
            callback = listener;
            return { data: { subscription: { unsubscribe } } };
          },
        ),
      },
    } as unknown as SupabaseClient<Database>;

    TestBed.configureTestingModule({
      providers: [SupabaseAuthRepository, { provide: SUPABASE, useValue: supabase }],
    });
    repository = TestBed.inject(SupabaseAuthRepository);
  });

  afterEach(() => TestBed.resetTestingModule());

  it('forwards only the domain auth events and returns an unsubscribe function', () => {
    const listener = vi.fn();
    const unsubscribeFromRepository = repository.subscribeToAuthStateChanges(listener);
    const session = { user: { id: 'user-1' } } as Session;

    callback?.('INITIAL_SESSION', null);
    callback?.('SIGNED_IN', session);
    callback?.('SIGNED_OUT', null);
    callback?.('TOKEN_REFRESHED', session);
    callback?.('USER_UPDATED', session);
    callback?.('PASSWORD_RECOVERY', session);

    expect(listener.mock.calls).toEqual([
      ['INITIAL_SESSION', null],
      ['SIGNED_IN', 'user-1'],
      ['SIGNED_OUT', null],
      ['TOKEN_REFRESHED', 'user-1'],
      ['USER_UPDATED', 'user-1'],
    ]);
    unsubscribeFromRepository();
    expect(unsubscribe).toHaveBeenCalledOnce();
  });
});

describe('SupabaseAuthRepository transient vs authoritative error classification', () => {
  const activeRow = {
    id: 'collector-1',
    dni: '70000001',
    full_name: 'Collector Test',
    role: 'collector',
    active: true,
    must_change_pin: false,
  };

  function setup(overrides: {
    getUser?: ReturnType<typeof vi.fn>;
    singleProfile?: ReturnType<typeof vi.fn>;
    rpc?: ReturnType<typeof vi.fn>;
  }) {
    const single =
      overrides.singleProfile ?? vi.fn().mockResolvedValue({ data: activeRow, error: null });
    const supabase = {
      auth: {
        onAuthStateChange: vi.fn(() => ({ data: { subscription: { unsubscribe: vi.fn() } } })),
        getUser:
          overrides.getUser ??
          vi.fn().mockResolvedValue({ data: { user: { id: 'collector-1' } }, error: null }),
      },
      from: vi.fn(() => ({
        select: vi.fn(() => ({
          eq: vi.fn(() => ({ single })),
        })),
      })),
      rpc: overrides.rpc ?? vi.fn(),
    } as unknown as SupabaseClient<Database>;

    TestBed.configureTestingModule({
      providers: [SupabaseAuthRepository, { provide: SUPABASE, useValue: supabase }],
    });
    return TestBed.inject(SupabaseAuthRepository);
  }

  afterEach(() => TestBed.resetTestingModule());

  it('throws NETWORK instead of returning null when getUser fails due to a transient fetch error', async () => {
    const retryableError = Object.assign(new Error('Failed to fetch'), {
      name: 'AuthRetryableFetchError',
      status: 0,
    });
    const repo = setup({
      getUser: vi.fn().mockResolvedValue({ data: { user: null }, error: retryableError }),
    });

    await expect(repo.currentUser()).rejects.toMatchObject({
      name: 'AppError',
      code: 'NETWORK',
    });
  });

  it('returns null when getUser reports an unauthenticated or revoked session', async () => {
    const missingSession = Object.assign(new Error('Auth session missing!'), {
      name: 'AuthSessionMissingError',
      status: 400,
    });
    const repo = setup({
      getUser: vi.fn().mockResolvedValue({ data: { user: null }, error: missingSession }),
    });

    await expect(repo.currentUser()).resolves.toBeNull();
  });

  it('classifies profile statement timeouts as SUPABASE_CONNECTION and 0-row RLS denials as SUPABASE_RLS', async () => {
    const timeoutRepo = setup({
      singleProfile: vi.fn().mockResolvedValue({
        data: null,
        error: { code: '57014', message: 'canceling statement due to statement timeout' },
      }),
    });
    await expect(timeoutRepo.currentUser()).rejects.toMatchObject({
      name: 'AppError',
      code: 'SUPABASE_CONNECTION',
    });

    TestBed.resetTestingModule();
    const rlsRepo = setup({
      singleProfile: vi.fn().mockResolvedValue({
        data: null,
        error: {
          code: 'PGRST116',
          message: 'JSON object requested, multiple (or no) rows returned',
        },
      }),
    });
    await expect(rlsRepo.currentUser()).rejects.toMatchObject({
      name: 'AppError',
      code: 'SUPABASE_RLS',
    });
  });

  it('classifies current_access_status network/timeout errors separately from 42501 denials', async () => {
    const networkRepo = setup({
      rpc: vi.fn().mockResolvedValue({
        data: null,
        error: { code: '', message: 'TypeError: Failed to fetch' },
      }),
    });
    await expect(networkRepo.currentAccessStatus()).rejects.toMatchObject({
      name: 'AppError',
      code: 'NETWORK',
    });

    TestBed.resetTestingModule();
    const timeoutRepo = setup({
      rpc: vi.fn().mockResolvedValue({
        data: null,
        error: { code: '57014', message: 'canceling statement due to statement timeout' },
      }),
    });
    await expect(timeoutRepo.currentAccessStatus()).rejects.toMatchObject({
      name: 'AppError',
      code: 'SUPABASE_CONNECTION',
    });

    TestBed.resetTestingModule();
    const deniedRepo = setup({
      rpc: vi.fn().mockResolvedValue({
        data: null,
        error: { code: '42501', message: 'permission denied for function current_access_status' },
      }),
    });
    await expect(deniedRepo.currentAccessStatus()).rejects.toMatchObject({
      name: 'AppError',
      code: 'AUTH_UNAUTHORIZED',
    });
  });
});
