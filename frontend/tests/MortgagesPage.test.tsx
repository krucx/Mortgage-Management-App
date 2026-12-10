// @vitest-environment jsdom
import { cleanup, fireEvent, screen } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import type { MortgageRow } from '../src/api'
import { MortgagesPage } from '../src/pages/MortgagesPage'
import { typedFakeServer as fakeServer } from './typedFakeServer'
import { showPage } from './showPage'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

/** The note saying whose Mortgages are shown, read as one sentence across its link. */
const onlyNote = (name: string) => (_: string, el: Element | null) =>
  el?.tagName === 'SPAN' && el.textContent === `Only ${name}'s Mortgages`

const row = (id: number, name: string): MortgageRow => ({
  id,
  name,
  customer: { kind: 'customer', id: 2, name: 'Arjun Patel' },
  start_date: '2025-06-15',
  amount_lent: 6_000_000,
  advance_held: 0,
  month_interest: 120_000,
  not_redeemable: null,
  status: 'active',
  outstanding_total: 8_483_100,
  principal: 8_483_100,
  unpaid_interest: 0,
})

test("from the Call List's count, the Mortgages page shows only that Customer's, and can show everyone's again", async () => {
  const asked: string[] = []
  const server = fakeServer({
    'GET /api/mortgages': (request: Request) => {
      const customer = new URL(request.url).searchParams.get('customer_id')
      asked.push(customer ?? 'everyone')
      const items =
        customer === '2'
          ? [row(3, '2025-Arjun-GoldRingRuby')]
          : [
              row(3, '2025-Arjun-GoldRingRuby'),
              {
                ...row(1, '2025-Meera-GoldChainPendant'),
                customer: { kind: 'customer' as const, id: 1, name: 'Meera Sharma' },
              },
            ]
      return { items, total: items.length, page: 1, page_size: 20 }
    },
    'GET /api/customers/{customer_id}': {
      id: 2,
      name: 'Arjun Patel',
      advance_held: 0,
      email: null,
      aadhaar_last4: null,
      pan: null,
      aadhaar_photo_url: null,
      pan_photo_url: null,
      address: '',
      phone_1: '9820023456',
      phone_2: null,
      photo_url: null,
      referrer: null,
      referred: [],
      shares_phone_with: [],
    },
  })
  showPage(server, '/mortgages?customer=2', { '/mortgages': <MortgagesPage /> })

  expect(await screen.findByText(onlyNote('Arjun Patel'))).toBeTruthy()
  expect(screen.queryByRole('link', { name: '2025-Meera-GoldChainPendant' })).toBeNull()
  expect(asked).toContain('2')

  fireEvent.click(screen.getByRole('button', { name: 'Show every Customer' }))
  expect(await screen.findByRole('link', { name: '2025-Meera-GoldChainPendant' })).toBeTruthy()
  expect(screen.queryByText(onlyNote('Arjun Patel'))).toBeNull()
})

test("typing a Customer's phone number into the search finds their Mortgages", async () => {
  const asked: string[] = []
  const server = fakeServer({
    'GET /api/mortgages': (request: Request) => {
      const q = new URL(request.url).searchParams.get('q') ?? ''
      asked.push(q)
      const items = q === '98200 23456' ? [row(3, '2025-Arjun-GoldRingRuby')] : []
      return { items, total: items.length, page: 1, page_size: 20 }
    },
  })
  showPage(server, '/mortgages', { '/mortgages': <MortgagesPage /> })

  fireEvent.change(await screen.findByRole('searchbox', { name: 'Filter Mortgages' }), {
    target: { value: '98200 23456' },
  })

  expect(await screen.findByRole('link', { name: '2025-Arjun-GoldRingRuby' })).toBeTruthy()
  expect(asked).toContain('98200 23456')
})
