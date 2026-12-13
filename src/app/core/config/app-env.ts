function requiredEnv(name: string, value: string | undefined): string {
  if (!value) {
    throw new Error(`Se requiere la siguiente variable de entorno: ${name}`);
  }

  return value;
}

function optionalEnv(value: string | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

export const appEnv = {
  /** Public Sentry DSN; without it error monitoring stays off (local runs, tests, forks). */
  sentryDsn: optionalEnv(import.meta.env.NG_APP_SENTRY_DSN),

  sentryEnvironment: optionalEnv(import.meta.env.NG_APP_SENTRY_ENVIRONMENT) ?? 'production',

  primeNgKey: requiredEnv('NG_APP_PRIMENG_UI_KEY', import.meta.env.NG_APP_PRIMENG_UI_KEY),

  supabaseUrl: requiredEnv('NG_APP_SUPABASE_URL', import.meta.env.NG_APP_SUPABASE_URL),

  supabasePublishableKey: requiredEnv(
    'NG_APP_SUPABASE_PUBLISHABLE_KEY',
    import.meta.env.NG_APP_SUPABASE_PUBLISHABLE_KEY,
  ),
} as const;
