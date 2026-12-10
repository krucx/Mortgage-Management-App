// @vitest-environment jsdom
import { cleanup, fireEvent, screen, within } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { NewPaymentPage } from '../src/pages/NewPaymentPage'
import grace from '../src/pages/newPayment/GraceTip.module.css'
import { formatDate, todayIso } from '../src/format'
import { changePreview } from './fakeServer'
import { typedFakeServer, type Routes } from './typedFakeServer'
import { mortgage, showPage } from './showPage'
import type { components } from '../src/api.gen'
import type {
  Closure,
  MortgagePreview,
  MortgageRow,
  Payment,
  PaymentIn,
  PreviewSide,
} from '../src/api'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const customer: components['schemas']['CustomerToday'] = {
  id: 3,
  advance_held: 0,
  name: 'Asha Rao',
  address: '',
  phone_1: '9829012345',
  phone_2: null,
  email: null,
  pan: null,
  aadhaar_last4: null,
  photo_url: null,
  pan_photo_url: null,
  aadhaar_photo_url: null,
  referrer: null,
  referred: [],
  shares_phone_with: [],
}
// The Mortgage as listed, owing ₹51,500 on the Payment date, its Interest to Date included.
const row: MortgageRow = {
  id: 7,
  name: mortgage.name,
  customer: mortgage.customer,
  start_date: mortgage.start_date,
  amount_lent: mortgage.amount_lent,
  status: 'active',
  outstanding_total: 5_150_000,
  principal: 5_000_000,
  advance_held: 0,
  not_redeemable: null,
  unpaid_interest: 0,
  month_interest: 75_000,
}
const nothingOwed = (closure: PreviewSide['closure'] = null): PreviewSide => ({
  outstanding: 0,
  points: [],
  term_changes: [],
  closure,
})
/** A Mortgage's Preview that changes nothing and has ample Discount room. */
const mortgagePreview = (over: Partial<MortgagePreview> = {}): MortgagePreview => ({
  mortgage_id: 7,
  mortgage_name: row.name,
  before: nothingOwed(),
  after: nothingOwed(),
  ledger_changes: [],
  advance_warnings: [],
  discount_room: row.outstanding_total,
  over_threshold: false,
  ...over,
})
/** The Payment the backend answers with for the one asked for. */
const recorded = (asked: PaymentIn): Payment => ({
  ...asked,
  id: 9,
  customer: { kind: 'customer', id: 3, name: customer.name },
  received_on: asked.received_on ?? null,
  reference: asked.reference ?? null,
  allocations: [],
  voided_at: null,
  void_reason: null,
})

/** The backend for recording a ₹50,750 UPI Payment, which leaves ₹750 Outstanding. */
function server(extra: Routes = {}) {
  return typedFakeServer({
    'GET /api/customers/{customer_id}': customer,
    'GET /api/mortgages': { items: [row], total: 1, page: 1, page_size: 1 },
    'GET /api/payment-methods': [
      { method: 'cash', name: 'Cash' },
      { method: 'upi', name: 'UPI' },
    ],
    'GET /api/settings/discount-confirmation-limit': {
      discount_confirmation_limit: 50_000,
    },
    'POST /api/payments/preview': changePreview([]),
    'POST /api/payments': async (request: Request) => recorded((await request.json()) as PaymentIn),
    ...extra,
  })
}

test('a form with no cash received and no Discount asks for one of them', async () => {
  showPage(server(), '/payments/new?customer=3&mortgage=7', { '/payments/new': <NewPaymentPage /> })

  expect(await screen.findByText('Enter cash received or a Discount.')).toBeTruthy()

  fireEvent.change(screen.getByLabelText('Amount received (₹)'), { target: { value: '500' } })
  expect(screen.queryByText('Enter cash received or a Discount.')).toBeNull()
})

test('a Payment that leaves something Outstanding goes to its Receipt, offering no Redemption', async () => {
  const backend = server()
  showPage(backend, '/payments/new?customer=3&mortgage=7', { '/payments/new': <NewPaymentPage /> })

  fireEvent.change(await screen.findByLabelText('Amount received (₹)'), {
    target: { value: '50750' },
  })
  const record = screen.getByRole('button', { name: 'Record Payment of ₹50,750' })
  await vi.waitFor(() => expect((record as HTMLButtonElement).disabled).toBe(false), {
    timeout: 2000,
  })
  fireEvent.click(record)
  const confirmation = await screen.findByRole('dialog')
  expect(within(confirmation).queryByText(/Redeem/)).toBeNull()
  fireEvent.click(within(confirmation).getByRole('button', { name: 'Confirm and save' }))

  expect(await screen.findByText('Now at /payments/9/receipt')).toBeTruthy()
  expect(backend.requests.filter((r) => /redeem/.test(r))).toEqual([])
})

test('a Discount can be recorded without cash', async () => {
  let asked: PaymentIn | undefined
  const backend = server({
    'POST /api/payments/preview': async (request: Request) => {
      asked = (await request.json()) as PaymentIn
      return changePreview([])
    },
  })
  showPage(backend, '/payments/new?customer=3&mortgage=7', { '/payments/new': <NewPaymentPage /> })

  fireEvent.change(await screen.findByLabelText('Discount for 2026GoldChain'), {
    target: { value: '51500' },
  })
  const record = screen.getByRole('button', { name: 'Record Payment with ₹51,500 Discount' })
  await vi.waitFor(() => expect((record as HTMLButtonElement).disabled).toBe(false))
  fireEvent.click(record)
  await screen.findByRole('dialog')

  expect(asked?.amount).toBe(0)
  expect(asked?.allocations).toEqual([
    { mortgage_id: 7, amount: 0, discount: 5_150_000, advance: 0, months: null },
  ])
})

