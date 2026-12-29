import { Routes } from '@angular/router';
import { SupabaseCashClosureRepository } from './core/adapters/supabase-cash-closure.repository';
import { SupabaseCorrectionRequestRepository } from './core/adapters/supabase-correction-request.repository';
import { SupabaseAccessControlRepository } from './core/adapters/supabase-access-control.repository';
import { CASH_CLOSURE_REPOSITORY } from './core/repositories/cash-closure.repository';
import { CORRECTION_REQUEST_REPOSITORY } from './core/repositories/correction-request.repository';
import { ACCESS_CONTROL_REPOSITORY } from './core/repositories/access-control.repository';
import { AccessControlService } from './core/services/access-control.service';
import {
  adminCanMatch,
  authGuard,
  collectorCanMatch,
  operationalGuard,
  publicGuard,
} from './modules/auth/auth.guard';
import { CorrectionRequestsStore } from './modules/correction-requests/correction-requests.store';
import { CashExpenseNotificationsStore } from './modules/admin/cash-closure/cash-expense-notifications.store';

export const routes: Routes = [
  { path: '', redirectTo: 'login', pathMatch: 'full' },
  {
    path: 'login',
    canActivate: [publicGuard],
    loadChildren: () => import('./modules/auth/auth.routes').then((m) => m.AUTH_ROUTES),
  },
  {
    path: '',
    loadComponent: () => import('./shell/app-shell'),
    canActivate: [authGuard],
    canActivateChild: [authGuard],
    data: { destroyInjectorsOnLeave: true },
    providers: [
      CorrectionRequestsStore,
      CashExpenseNotificationsStore,
      AccessControlService,
      {
        provide: CASH_CLOSURE_REPOSITORY,
        useClass: SupabaseCashClosureRepository,
      },
      {
        provide: CORRECTION_REQUEST_REPOSITORY,
        useClass: SupabaseCorrectionRequestRepository,
      },
      {
        provide: ACCESS_CONTROL_REPOSITORY,
        useClass: SupabaseAccessControlRepository,
      },
    ],
    children: [
      {
        path: 'cambiar-pin',
        loadComponent: () => import('./modules/auth/change-pin/change-pin'),
        title: 'Cambiar PIN | Progreso',
      },
      // Collector routes
      {
        path: 'cobrador',
        canMatch: [collectorCanMatch],
        canActivate: [operationalGuard],
        loadChildren: () =>
          import('./modules/collector/collector.routes').then((m) => m.COLLECTOR_ROUTES),
      },
      // Admin routes
      {
        path: 'admin',
        canMatch: [adminCanMatch],
        canActivate: [operationalGuard],
        loadChildren: () => import('./modules/admin/admin.routes').then((m) => m.ADMIN_ROUTES),
      },
      // Redirects
      { path: 'dashboard', redirectTo: 'cobrador', pathMatch: 'full' },
      { path: 'clientes', redirectTo: 'admin/clientes', pathMatch: 'full' },
      { path: 'prestamos', redirectTo: 'admin/prestamos', pathMatch: 'full' },
    ],
  },
  { path: '**', redirectTo: 'login' },
];
