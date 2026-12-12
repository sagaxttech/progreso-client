import { inject, Service } from '@angular/core';
import { FunctionsHttpError, SupabaseClient } from '@supabase/supabase-js';
import { AuthRepository, AuthStateEvent } from '../repositories/auth.repository';
import { SUPABASE } from '../supabase/supabase-client';
import { AccessStatus, ChangePinInput, Profile } from '../models/profile.model';
import { AppError, AppErrorCode } from '../errors/app-error';
import { Database } from '../supabase/database.types';

interface LoginFunctionResponse {
  user: { id: string };
  session: { access_token: string; refresh_token: string };
}

const TRANSIENT_SQLSTATES = new Set([
  '57014',
  '57P01',
  '57P02',
  '57P03',
  '08000',
  '08001',
  '08003',
  '08006',
  '53300',
  'PGRST000',
  'PGRST001',
  'PGRST002',
]);

function classifyTransportError(error: unknown): 'NETWORK' | 'SUPABASE_CONNECTION' | null {
  if (error == null || typeof error !== 'object') return null;

  const candidate = error as {
    name?: unknown;
    code?: unknown;
    status?: unknown;
    message?: unknown;
  };

  if (candidate.name === 'AuthRetryableFetchError' || candidate.status === 0) {
    return 'NETWORK';
  }

  if (typeof candidate.status === 'number' && candidate.status >= 500) {
    return 'SUPABASE_CONNECTION';
  }

  if (typeof candidate.code === 'string' && TRANSIENT_SQLSTATES.has(candidate.code)) {
    return 'SUPABASE_CONNECTION';
  }

  if (typeof candidate.message === 'string') {
    const normalized = candidate.message.toLowerCase();
    if (
      normalized.includes('failed to fetch') ||
      normalized.includes('load failed') ||
      normalized.includes('networkerror') ||
      normalized.includes('fetch failed') ||
      normalized.includes('network request failed')
    ) {
      return 'NETWORK';
    }
    if (normalized.includes('statement timeout')) {
      return 'SUPABASE_CONNECTION';
    }
  }

  return null;
}

@Service({
  autoProvided: false,
})
export class SupabaseAuthRepository implements AuthRepository {
  private readonly supabase = inject(SUPABASE) as SupabaseClient<Database>;

  async login(dni: string, pin: string): Promise<Profile> {
    const { data, error } = await this.supabase.functions.invoke<LoginFunctionResponse>('login', {
      body: { dni, pin },
    });

    if (error || !data?.session || !data.user) {
      throw await this.functionError(error, 'DNI o PIN incorrecto.', 'AUTH_INVALID_CREDENTIALS');
    }

    const { error: sessionError } = await this.supabase.auth.setSession({
      access_token: data.session.access_token,
      refresh_token: data.session.refresh_token,
    });

    if (sessionError) {
      throw new AppError('AUTH_INVALID_CREDENTIALS', 'No se pudo iniciar sesión.', sessionError);
    }

    const profile = await this.fetchProfile(data.user.id);

    if (!profile.active) {
      await this.logout();
      throw new AppError('AUTH_UNAUTHORIZED', 'Usuario inactivo. Contacte al administrador.');
    }

    return profile;
  }

  async currentUser(): Promise<Profile | null> {
    const {
      data: { user },
      error,
    } = await this.supabase.auth.getUser();

    if (error) {
      const transportCode = classifyTransportError(error);
      if (transportCode) {
        throw new AppError(transportCode, 'No se pudo verificar la sesión actual.', error);
      }
      return null;
    }

    if (!user) {
      return null;
    }
    return this.fetchProfile(user.id);
  }

  subscribeToAuthStateChanges(
    listener: (event: AuthStateEvent, sessionUserId: string | null) => void,
  ): () => void {
    const {
      data: { subscription },
    } = this.supabase.auth.onAuthStateChange((event, session) => {
      if (
        event === 'INITIAL_SESSION' ||
        event === 'SIGNED_IN' ||
        event === 'SIGNED_OUT' ||
        event === 'TOKEN_REFRESHED' ||
        event === 'USER_UPDATED'
      ) {
        listener(event, session?.user.id ?? null);
      }
    });

    return () => subscription.unsubscribe();
  }

  async currentAccessStatus(): Promise<AccessStatus> {
    const { data, error } = await this.supabase.rpc('current_access_status');
    const row = data?.[0];

    if (error || !row) {
      const transportCode = classifyTransportError(error);
      throw new AppError(
        transportCode ?? 'AUTH_UNAUTHORIZED',
        'No se pudo verificar el horario de acceso.',
        error,
      );
    }

    return {
      allowed: row.allowed,
      role: row.role,
      serverNow: row.server_now,
      opensAt: row.opens_at,
      closesAt: row.closes_at,
    };
  }

  async changePin(input: ChangePinInput): Promise<void> {
    const { data, error } = await this.supabase.functions.invoke<{ changed: boolean }>(
      'change-pin',
      { body: input },
    );

    if (error) {
      throw await this.functionError(error, 'No se pudo cambiar el PIN.');
    }

    if (!data?.changed) {
      throw new AppError('SUPABASE_RPC', 'El cambio de PIN no fue confirmado.');
    }
  }

  async logout(): Promise<void> {
    const { error } = await this.supabase.auth.signOut();
    if (error) {
      throw new AppError('SUPABASE_RPC', error.message, error);
    }
  }

  private async fetchProfile(userId: string): Promise<Profile> {
    const { data, error } = await this.supabase
      .from('profiles')
      .select('id,dni,full_name,role,active,must_change_pin')
      .eq('id', userId)
      .single();

    if (error || !data) {
      const transportCode = classifyTransportError(error);
      throw new AppError(
        transportCode ?? 'SUPABASE_RLS',
        'No se pudo cargar el perfil del usuario',
        error,
      );
    }

    return {
      id: data.id,
      dni: data.dni,
      fullName: data.full_name,
      role: data.role,
      active: data.active,
      mustChangePin: data.must_change_pin,
    };
  }

  private async functionError(
    error: unknown,
    fallback: string,
    code: AppErrorCode = 'SUPABASE_RPC',
  ): Promise<AppError> {
    let message = fallback;

    if (error instanceof FunctionsHttpError) {
      try {
        const body = (await error.context.json()) as { error?: string; message?: string };
        message = body.message ?? message;
        if (body.error === 'COLLECTOR_ACCESS_CLOSED') {
          code = 'AUTH_UNAUTHORIZED';
        } else if (body.error === 'ACCESS_STATUS_UNAVAILABLE') {
          code = 'SUPABASE_CONNECTION';
        }
      } catch {
        // Infrastructure errors may return an empty response.
      }
    }

    return new AppError(code, message, error);
  }
}