/** A fake Preview that computes `discount_room`/`over_threshold` itself from the
 *  request, the way the real backend does, instead of the empty `changePreview([])`
 *  that would let a page-computed cap or threshold go unnoticed. `rooms` overrides a
 *  Mortgage's room (by id); otherwise it is the Mortgage's Outstanding (ample room,
 *  for tests only exercising the threshold, not the cap). */
function discountAwarePreview(rooms: Record<number, number> = {}, limit = 50_000) {
  return async (request: Request) => {
    const asked = (await request.json()) as PaymentIn
    const mortgages = asked.allocations.map((allocation) =>
      mortgagePreview({
        mortgage_id: allocation.mortgage_id,
        before: { ...nothingOwed(), outstanding: row.outstanding_total },
        discount_room: rooms[allocation.mortgage_id] ?? row.outstanding_total,
        over_threshold: allocation.discount > limit,
      }),
    )
    return changePreview(mortgages)
  }
}

test('a ₹500 Discount needs no extra confirmation, while a larger one does', async () => {
  const backend = server({ 'POST /api/payments/preview': discountAwarePreview() })
  showPage(backend, '/payments/new?customer=3&mortgage=7', { '/payments/new': <NewPaymentPage /> })
  const discount = await screen.findByLabelText('Discount for 2026GoldChain')
  fireEvent.change(discount, { target: { value: '500' } })
  const save = await screen.findByRole('button', { name: 'Record Payment with ₹500 Discount' })
  await vi.waitFor(() => expect((save as HTMLButtonElement).disabled).toBe(false))
  fireEvent.click(save)
  const regular = await screen.findByRole('dialog')
  expect(within(regular).getByRole('heading', { name: /Record a Payment/ })).toBeTruthy()
  expect(screen.queryByRole('heading', { name: 'Confirm a Discount over ₹500?' })).toBeNull()
  fireEvent.click(within(regular).getByRole('button', { name: 'Keep editing' }))

  fireEvent.change(discount, { target: { value: '500.01' } })
  await vi.waitFor(() => expect((save as HTMLButtonElement).disabled).toBe(false))
  fireEvent.click(save)
  expect(await screen.findByRole('heading', { name: 'Confirm a Discount over ₹500?' })).toBeTruthy()
})

test('an over-balance Discount is reduced to the room the Preview reports, not Outstanding minus cash', async () => {
  let saved: PaymentIn | undefined
  const backend = server({
    // Deliberately not ₹51,500 (Outstanding) − ₹50,000 (cash) = ₹1,500: a page that
    // still worked that out itself would show the wrong reduction.
    'POST /api/payments/preview': discountAwarePreview({ 7: 30_000 }),
    'POST /api/payments': async (request: Request) => {
      saved = (await request.json()) as PaymentIn
      return recorded(saved)
    },
  })
  showPage(backend, '/payments/new?customer=3&mortgage=7', { '/payments/new': <NewPaymentPage /> })
  fireEvent.change(await screen.findByLabelText('Amount received (₹)'), {
    target: { value: '50000' },
  })
  fireEvent.change(await screen.findByLabelText('Discount for 2026GoldChain'), {
    target: { value: '3000' },
  })
  const save = await screen.findByRole('button', {
    name: 'Record Payment of ₹50,000 with ₹3,000 Discount',
  })
  await vi.waitFor(() => expect((save as HTMLButtonElement).disabled).toBe(false))
  fireEvent.click(save)

  const cap = await screen.findByRole('dialog')
  expect(
    within(cap).getByRole('heading', { name: 'Reduce Discount to the remaining balance?' }),
  ).toBeTruthy()
  expect(within(cap).getByText('₹3,000 → ₹300')).toBeTruthy()
  expect(saved).toBeUndefined()

  // Accepting only updates the draft: it does not resubmit on its own.
  fireEvent.click(within(cap).getByRole('button', { name: 'Reduce and continue' }))
  await vi.waitFor(() =>
    expect((screen.getByLabelText('Discount for 2026GoldChain') as HTMLInputElement).value).toBe(
      '300',
    ),
  )
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(saved).toBeUndefined()

  const saveAgain = await screen.findByRole('button', {
    name: 'Record Payment of ₹50,000 with ₹300 Discount',
  })
  await vi.waitFor(() => expect((saveAgain as HTMLButtonElement).disabled).toBe(false))
  fireEvent.click(saveAgain)
  const regular = await screen.findByRole('dialog')
  expect(within(regular).getByRole('heading', { name: /Record a Payment of/ })).toBeTruthy()
  fireEvent.click(within(regular).getByRole('button', { name: 'Confirm and save' }))
  await vi.waitFor(() =>
    expect(saved?.allocations).toEqual([
      { mortgage_id: 7, amount: 5_000_000, discount: 30_000, advance: 0, months: null },
    ]),
  )
})

test('declining the cap or the large-Discount confirmation saves nothing', async () => {
  let saves = 0
  const backend = server({
    'POST /api/payments/preview': discountAwarePreview(),
    'POST /api/payments': async (request: Request) => {
      saves += 1
      return recorded((await request.json()) as PaymentIn)
    },
  })
  showPage(backend, '/payments/new?customer=3&mortgage=7', { '/payments/new': <NewPaymentPage /> })
  const discount = await screen.findByLabelText('Discount for 2026GoldChain')
  fireEvent.change(discount, { target: { value: '52000' } })
  let save = await screen.findByRole('button', { name: 'Record Payment with ₹52,000 Discount' })
  await vi.waitFor(() => expect((save as HTMLButtonElement).disabled).toBe(false))
  fireEvent.click(save)
  await screen.findByRole('heading', { name: 'Reduce Discount to the remaining balance?' })
  fireEvent.click(screen.getByRole('button', { name: 'Keep editing' }))
  expect(saves).toBe(0)

  fireEvent.change(discount, { target: { value: '501' } })
  save = await screen.findByRole('button', { name: 'Record Payment with ₹501 Discount' })
  await vi.waitFor(() => expect((save as HTMLButtonElement).disabled).toBe(false))
  fireEvent.click(save)
  const large = await screen.findByRole('dialog')
  await within(large).findByRole('heading', { name: 'Confirm a Discount over ₹500?' })
  fireEvent.click(within(large).getByRole('button', { name: 'Keep editing' }))
  expect(saves).toBe(0)
})

