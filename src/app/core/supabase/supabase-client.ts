import { InjectionToken, inject } from '@angular/core';
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { appEnv } from '../config/app-env';
import { ErrorMonitoringService } from '../monitoring/error-monitoring';
import { createMonitoredFetch } from '../monitoring/monitored-fetch';
import { Database } from './database.types';

export const SUPABASE = new InjectionToken<SupabaseClient>('SUPABASE', {
  providedIn: 'root',
  factory: () =>
    createClient<Database>(
      appEnv.supabaseUrl,
      appEnv.supabasePublishableKey,
      // Stores catch Supabase errors and show toasts, so the ErrorHandler never sees them.
      { global: { fetch: createMonitoredFetch(inject(ErrorMonitoringService)) } },
    ),
});
