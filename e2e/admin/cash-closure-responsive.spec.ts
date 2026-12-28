import { expect, Page, Route, test } from '@playwright/test';
import {
  expectNoHorizontalOverflow,
  prepareResponsiveSmoke,
  SmokeProfile,
  spilledAmounts,
  useWideFont,
} from '../support/responsive-smoke';

const adminProfile: SmokeProfile = {
  id: 'admin-cash-closure-smoke',
  dni: '10000002',
  fullName: 'Admin Cierre de Caja',
  role: 'admin',
  active: true,
  mustChangePin: false,
};

const collector = {
  id: 'collector-cash-closure-smoke',
  full_name: 'Maximiliano Bartolomé Villanueva Santisteban',
};

const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Lima' }).format(new Date());

// Five-digit amounts and a renewal: the breakdown shows the renewal gross, with its sub-lines.
const cashDay = {
  collector_id: collector.id,
  business_date: today,
  opening_amount: 200,
  allowance_amount: 0,
  cash_collected_amount: 11617,
  yape_collected_amount: 10388.5,
  plin_collected_amount: 45,
  transfer_collected_amount: 0,
  voided_cash_amount: 0,
  loan_disbursement_amount: 13400,
  operating_expense_amount: 117,
  same_day_voided_cash_amount: 0,
  same_day_voided_digital_amount: 0,
  loan_void_amount: 500,
  same_day_loan_void_amount: 500,
  renewed_balance_amount: 10281,
};

const closure = {
  id: 'closure-cash-closure-smoke',
  collector_id: collector.id,
  business_date: today,
  expected_amount: -1200,
  delivered_amount: 10850.5,
  difference_amount: 12050.5,
  status: 'submitted',
  observation: 'Entregó el efectivo y las transferencias del día; falta el comprobante de Yape.',
  submitted_at: `${today}T23:00:00+00:00`,
  validated_at: null,
  validated_by: null,
};

const dayLoan = (
  id: string,
  customerName: string,
  amounts: { principal: number; cash: number; renewed: number },
  state: { voidedSameDay?: boolean; status?: string } = {},
) => ({
  collector_id: collector.id,
  business_date: today,
  movement_id: `movement-${id}`,
  loan_id: `loan-${id}`,
  customer_id: `customer-${id}`,
  customer_name: customerName,
  is_renewal: amounts.renewed > 0,
  principal_amount: amounts.principal,
  cash_amount: amounts.cash,
  renewed_balance_amount: amounts.renewed,
  voided_same_day: state.voidedSameDay ?? false,
  loan_status: state.status ?? 'active',
  occurred_at: `${today}T14:00:00+00:00`,
});

const dayLoans = [
  dayLoan('renewal', 'María de los Ángeles Huamán Quispe de la Cruz Villavicencio', {
    principal: 12000,
    cash: 1719,
    renewed: 10281,
  }),
  dayLoan('new', 'Juan Carlos Pérez Castañeda', { principal: 10881, cash: 10881, renewed: 0 }),
  dayLoan(
    'voided-same-day',
    'Rosa Elena Quispe Mamani',
    { principal: 500, cash: 500, renewed: 0 },
    { voidedSameDay: true, status: 'voided' },
  ),
  dayLoan(
    'voided-later',
    'Carlos Alberto Ramírez Torres',
    { principal: 300, cash: 300, renewed: 0 },
    { status: 'voided' },
  ),
];

function json(route: Route, body: unknown) {
  return route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(body),
  });
}

/** Register after `prepareResponsiveSmoke`: Playwright runs the newest matching handler first. */
async function stubCashClosureDay(page: Page): Promise<void> {
  // The correction-request realtime channel must not reach the real project.
  await page.routeWebSocket(/\/realtime\//, () => undefined);

  await page.route('**/rest/v1/**', (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;

    if (path.endsWith('/profiles') && url.searchParams.get('role') === 'eq.collector') {
      return json(route, [collector]);
    }
    if (path.endsWith('/collector_cash_day_breakdown')) return json(route, [cashDay]);
    if (path.endsWith('/cash_closures')) return json(route, [closure]);
    if (path.endsWith('/collector_cash_day_loans')) return json(route, dayLoans);

    return route.fallback();
  });
}

test.describe('cierre de caja del administrador con renovaciones', () => {
  test('lista los préstamos del día y ningún ancho de 320 a 1440 px saca un importe de su celda', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await useWideFont(page);
    const errors = await prepareResponsiveSmoke(page, adminProfile);
    await stubCashClosureDay(page);

    await page.setViewportSize({ width: 320, height: 800 });
    await page.goto('/admin/cierre-caja');
    await expect(page.getByRole('heading', { name: 'Préstamos del día' })).toBeVisible();
    await page.waitForLoadState('networkidle');

    // Renewals are shown gross, like the office's sheet: the carried balance counts as collected and
    // the loans line is the capital lent, the same total as the day's loans list.
    await expect(
      page.getByText('Saldo anterior pagado con renovación', { exact: true }),
    ).toBeVisible();
    await expect(page.getByText(/−\s*S\/\s*23,181\.00/)).toBeVisible();
    await expect(page.getByText(/En efectivo:\s*S\/\s*12,900\.00/)).toBeVisible();
    await expect(page.getByText(/S\/\s*32,331\.50/)).toBeVisible();
    await expect(page.getByText(/Incluye\s*S\/\s*10,281\.00 pagado con renovación/)).toBeVisible();
    await expect(page.getByText('Anulado después')).toBeVisible();
    // The loan voided the same day is listed but left out of the totals.
    await expect(page.getByText('Total capital (3 préstamo(s))')).toBeVisible();

    const spills: string[] = [];
    for (let width = 320; width <= 1440; width += 4) {
      await page.setViewportSize({ width, height: 800 });
      await expectNoHorizontalOverflow(page, `/admin/cierre-caja a ${width} px`);
      const spilled = await spilledAmounts(page);
      if (spilled.length > 0) spills.push(`${width} px: ${spilled.join(', ')}`);
    }
    expect(spills, 'ningún importe debe salirse de su celda').toEqual([]);

    expect(errors.page).toEqual([]);
    expect(errors.console).toEqual([]);
  });
});