// --- Each Mortgage's one figure: its Outstanding on the Payment date.

// Owing no interest: all of it Principal.
const ring = {
  ...row,
  id: 8,
  name: '2026GoldRing',
  outstanding_total: 2_000_000,
  principal: 2_000_000,
}

const LATER_PAYMENT =
  'There are Payments after that date (latest 01 Apr 2026); close it on or after then'

/** Mortgages 7 (pro-rata) and 8 (Part-Month Rule "nothing") owing ₹51,500 and ₹20,000,
 *  Interest to Date included; 7 owes ₹51,000 before 1 Apr 2026. 8 has a Payment on
 *  1 Apr 2026, so it can't be Redeemed before then. The Preview Redeems each Mortgage
 *  paid its whole Outstanding, as the backend does. */
function quoting(extra: Record<string, unknown> = {}) {
  const owed = (id: number, on: string) =>
    id === 8 ? 2_000_000 : on < '2026-04-01' ? 5_100_000 : 5_150_000
  const redeemed = (id: number, on: string): Closure => ({
    kind: 'redeemed',
    on,
    outstanding: owed(id, on),
    interest_to_date: id === 8 ? 0 : on < '2026-04-01' ? 25_000 : 75_000,
    interest_to_date_days: 15,
    advance_held: 0,
    payment_id: null,
    payment_amount: null,
    waived_amount: null,
    recovered_amount: null,
    profit_loss: null,
    note: null,
  })
  return typedFakeServer({
    'GET /api/customers/{customer_id}': customer,
    'GET /api/mortgages': (request: Request) => {
      const on = new URL(request.url).searchParams.get('as_of') ?? ''
      const items = [row, ring].map((m) => ({
        ...m,
        outstanding_total: owed(m.id, on),
        // ₹500 of Principal capitalised on 1 Apr 2026.
        principal: m.id === 7 && on < '2026-04-01' ? 4_950_000 : m.principal,
        not_redeemable: m.id === 8 && on < '2026-04-01' ? LATER_PAYMENT : null,
      }))
      return { items, total: 2, page: 1, page_size: 2 }
    },
    'GET /api/payment-methods': [{ method: 'cash', name: 'Cash' }],
    'POST /api/payments/preview': async (request: Request) => {
      const asked = (await request.json()) as PaymentIn
      const mortgages = asked.allocations.map((a) =>
        mortgagePreview({
          mortgage_id: a.mortgage_id,
          mortgage_name: a.mortgage_id === 8 ? ring.name : row.name,
          after: nothingOwed(
            a.amount === owed(a.mortgage_id, asked.paid_on)
              ? redeemed(a.mortgage_id, asked.paid_on)
              : null,
          ),
        }),
      )
      return changePreview(mortgages)
    },
    ...extra,
  })
}

test('each Mortgage shows one figure, its Outstanding on the Payment date, back-dated too', async () => {
  showPage(quoting(), '/payments/new?customer=3', { '/payments/new': <NewPaymentPage /> })

  const chain = (await screen.findByRole('link', { name: row.name })).closest('tr')!
  expect(within(chain).getByText('₹51,500')).toBeTruthy()
  const headers = screen.getAllByRole('columnheader').map((th) => th.textContent)
  expect(headers.filter((h) => /Outstanding|redeem|Redemption/i.test(h ?? ''))).toEqual([
    `Outstanding on ${formatDate(todayIso())}`,
  ])

  fireEvent.change(screen.getByLabelText('Date received'), { target: { value: '2026-03-15' } })
  expect(
    await screen.findByRole('columnheader', { name: 'Outstanding on 15 Mar 2026' }),
  ).toBeTruthy()
  expect(await within(chain).findByText('₹51,000')).toBeTruthy()
  expect(screen.queryByText(/Redemption Amount/)).toBeNull()
})

/** What the Mortgage's Outstanding is shown to be made of, each amount after its label. */
function breakdownOf(name: string) {
  const mortgageRow = screen.getByRole('link', { name }).closest('tr')!
  return within(mortgageRow)
    .getAllByRole('term')
    .map((term) => `${term.textContent} ${term.nextElementSibling?.textContent}`)
}

test('each Outstanding shows its Principal and Interest, ticked or not, at ₹0 too', async () => {
  showPage(quoting(), '/payments/new?customer=3&mortgage=7', {
    '/payments/new': <NewPaymentPage />,
  })

  await screen.findByRole('link', { name: ring.name })
  const unticked = screen.getByRole('checkbox', { name: `Include ${ring.name}` })
  expect((unticked as HTMLInputElement).checked).toBe(false)
  expect(breakdownOf(row.name)).toEqual(['Principal ₹50,000', 'Interest ₹1,500'])
  expect(breakdownOf(ring.name)).toEqual(['Principal ₹20,000', 'Interest ₹0'])
})

test('the Principal and Interest follow the Payment date, together with the Outstanding', async () => {
  showPage(quoting(), '/payments/new?customer=3', { '/payments/new': <NewPaymentPage /> })
  await screen.findByRole('link', { name: row.name })

  fireEvent.change(screen.getByLabelText('Date received'), { target: { value: '2026-03-15' } })

  await vi.waitFor(() =>
    expect(breakdownOf(row.name)).toEqual(['Principal ₹49,500', 'Interest ₹1,500']),
  )
  const chain = screen.getByRole('link', { name: row.name }).closest('tr')!
  expect(within(chain).getByText('₹51,000')).toBeTruthy()
})

test('paying the full Outstanding fills each chosen Mortgage with its Outstanding, and the total with their sum', async () => {
  showPage(quoting(), '/payments/new?customer=3', { '/payments/new': <NewPaymentPage /> })

  const full = await screen.findByRole('button', { name: 'Pay the full Outstanding (₹71,500)' })
  await vi.waitFor(() => expect((full as HTMLButtonElement).disabled).toBe(false))
  fireEvent.click(full)

  expect((screen.getByLabelText('Amount received (₹)') as HTMLInputElement).value).toBe('71500')
  expect((screen.getByLabelText(`Amount for ${row.name}`) as HTMLInputElement).value).toBe('51500')
  expect((screen.getByLabelText(`Amount for ${ring.name}`) as HTMLInputElement).value).toBe('20000')
})

test('a Mortgage owing nothing is not offered a Payment, but pointed to its Redeem page', async () => {
  // Dormant (ADR 0012): nothing is owed, so no Payment can Redeem it.
  const paidUp = { ...ring, outstanding_total: 0 }
  showPage(
    typedFakeServer({
      'GET /api/customers/{customer_id}': customer,
      'GET /api/mortgages': { items: [row, paidUp], total: 2, page: 1, page_size: 2 },
      'GET /api/payment-methods': [{ method: 'cash', name: 'Cash' }],
    }),
    '/payments/new?customer=3',
    { '/payments/new': <NewPaymentPage /> },
  )

  const redeem = await screen.findByRole('link', { name: `${ring.name} owes nothing: Redeem it →` })
  expect(redeem.getAttribute('href')).toBe(`/mortgages/${ring.id}/redeem`)
  expect(screen.queryByLabelText(`Include ${ring.name}`)).toBeNull()
  expect(screen.getByLabelText(`Include ${row.name}`)).toBeTruthy()
})

test("when a chosen Mortgage can't be Redeemed then, the full Outstanding can't be filled in and the reason is given", async () => {
  showPage(quoting(), '/payments/new?customer=3', { '/payments/new': <NewPaymentPage /> })
  await screen.findByRole('button', { name: /^Pay the full Outstanding/ })

  fireEvent.change(screen.getByLabelText('Date received'), { target: { value: '2026-03-15' } })

  // Compact too: the reason is in the marker's tooltip.
  fireEvent.mouseEnter(await screen.findByText("Can't pay it in full"))
  expect(screen.getByRole('tooltip').textContent).toBe(LATER_PAYMENT)
  const full = screen.getByRole('button', { name: /^Pay the full Outstanding/ })
  expect((full as HTMLButtonElement).disabled).toBe(true)
})

// --- Paying the full Outstanding Redeems: asked before anything is recorded.

/** The fake backend, recording what each Payment saved asked for. */
function recording() {
  const saved: Record<string, unknown>[] = []
  const backend = quoting({
    'POST /api/payments': async (request: Request) => {
      const asked = (await request.json()) as PaymentIn
      saved.push(asked)
      return recorded(asked)
    },
  })
  showPage(backend, '/payments/new?customer=3', { '/payments/new': <NewPaymentPage /> })
  return saved
}

async function record(amounts: Record<string, string>) {
  fireEvent.click(await screen.findByRole('radio', { name: 'By amount' }))
  for (const [name, amount] of Object.entries(amounts))
    fireEvent.change(screen.getByLabelText(`Amount for ${name}`), { target: { value: amount } })
  await screen.findByRole('button', { name: /^Pay the full Outstanding \(/ })
  const save = screen.getByRole('button', { name: /^Record Payment of/ }) as HTMLButtonElement
  await vi.waitFor(() => expect(save.disabled).toBe(false), { timeout: 2000 })
  fireEvent.click(save)
  return screen.findByRole('dialog')
}

test('paying the full Outstanding asks to Redeem first, as the Preview says, then records the Payment', async () => {
  const saved = recording()
  const asked = await record({ [row.name]: '51500', [ring.name]: '20000' })

  expect(
    within(asked).getByRole('heading', { name: 'Redeem and hand back the jewellery?' }),
  ).toBeTruthy()
  expect(
    within(asked).getByText(
      `This pays the full Outstanding of ${row.name} (₹51,500, including 15 days of Interest to Date).`,
    ),
  ).toBeTruthy()
  fireEvent.click(within(asked).getByRole('button', { name: 'Redeem' }))

  expect(await screen.findByText('Now at /payments/9/receipt')).toBeTruthy()
  // The backend Redeems what is paid in full: the Payment says nothing of it.
  expect(saved.map((p) => 'redeeming' in p)).toEqual([false])
})

test('each Allocation says whether it Redeems, and the page asks for no quotes', async () => {
  const backend = quoting()
  showPage(backend, '/payments/new?customer=3', { '/payments/new': <NewPaymentPage /> })
  const asked = await record({ [row.name]: '51500', [ring.name]: '5000' })

  expect(within(asked).getByText('₹51,500 cash · Redeems it')).toBeTruthy()
  expect(within(asked).getByText('₹5,000 cash')).toBeTruthy()
  expect(backend.requests.filter((r) => /outstanding-on-closure/.test(r))).toEqual([])
})

test('only the Mortgages paid in full are Redeemed, and Go back records nothing', async () => {
  const saved = recording()
  const asked = await record({ [row.name]: '51500', [ring.name]: '5000' })

  expect(within(asked).queryByText(new RegExp(`full Outstanding of ${ring.name}`))).toBeNull()
  expect(within(asked).getByText(new RegExp(`full Outstanding of ${row.name}`))).toBeTruthy()
  fireEvent.click(within(asked).getByRole('button', { name: 'Go back' }))

  expect(screen.queryByRole('dialog')).toBeNull()
  expect(saved).toEqual([])
})

test('equal shares fill the smaller Mortgages up to their Outstanding, and the rest goes to the others', async () => {
  showPage(quoting(), '/payments/new?customer=3', { '/payments/new': <NewPaymentPage /> })
  await screen.findByRole('button', { name: /^Pay the full Outstanding \(/ })

  // ₹71,500: ₹20,000 Redeems the ring; the chain's ₹51,500 is the rest.
  fireEvent.change(screen.getByLabelText('Amount received (₹)'), { target: { value: '71500' } })

  expect(allocated(row)).toBe('₹51,500')
  expect(allocated(ring)).toBe('₹20,000')
})

// --- Amount received and the Allocations kept in step: the side typed last stays put.

const received = () => (screen.getByLabelText('Amount received (₹)') as HTMLInputElement).value
/** The Allocation shown for a Mortgage, equally or by percentage. */
function allocated(m: { name: string }) {
  const column = screen
    .getAllByRole('columnheader')
    .findIndex((th) => th.textContent === 'Allocation')
  return screen.getByRole('link', { name: m.name }).closest('tr')!.querySelectorAll('td')[column]
    .textContent
}

test('by amount, typing an Allocation sets Amount received to their sum, and a Discount never counts', async () => {
  showPage(quoting(), '/payments/new?customer=3', { '/payments/new': <NewPaymentPage /> })
  fireEvent.click(await screen.findByRole('radio', { name: 'By amount' }))
  await screen.findByLabelText(`Amount for ${ring.name}`)

  fireEvent.change(screen.getByLabelText(`Amount for ${row.name}`), { target: { value: '30000' } })
  expect(received()).toBe('30000')
  fireEvent.change(screen.getByLabelText(`Amount for ${ring.name}`), {
    target: { value: '5000.5' },
  })
  expect(received()).toBe('35000.5')
  fireEvent.change(screen.getByLabelText(`Discount for ${ring.name}`), { target: { value: '500' } })
  expect(received()).toBe('35000.5')
  // Unticking one leaves the sum of the Allocations still ticked.
  fireEvent.click(screen.getByLabelText(`Include ${ring.name}`))
  expect(received()).toBe('30000')
  expect(screen.queryByText(/The Allocations add up to/)).toBeNull()
  expect(await screen.findByRole('button', { name: 'Record Payment of ₹30,000' })).toBeTruthy()
})

test('by amount, typing Amount received switches to Equally and splits it, each up to its Outstanding', async () => {
  showPage(quoting(), '/payments/new?customer=3', { '/payments/new': <NewPaymentPage /> })
  const full = await screen.findByRole('button', { name: /^Pay the full Outstanding \(/ })
  await vi.waitFor(() => expect((full as HTMLButtonElement).disabled).toBe(false))
  fireEvent.click(full)

  fireEvent.change(screen.getByLabelText(`Amount for ${row.name}`), { target: { value: '41500' } })
  expect(received()).toBe('61500')

  // ₹60,000 equally would be ₹30,000 each, but the ring owes only ₹20,000.
  fireEvent.change(screen.getByLabelText('Amount received (₹)'), { target: { value: '60000' } })
  expect(
    (screen.getByRole('radio', { name: 'Equally (suggested)' }) as HTMLInputElement).checked,
  ).toBe(true)
  expect(received()).toBe('60000')
  expect(allocated(row)).toBe('₹40,000')
  expect(allocated(ring)).toBe('₹20,000')
  expect(screen.queryByText(/The Allocations add up to/)).toBeNull()
})

test('equally or by percentage, typing Amount received splits it again', async () => {
  showPage(quoting(), '/payments/new?customer=3', { '/payments/new': <NewPaymentPage /> })
  await screen.findByRole('button', { name: /^Pay the full Outstanding \(/ })

  fireEvent.change(screen.getByLabelText('Amount received (₹)'), { target: { value: '10000' } })
  expect(allocated(row)).toBe('₹5,000')
  expect(allocated(ring)).toBe('₹5,000')

  fireEvent.click(screen.getByRole('radio', { name: 'By percentage' }))
  fireEvent.change(screen.getByLabelText(`Percentage for ${row.name}`), { target: { value: '80' } })
  fireEvent.change(screen.getByLabelText(`Percentage for ${ring.name}`), {
    target: { value: '20' },
  })
  fireEvent.change(screen.getByLabelText('Amount received (₹)'), { target: { value: '20000' } })
  expect((screen.getByRole('radio', { name: 'By percentage' }) as HTMLInputElement).checked).toBe(
    true,
  )
  expect(allocated(row)).toBe('₹16,000')
  expect(allocated(ring)).toBe('₹4,000')
})

test("switching from by amount to another mode keeps Amount received at the Allocations' sum", async () => {
  showPage(quoting(), '/payments/new?customer=3', { '/payments/new': <NewPaymentPage /> })
  fireEvent.click(await screen.findByRole('radio', { name: 'By amount' }))
  fireEvent.change(await screen.findByLabelText(`Amount for ${row.name}`), {
    target: { value: '30000' },
  })
  fireEvent.change(screen.getByLabelText(`Amount for ${ring.name}`), { target: { value: '0' } })

  fireEvent.click(screen.getByRole('radio', { name: 'Equally (suggested)' }))
  expect(received()).toBe('30000')
  expect(allocated(row)).toBe('₹15,000')
})

/** A Grace choice: dated `paidOn`, the day before `accrualOn`, letting off `letOff`
 *  on the Mortgages by id, those in `graced` graced. */
const choice = (
  paidOn: string,
  accrualOn: string,
  mortgages: [id: number, accrualOn: string, graced: boolean, letOff: number][],
) => ({
  days: 2,
  accrual_on: accrualOn,
  paid_on: paidOn,
  let_off: mortgages.reduce((sum, m) => sum + m[3], 0),
  mortgages: mortgages.map(([mortgage_id, accrual_on, graced, let_off]) => ({
    mortgage_id,
    accrual_on,
    graced,
    let_off,
  })),
})

/** The backend with a 2-day Grace Period: ₹20,000 received on 11 Oct 2026, just after
 *  the Mortgage's 10 Oct Accrual Date (it started on 10 Jan), is offered 9 Oct, letting
 *  off ₹420; any other date or amount nothing. Every Payment saved is in `saved`. */
function graceServer() {
  const saved: PaymentIn[] = []
  const backend = server({
    'POST /api/payments/grace-offer': async (request: Request) => {
      const draft = (await request.json()) as PaymentIn
      return draft.paid_on === '2026-10-11' && draft.amount === 2_000_000 && !draft.received_on
        ? [choice('2026-10-09', '2026-10-10', [[7, '2026-10-10', true, 42_000]])]
        : []
    },
    'GET /api/settings/grace-period': { grace_period_days: 2 },
    'POST /api/payments': async (request: Request) => {
      const payment = (await request.json()) as PaymentIn
      saved.push(payment)
      return recorded(payment)
    },
  })
  return { backend, saved }
}

async function draftReceivedOn(date: string) {
  fireEvent.change(await screen.findByLabelText('Date received'), { target: { value: date } })
  fireEvent.change(screen.getByLabelText('Amount received (₹)'), { target: { value: '20000' } })
}

async function save() {
  const record = screen.getByRole('button', { name: 'Record Payment of ₹20,000' })
  await vi.waitFor(() => expect((record as HTMLButtonElement).disabled).toBe(false), {
    timeout: 2000,
  })
  fireEvent.click(record)
  return screen.findByRole('dialog')
}

const GRACE_CHOICE = 'Date it 9 Oct · ₹420 let off'

test('within the Grace Period, one click dates the Payment the day before the Accrual Date, and it saves as a Grace Payment', async () => {
  const { backend, saved } = graceServer()
  showPage(backend, '/payments/new?customer=3&mortgage=7', { '/payments/new': <NewPaymentPage /> })
  await draftReceivedOn('2026-10-11')

  fireEvent.click(await screen.findByRole('button', { name: GRACE_CHOICE }, { timeout: 2000 }))

  expect((screen.getByLabelText('Date received') as HTMLInputElement).value).toBe('2026-10-09')
  expect(await screen.findByText('Dated 9 Oct, received 11 Oct')).toBeTruthy()
  expect(
    (await screen.findByRole('button', { name: GRACE_CHOICE })).getAttribute('aria-pressed'),
  ).toBe('true')
  const confirmation = await save()
  expect(within(confirmation).getByText('9 Oct 2026')).toBeTruthy()
  expect(within(confirmation).getByText('11 Oct 2026')).toBeTruthy()
  fireEvent.click(within(confirmation).getByRole('button', { name: 'Confirm and save' }))
  await screen.findByText('Now at /payments/9/receipt')
  expect(saved.map((p) => [p.paid_on, p.received_on])).toEqual([['2026-10-09', '2026-10-11']])
})

test('changing the date by hand afterwards removes the Grace mark', async () => {
  const { backend, saved } = graceServer()
  showPage(backend, '/payments/new?customer=3&mortgage=7', { '/payments/new': <NewPaymentPage /> })
  await draftReceivedOn('2026-10-11')
  fireEvent.click(await screen.findByRole('button', { name: GRACE_CHOICE }, { timeout: 2000 }))

  fireEvent.change(screen.getByLabelText('Date received'), { target: { value: '2026-10-05' } })

  expect(screen.queryByText(/let off/)).toBeNull()
  fireEvent.click(within(await save()).getByRole('button', { name: 'Confirm and save' }))
  await screen.findByText('Now at /payments/9/receipt')
  expect(saved.map((p) => [p.paid_on, p.received_on ?? null])).toEqual([['2026-10-05', null]])
})

test('no Grace is offered when the earlier date would save nothing', async () => {
  const { backend } = graceServer()
  showPage(backend, '/payments/new?customer=3&mortgage=7', { '/payments/new': <NewPaymentPage /> })
  await draftReceivedOn('2026-10-12')

  await save()
  expect(backend.requests).toContain('POST /api/payments/grace-offer')
  expect(screen.queryByText(/let off/)).toBeNull()
})

test('once the draft is changed so the earlier date lets off nothing, it goes back to the date received', async () => {
  const { backend } = graceServer()
  showPage(backend, '/payments/new?customer=3&mortgage=7', { '/payments/new': <NewPaymentPage /> })
  await draftReceivedOn('2026-10-11')
  fireEvent.click(await screen.findByRole('button', { name: GRACE_CHOICE }, { timeout: 2000 }))
  expect(await screen.findByText('Dated 9 Oct, received 11 Oct')).toBeTruthy()

  fireEvent.change(screen.getByLabelText('Amount received (₹)'), { target: { value: '9000' } })

  const date = screen.getByLabelText('Date received') as HTMLInputElement
  await vi.waitFor(() => expect(date.value).toBe('2026-10-11'), { timeout: 2000 })
  expect(screen.queryByText(/let off/)).toBeNull()
})

test('with two Mortgages, each one ticked within the Grace Period has its date to choose, and the tooltip works them out', async () => {
  // The chain's Accrual Date is 10 Oct, the ring's 9 Oct: received 11 Oct, dated 8 Oct
  // graces both, dated 9 Oct the chain only.
  const earlyRing = { ...ring, start_date: '2026-01-09' }
  const backend = server({
    'GET /api/mortgages': { items: [row, earlyRing], total: 2, page: 1, page_size: 2 },
    'GET /api/settings/grace-period': { grace_period_days: 2 },
    'POST /api/payments/grace-offer': async (request: Request) =>
      ((await request.json()) as PaymentIn).paid_on === '2026-10-11'
        ? [
            choice('2026-10-08', '2026-10-09', [
              [7, '2026-10-10', true, 42_000],
              [8, '2026-10-09', true, 30_000],
            ]),
            choice('2026-10-09', '2026-10-10', [
              [7, '2026-10-10', true, 42_000],
              [8, '2026-10-09', false, 0],
            ]),
          ]
        : [],
  })
  showPage(backend, '/payments/new?customer=3', { '/payments/new': <NewPaymentPage /> })
  fireEvent.change(await screen.findByLabelText('Date received'), {
    target: { value: '2026-10-11' },
  })
  const rowOf = (name: string) => screen.getByRole('link', { name }).closest('tr')!

  // Before any amount, the dates are there to choose, without what they let off.
  expect(await within(rowOf(row.name)).findByRole('button', { name: 'Date it 9 Oct' })).toBeTruthy()
  expect(within(rowOf(ring.name)).getByRole('button', { name: 'Date it 8 Oct' })).toBeTruthy()

  fireEvent.change(screen.getByLabelText('Amount received (₹)'), { target: { value: '20000' } })
  const both = await within(rowOf(ring.name)).findByRole(
    'button',
    { name: 'Date it 8 Oct · ₹720 let off' },
    { timeout: 2000 },
  )
  expect(
    within(rowOf(row.name)).getByRole('button', { name: 'Date it 9 Oct · ₹420 let off' }),
  ).toBeTruthy()

  fireEvent.mouseEnter(screen.getByText('Grace'))
  const tip = screen.getByRole('tooltip')
  expect(
    [...tip.querySelectorAll(`.${grace.calc} > span`)].map((cell) => cell.textContent),
  ).toEqual([row.name, 'Accrual Date 10 Oct', ring.name, 'Accrual Date 9 Oct'])
  expect([...tip.querySelectorAll(`.${grace.choice}`)].map((line) => line.textContent)).toEqual([
    'To grace the most: Date it 8 Oct · graces both · ₹720 let off',
    `Date it 9 Oct · graces ${row.name} only · ₹420 let off`,
  ])

  fireEvent.click(both)
  expect((screen.getByLabelText('Date received') as HTMLInputElement).value).toBe('2026-10-08')
})

test('each Mortgage shows its last Accrual Date, marked by whether the date received is within the Grace Period after it', async () => {
  const { backend } = graceServer()
  showPage(backend, '/payments/new?customer=3&mortgage=7', { '/payments/new': <NewPaymentPage /> })
  const accrual = async () =>
    within(screen.getByRole('link', { name: row.name }).closest('tr')!).getByText('10 Oct')

  // It started on 10 Jan: 12 Oct is within 2 days of 10 Oct, 13 Oct is not.
  await draftReceivedOn('2026-10-12')
  await vi.waitFor(async () =>
    expect((await accrual()).className).toBe(`${grace.accrual} ${grace.inGrace}`),
  )
  expect(screen.getByRole('button', { name: 'Date it 9 Oct' })).toBeTruthy()
  expect((await accrual()).title).toBe('12 Oct is within the 2-day Grace Period after 10 Oct')

  await draftReceivedOn('2026-10-13')
  await vi.waitFor(async () =>
    expect((await accrual()).className).toBe(`${grace.accrual} ${grace.pastGrace}`),
  )
  expect(screen.queryByRole('button', { name: /^Date it/ })).toBeNull()
  expect((await accrual()).title).toBe('13 Oct is past the 2-day Grace Period after 10 Oct')
})

// --- Advances (ADR 0021): held for a Mortgage's next months, adding to Amount received.

test('equally, an Advance adds to Amount received and leaves what is paid now as it was', async () => {
  showPage(quoting(), '/payments/new?customer=3', { '/payments/new': <NewPaymentPage /> })
  await screen.findByRole('button', { name: /^Pay the full Outstanding \(/ })

  fireEvent.change(screen.getByLabelText('Amount received (₹)'), { target: { value: '10000' } })
  fireEvent.change(screen.getByLabelText(`Advance for ${row.name}`), { target: { value: '9000' } })

  expect(received()).toBe('19000')
  expect(allocated(row)).toBe('₹5,000')
  expect(allocated(ring)).toBe('₹5,000')
})

test('by amount, Amount received is the Allocations and the Advances together', async () => {
  showPage(quoting(), '/payments/new?customer=3', { '/payments/new': <NewPaymentPage /> })
  fireEvent.click(await screen.findByRole('radio', { name: 'By amount' }))
  fireEvent.change(await screen.findByLabelText(`Amount for ${row.name}`), {
    target: { value: '1500' },
  })
  fireEvent.change(screen.getByLabelText(`Advance for ${ring.name}`), {
    target: { value: '4500' },
  })

  expect(received()).toBe('6000')
})

test('an Advance is recorded with its months, and its schedule is shown from the Preview', async () => {
  // Each ₹3,000 part pays the month's ₹750 and ₹2,250 of Principal.
  const parts = ['2026-11-10', '2026-12-10', '2027-01-10'].map((on) => ({
    on,
    amount: 300_000,
    interest: 75_000,
    interest_paid: 75_000,
    principal_paid: 225_000,
    principal_after: 4_775_000,
    unpaid_interest_after: 0,
  }))
  let asked: PaymentIn | undefined
  const backend = server({
    'POST /api/payments/preview': async (request: Request) => {
      asked = (await request.json()) as PaymentIn
      return changePreview([mortgagePreview({ advance: { parts, verdict: 'reduces_principal' } })])
    },
  })
  showPage(backend, '/payments/new?customer=3&mortgage=7', { '/payments/new': <NewPaymentPage /> })
  fireEvent.change(await screen.findByLabelText(`Advance for ${row.name}`), {
    target: { value: '9000' },
  })
  fireEvent.change(screen.getByLabelText(`Months for ${row.name}`), { target: { value: '3' } })

  const schedule = await screen.findByRole('region', { name: `Advance on ${row.name}` })
  expect(within(schedule).getByText('10 Nov 2026')).toBeTruthy()
  expect(
    within(schedule).getByText(
      '3 parts would reduce Principal by ₹6,750 in all. You can still save.',
    ),
  ).toBeTruthy()
  expect(asked?.amount).toBe(900_000)
  expect(asked?.allocations).toEqual([
    { mortgage_id: 7, amount: 0, discount: 0, advance: 900_000, months: 3 },
  ])
})

test("the fill shortcut fills the Advance with Months × the month's interest", async () => {
  showPage(server(), '/payments/new?customer=3&mortgage=7', { '/payments/new': <NewPaymentPage /> })
  fireEvent.change(await screen.findByLabelText(`Months for ${row.name}`), {
    target: { value: '4' },
  })

  fireEvent.click(screen.getByRole('button', { name: 'Fill 4 × ₹750' }))

  expect((screen.getByLabelText(`Advance for ${row.name}`) as HTMLInputElement).value).toBe('3000')
  expect(received()).toBe('3000')
})

test('with an Advance, Pay now suggests the unpaid interest, never the Interest to Date', async () => {
  // Owing ₹51,500: ₹750 of unpaid interest and ₹750 of Interest to Date on Principal.
  const owing = { ...row, unpaid_interest: 75_000 }
  showPage(
    server({ 'GET /api/mortgages': { items: [owing], total: 1, page: 1, page_size: 1 } }),
    '/payments/new?customer=3&mortgage=7',
    { '/payments/new': <NewPaymentPage /> },
  )
  await screen.findByLabelText(`Advance for ${row.name}`)
  expect(screen.queryByRole('button', { name: /unpaid interest/ })).toBeNull()

  fireEvent.change(screen.getByLabelText(`Advance for ${row.name}`), { target: { value: '2250' } })
  fireEvent.click(screen.getByRole('button', { name: 'Pay the unpaid interest (₹750)' }))

  expect((screen.getByLabelText(`Amount for ${row.name}`) as HTMLInputElement).value).toBe('750')
  expect(received()).toBe('3000')
})

test('by percentage, the percentages split Amount received less the Advances', async () => {
  showPage(quoting(), '/payments/new?customer=3', { '/payments/new': <NewPaymentPage /> })
  await screen.findByRole('button', { name: /^Pay the full Outstanding \(/ })
  fireEvent.change(screen.getByLabelText('Amount received (₹)'), { target: { value: '14000' } })
  fireEvent.change(screen.getByLabelText(`Advance for ${ring.name}`), { target: { value: '4000' } })
  fireEvent.click(screen.getByRole('radio', { name: 'By percentage' }))
  fireEvent.change(screen.getByLabelText(`Percentage for ${row.name}`), { target: { value: '80' } })
  fireEvent.change(screen.getByLabelText(`Percentage for ${ring.name}`), {
    target: { value: '20' },
  })

  expect(received()).toBe('18000')
  expect(allocated(row)).toBe('₹11,200')
  expect(allocated(ring)).toBe('₹2,800')
  expect(screen.queryByText(/The Allocations add up to/)).toBeNull()
})

test('a Mortgage holding an Advance is paid in full by what the Advance leaves', async () => {
  // The chain owes ₹51,500, ₹9,000 of it held by an Advance: ₹42,500 Redeems it.
  const held = quoting({
    'GET /api/mortgages': {
      items: [{ ...row, advance_held: 900_000 }, ring],
      total: 2,
      page: 1,
      page_size: 2,
    },
  })
  showPage(held, '/payments/new?customer=3', { '/payments/new': <NewPaymentPage /> })

  const full = await screen.findByRole('button', { name: 'Pay the full Outstanding (₹62,500)' })
  await vi.waitFor(() => expect((full as HTMLButtonElement).disabled).toBe(false))
  fireEvent.click(full)

  expect((screen.getByLabelText(`Amount for ${row.name}`) as HTMLInputElement).value).toBe('42500')
  expect((screen.getByLabelText(`Advance for ${row.name}`) as HTMLInputElement).disabled).toBe(true)
})

test('a Mortgage this Payment Redeems has its Advance disabled', async () => {
  showPage(quoting(), '/payments/new?customer=3', { '/payments/new': <NewPaymentPage /> })
  const advance = (m: { name: string }) =>
    screen.getByLabelText(`Advance for ${m.name}`) as HTMLInputElement
  fireEvent.click(await screen.findByRole('radio', { name: 'By amount' }))
  fireEvent.change(advance(row), { target: { value: '1500' } })
  fireEvent.change(screen.getByLabelText(`Amount for ${ring.name}`), { target: { value: '20000' } })

  expect(advance(ring).disabled).toBe(true)
  expect(screen.queryByRole('button', { name: /^Fill .* × ₹750$/ })).toBeTruthy()
  expect(screen.getAllByRole('button', { name: /^Fill / })).toHaveLength(1)

  // Already holding one, it stays editable so it can be cleared, but can't be saved.
  fireEvent.change(screen.getByLabelText(`Amount for ${row.name}`), { target: { value: '51500' } })
  expect(advance(row).disabled).toBe(false)
  expect(
    screen.getByText(
      `${row.name} is paid in full here, so it is Redeemed and can't hold an Advance.`,
    ),
  ).toBeTruthy()
})
