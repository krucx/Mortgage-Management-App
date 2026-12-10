// Takes the GitHub Pages screenshots from the sample book, as served by serve.py, and the
// place of each numbered marker on them (story.html's SPOTS): see README.md.
//
//   node shots.mjs <out folder> [base url] [filled Call Sheet]
//
// (The filled Call Sheet, made by call_sheet.py, is imported as far as its Preview.)
// Writes <out>/<name>.png for each screenshot and <out>/spots.json; publish.py turns them
// into docs/shots/*.webp and story.html's SPOTS. Scenes that change the book (approving a
// Reminder, Payments) come last, so every other screenshot shows the book as built.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { chromium } from 'playwright'

const [, , out, base = 'http://127.0.0.1:8765', callSheet] = process.argv
if (!out) {
  console.error('node shots.mjs <out folder> [base url] [filled Call Sheet]')
  process.exit(1)
}
mkdirSync(out, { recursive: true })

// Installed Chrome, else Playwright's own Chromium (npx playwright install chromium).
const browser = await chromium.launch({ channel: process.env.CHROMIUM ? undefined : 'chrome' })
// A Windows laptop, as the Lender's is: the app offers its Windows-only buttons.
const context = await browser.newContext({
  viewport: { width: 1280, height: 860 },
  colorScheme: 'light',
  reducedMotion: 'reduce',
  userAgent:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0 Safari/537.36',
})
const page = await context.newPage()
page.setDefaultTimeout(5000)
// The day of the story in the browser too, as the forms default to today.
await page.clock.setFixedTime(new Date('2026-10-19T11:00:00'))
const spots = {}
// Any failure names its scene: the picture next taken after the failing line of this script.
// Playwright's own message, printed with it, names the selector.
process.on('uncaughtException', (error) => {
  const line = [...String(error.stack).matchAll(/shots\.mjs:(\d+)/g)].at(-1)?.[1] ?? 1
  const rest = readFileSync(new URL(import.meta.url), 'utf8').split('\n').slice(line - 1).join('\n')
  const scene = rest.match(/\b(?:shot|view)\('([^']+)'/)?.[1]
  console.error(`shots.mjs failed in scene "${scene}" on ${page.url()}:`)
  console.error(error)
  process.exit(1)
})

async function open(path) {
  await page.goto(base + path)
  await page.waitForLoadState('networkidle')
  await settle()
}

/** Let the page finish what a change started: Previews, quotes, charts. */
async function settle() {
  await page.waitForLoadState('networkidle')
  await page.waitForTimeout(400)
}

/** The rectangle of a locator, or of a clip, on the page. */
async function rect(target) {
  if (!target.locator) return target
  await target.scrollIntoViewIfNeeded()
  return page.evaluate((el) => {
    const r = el.getBoundingClientRect()
    return { x: r.x + scrollX, y: r.y + scrollY, width: r.width, height: r.height }
  }, await target.elementHandle())
}

/** `measure(target)`, or an error naming the scene, the marker and the selector. */
async function found(scene, what, target, measure) {
  try {
    const box = await measure(target)
    if (!box) throw new Error('not visible')
    return box
  } catch (cause) {
    throw new Error(`Scene "${scene}", ${what}: could not find ${target}`, { cause })
  }
}

/**
 * Screenshot `target` (a locator, or a page rectangle) as `name`, with each of `marks`
 * (key → locator) as a fraction of it, for the markers.
 */
async function shot(name, target, marks = {}) {
  const box = await found(name, 'the picture', target, rect)
  const b = {}
  for (const [key, locator] of Object.entries(marks)) {
    const r = await found(name, `marker "${key}"`, locator.first ? locator.first() : locator, rect)
    const f = (n) => Math.round(n * 10000) / 10000
    b[key] = [f((r.x - box.x) / box.width), f((r.y - box.y) / box.height), f(r.width / box.width), f(r.height / box.height)]
  }
  const height = Math.round(box.height)
  if (box.y + height > (await page.evaluate(() => document.documentElement.scrollHeight))) {
    throw new Error(`${name} runs off the page`)
  }
  await page.screenshot({
    path: `${out}/${name}.png`,
    clip: { x: box.x, y: box.y, width: Math.round(box.width), height },
    fullPage: true,
  })
  spots[name] = { w: Math.round(box.width), h: height, b }
  console.log(name, Math.round(box.width), height, Object.keys(b).join(' '))
}

/** The whole window as it stands, scrolled to the top. */
async function view(name, marks = {}) {
  await page.evaluate(() => scrollTo(0, 0))
  const r = { x: 0, y: 0, width: 1280, height: 860 }
  const b = {}
  for (const [key, locator] of Object.entries(marks)) {
    const box = await found(name, `marker "${key}"`, locator.first(), (l) => l.boundingBox())
    const f = (n) => Math.round(n * 10000) / 10000
    b[key] = [f(box.x / r.width), f(box.y / r.height), f(box.width / r.width), f(box.height / r.height)]
  }
  await page.screenshot({ path: `${out}/${name}.png` })
  spots[name] = { w: 1280, h: 860, b }
  console.log(name, 1280, 860, Object.keys(b).join(' '))
}

const card = (n = 0) => page.locator('main .card').nth(n)
const dialog = () => page.locator('dialog[open]').last()
const heading = (name, level = 3) => page.getByRole('heading', { level, name, exact: true })
const button = (name) => page.getByRole('button', { name, exact: true })
const field = (label) => page.getByLabel(label, { exact: true })

/**
 * A section of a card that has no box of its own: from its heading to the next heading
 * of the same level (or the end of the card), across the card's content.
 */
async function section(name, level = 3) {
  const h = heading(name, level).first()
  return page.evaluate(
    ([el, tag]) => {
      const card = el.closest('.card')
      const c = card.getBoundingClientRect()
      const pad = parseFloat(getComputedStyle(card).paddingLeft)
      const top = el.getBoundingClientRect().top
      const later = [...card.querySelectorAll(tag)].filter((other) => other.getBoundingClientRect().top > top + 1)
      const bottom = later.length ? later[0].getBoundingClientRect().top - 12 : c.bottom - pad + 8
      return { x: c.left + pad, y: top + scrollY, width: c.width - 2 * pad, height: bottom - top }
    },
    [await h.elementHandle(), `h${level}`],
  )
}

/** From the top of `first` to the bottom of `last`, across the card's content. */
async function between(first, last) {
  const a = await rect(first.first())
  const z = await rect(last.first())
  const c = await rect(card())
  const pad = 25
  return { x: c.x + pad, y: a.y - 8, width: c.width - 2 * pad, height: z.y + z.height - a.y + 16 }
}

// The morning ---------------------------------------------------------------------------

await open('/')
await view('dashboard', {
  owed: page.getByRole('link', { name: /^Owed on Active Mortgages/ }),
  activityMonth: page.getByLabel('Activity month'),
  activityFigures: page.locator('main .tiles').filter({ hasText: 'Mortgage principal lent' }),
  theme: page.locator('header button').last(),
  dot: page.getByRole('navigation').getByLabel(/Dormant, to Redeem$/),
})
await shot('dashboard-chart', await section('Payments received each month, and the year ahead'))
await shot('dashboard-ahead', await section('Looking ahead'))
await shot('dashboard-closed', await section('Closed in Oct 2026'))

// House rules -----------------------------------------------------------------------------

await open('/settings')
await shot('settings-terms', card(0), { rate: field('Monthly interest rate (%)') })
await shot('settings-gold', card(1), {
  g22: card(1).locator('tr', { hasText: '22K' }).locator('input'),
  updated: card(1).locator('tr', { hasText: '22K' }).locator('td').last(),
})
await shot('settings-calls', card(2))
await shot('settings-cash', card(3), { limit: field('Warn at cash of (₹), or more') })
await shot('settings-discount', card(4))
await shot('settings-grace', card(5))
await shot('settings-messages', card(6), {
  template: card(6).locator('textarea').first(),
  preview: card(6).getByLabel('How the message will look in WhatsApp'),
  approve: card(6).getByText('Approve each Reminder', { exact: false }),
})
await shot('settings-backups', card(7), { last: card(7).locator('dl, table, p').filter({ hasText: 'mortgage-backup' }) })

// Meera ------------------------------------------------------------------------------------

await open('/customers')
await shot('customers', card(), {
  filter: card().getByRole('searchbox').or(card().locator('input[type=search], input').first()),
  active: card().getByText('Only Customers with an Active Mortgage'),
  sort: card().locator('th button').first(),
  new: card().getByRole('link', { name: 'New Customer' }),
})
await open('/customers/new')
await field('Contact number 1').fill('9810012345')
await settle()
await shot('customer-new', card(), {
  phone: page.getByLabel('Contact number 1'),
  warning: card().getByText('already', { exact: false }),
  referrer: card().locator('fieldset').last(),
})
await open('/customers/1')
await shot('customer', card(), {
  photo: card().locator('img').first(),
  shared: card().getByText('also', { exact: false }),
  referrer: card().getByText('Referred by', { exact: false }),
  ids: heading('ID Photos'),
  mortgages: heading('Mortgages'),
  history: heading('History'),
})
await open('/referrers/1')
await shot('referrer', card())

// Sizing up a loan ------------------------------------------------------------------------

// The Calculator keeps its inputs in its URL: the Simulation figures.py quotes too.
const simulation = JSON.parse(readFileSync(new URL('./simulation.json', import.meta.url)))
await open('/calculator?' + new URLSearchParams(simulation))
await card().getByText(/^Month by month/).first().waitFor()
// The graph starts folded away; open it for the picture.
await card().locator('summary', { hasText: /^Graph$/ }).click()
await settle()
const results = card().locator('.tiles').first()
await shot('calculator', card(), {
  amount: field('Amount lent (₹)'),
  compared: card().locator('fieldset').filter({ hasText: 'Compared with' }),
  plan: card().locator('details').filter({ hasText: 'Planned Payments' }),
  value: card().locator('details').filter({ hasText: 'Jewellery value' }),
  tiles: results,
  lend: button('Lend this'),
  ltv: card().locator('.tiles').nth(1),
  chart: card().locator('figure.chart'),
})
await card().locator('summary', { hasText: /^Month by month, / }).first().click()
await page.mouse.move(0, 0) // off the table, so no row is hovered
await settle()
await shot('calculator-months', card().locator('details.tucked[open]').filter({ hasText: 'Month by month' }).first())

// Weighing the gold --------------------------------------------------------------------

await open('/mortgages/new?customer=1')
await field('Description of the jewellery').fill('Gold nose pin')
await field('Principal lent (₹)').fill('20000')
await page.getByLabel(/^Lent Through/).selectOption('upi')
await field('Gross weight (grams)').fill('3.2')
await field('Net weight, gold only (grams)').fill('2.8')
await settle()
// Its Preview is debounced: Create stays disabled until it is in.
await page.getByRole('button', { name: 'Create Mortgage', disabled: false }).waitFor()
await shot('mortgage-new', card(), {
  active: heading('Active Mortgages'),
  lent: page.getByLabel(/^Lent Through/),
  name: page.getByLabel('Mortgage Name'),
  terms: card().locator('fieldset').filter({ hasText: 'Monthly interest rate' }),
  photos: card().locator('fieldset').filter({ hasText: 'Upload photos' }),
})
await button('Create Mortgage').click()
await settle()
await shot('mortgage-new-confirm', dialog())
await dialog().getByRole('button', { name: 'Keep editing' }).click()
// Lent in cash above the Cash Limit: a warning first, never a refusal.
await field('Principal lent (₹)').fill('25000')
await page.getByLabel(/^Lent Through/).selectOption('cash')
await settle()
await button('Create Mortgage').click()
await settle()
await shot('cash-warning', dialog(), { anyway: dialog().getByRole('button', { name: 'Record in cash anyway' }) })
await dialog().getByRole('button', { name: 'Go back' }).click()

// The life of a pledge -------------------------------------------------------------------

await open('/mortgages/2')
await view('mortgage', {
  tiles: page.locator('main .tiles').first(),
  pay: page.getByRole('link', { name: 'Record a Payment' }),
  edit: page.getByRole('link', { name: 'Edit', exact: true }),
})
await shot('mortgage-collateral', await section('Collateral Value'))
await shot('mortgage-ledger', await section('Ledger'))
await shot('mortgage-history', await section('History'))
await field('What if they pay every month (₹), on each Accrual Date').fill('3000')
await settle()
await shot('mortgage-projection', await section('Projection'), {
  whatif: field('What if they pay every month (₹), on each Accrual Date'),
})
await open('/mortgages/5')
await shot('mortgage-terms', await section('Terms'), { coming: page.getByRole('button', { name: /Remove/ }) })
await open('/mortgages/1')
await shot('mortgage-photos', await section('Photos'))

// Second thoughts ------------------------------------------------------------------------

await open('/mortgages/2/edit')
await field('Monthly interest rate (%)').fill('1.75')
const interestMode = card().locator('label').filter({ hasText: /^Interest Mode/ }).locator('select')
const partMonthRule = card().locator('label').filter({ hasText: /^Part-Month Rule/ }).locator('select')
await interestMode.selectOption('simple')
await partMonthRule.selectOption('pro_rata')
await card().getByText('Ledger steps that change').first().waitFor()
await settle()
await shot('edit-preview', card(), {
  startingRate: field('Monthly interest rate (%)'),
  interestMode,
  partMonthRule,
  owed: card().getByRole('group', { name: 'Before and after' }).locator('.tile').first(),
  ledger: card().getByText('Ledger steps that change').first(),
})
// A closed Mortgage (Kavita's coin, Redeemed): its start date, Principal and starting Terms
// are locked until it is Reopened (architecture review pass 7, #273).
await open('/mortgages/3/edit')
await shot('edit-locked', card(), {
  hint: card().locator('p.hint').first(),
  rate: field('Monthly interest rate (%)'),
})
await open('/mortgages/2/terms')
await field('Monthly interest rate (%)').fill('1.5')
await card().getByText('Interest over the next 12 months').first().waitFor()
await settle()
await shot('terms-preview', card(), {
  from: card().locator('select').first(),
  owed: card().getByRole('group', { name: 'Before and after' }).locator('.tile').first(),
})

// Meera pays ------------------------------------------------------------------------------

// Payments are found, not numbered: one added earlier in the story shifts every later id.
const paymentPages = []
for (let number = 1; ; number++) {
  const listed = await (await page.request.get(`${base}/api/payments?page=${number}&show_voided=true`)).json()
  paymentPages.push(...listed.items)
  if (paymentPages.length >= listed.total) break
}
function payment(what, test) {
  const found = paymentPages.find(test)
  if (!found) throw new Error(`The sample book has no ${what}`)
  return found.id
}
const splitPayment = payment('Payment split across Mortgages', (p) => p.mortgages.length > 1 && !p.voided)
const gracePayment = payment('Grace Payment', (p) => p.received_on)
const correctedPayment = payment('₹6,000 Payment of 10 Oct', (p) => p.paid_on === '2026-10-10' && p.amount === 600000 && !p.voided)
const advancePayment = payment('Payment with an Advance', (p) => p.advance)

await open('/payments/new?customer=1')
await page.getByLabel('Amount received (₹)').fill('8000')
await heading('What changes').waitFor()
await card().getByText('Ledger steps that change').first().waitFor()
await settle()
await shot('payment-new', card(), {
  amount: page.getByLabel('Amount received (₹)'),
  modes: card().getByText('Equally', { exact: false }).first(),
  split: card().locator('table').first(),
  owed: card().locator('th').filter({ hasText: 'Outstanding on' }),
  full: page.getByRole('button', { name: /^Pay the full Outstanding/ }),
  discount: card().locator('th').filter({ hasText: /^Discount$/ }),
  preview: heading('What changes'),
})
await page.getByLabel('Amount received (₹)').fill('900000')
await card().getByText('would be more than', { exact: false }).waitFor()
await settle()
await shot('payment-refused', await between(card().locator('fieldset').first(), card().locator('button[type=submit]').last()), {
  refusal: card().locator('.status.error').last(),
  save: card().locator('button[type=submit]').last(),
})
await page.getByLabel('Amount received (₹)').fill('')
await page.getByLabel('Discount for 2025-Meera-GoldChainPendant').fill('100000')
await heading('What changes').waitFor()
await settle()
await card().locator('button[type=submit]').last().click()
await dialog().getByText('Reduce Discount to the remaining balance?').waitFor()
await settle()
await shot('discount-cap', dialog(), { reduce: dialog().getByRole('button', { name: 'Reduce and continue' }) })
await dialog().getByRole('button', { name: 'Keep editing' }).click()
await open(`/payments/${splitPayment}`)
await shot('payment', card(), {
  alloc: await section('Allocations'),
  receipt: await section('Receipt'),
  another: page.getByRole('link', { name: 'Record another Payment for same customer' }),
  void: button('Void…'),
})
await open(`/payments/${splitPayment}/receipt`)
await shot('receipt', card())
await open(`/payments/${gracePayment}`)
await shot('grace-payment', card())
await open(`/payments/${gracePayment}/receipt`)
await shot('grace-receipt', card())
await open(`/payments/${correctedPayment}`)
await button('Void…').click()
await settle()
await shot('payment-void', dialog())
await dialog().getByRole('button', { name: 'Cancel' }).click()
await open('/payments')
await page.getByLabel('Show Voided Payments').check()
await settle()
await shot('payments', card(), {
  voided: card().getByText('voided', { exact: true }),
  advance: card().getByText(/^Advance · /),
})

// An Advance on New Payment: Meera's chain, three months ahead, not saved.
await open('/payments/new?customer=1')
await card().locator('tbody tr', { hasText: 'PairBangles' }).locator('input[type=checkbox]').uncheck()
await field('Months for 2025-Meera-GoldChainPendant').selectOption('3')
await card().getByRole('button', { name: /^Fill 3 × / }).click()
const schedule = page.getByRole('region', { name: /^Advance on / })
await schedule.waitFor()
await settle()
await shot('payment-advance', card(), {
  advance: field('Advance for 2025-Meera-GoldChainPendant'),
  months: field('Months for 2025-Meera-GoldChainPendant'),
  amount: page.getByLabel('Amount received (₹)'),
  schedule: schedule.locator('table'),
  verdict: schedule.locator('.status'),
})

// Meanwhile, Arjun ------------------------------------------------------------------------

// The Advance he paid on his chain before he went away: its parts, a part's Cancel…
// (kept), and its Payment and Receipt.
await open('/mortgages/8')
await shot('mortgage-advance', await between(page.locator('main .tiles').first(), page.locator('main dl').first()), {
  held: page.locator('main .tile', { hasText: 'Advance held' }),
})
await shot('mortgage-advances', await section('Advances'), {
  received: card().getByRole('link', { name: /^Received / }),
  applied: card().locator('.badge', { hasText: 'Applied' }).last(),
  upcoming: card().locator('.badge', { hasText: 'Upcoming' }),
  cancel: button('Cancel…'),
})
await button('Cancel…').click()
await dialog().getByText('Owed today').first().waitFor()
await settle()
await shot('advance-cancel', dialog())
await dialog().getByRole('button', { name: 'Keep it' }).click()
await open(`/payments/${advancePayment}/receipt`)
await shot('advance-receipt', card())

await open('/call-list')
// Each Customer's count of Mortgages, beside their numbers; each number's call link; each
// row's reasons, found by what a marker is called.
const countName = /^\d+ Mortgages?$/
const mortgageCount = card().getByRole('link', { name: countName })
const callLink = card().getByRole('link', { name: /^Call \d/ })
const reasonMarker = card().getByLabel(/months unpaid$|^Loan-to-Value \d|^Accrues today$/)
await shot('call-list', card(), {
  customer: card().getByRole('cell').filter({ has: page.getByRole('link', { name: countName }) }),
  count: mortgageCount,
  reach: callLink.first().locator('..'),
  why: reasonMarker.first().locator('..'),
  legend: card().getByRole('list', { name: 'What the markers mean' }),
  called: button('Again…').first().locator('..'),
  again: button('Again…'),
  sheet: card().getByRole('link', { name: 'Export to Excel' }),
  chat: card().getByRole('button', { name: /^WhatsApp \d/ }).last(),
})
await mortgageCount.click()
await settle()
await shot('mortgages-customer', card(), { note: card().getByText('Show every Customer').locator('..') })
// The Call Sheet back from whoever made the calls: its Preview, not saved.
await open('/call-list')
await page.getByLabel('Import Call Notes from Excel').setInputFiles(callSheet)
await settle()
await shot('call-sheet-import', dialog())
await dialog().getByRole('button', { name: 'Keep editing' }).click()

// How pledges end -------------------------------------------------------------------------

/** What is left to pay to close Mortgage `id` on the day of the story (its Outstanding,
 *  less any Advance held, which the Closure applies), less `letOff`, in rupees. */
async function shortOf(id, letOff) {
  const response = await page.request.get(`${base}/api/mortgages/${id}/outstanding-on-closure?on=2026-10-19`)
  return String((await response.json()).to_pay / 100 - letOff)
}
const shortBy300 = await shortOf(8, 300)

await open('/closures')
await shot('closures', card(), {
  dormant: card().getByRole('link', { name: 'Redeem…' }),
  choose: card().locator('tbody input[type=checkbox]').first(),
})
await open('/mortgages/9/redeem')
await shot('redeem', page.locator('.close-panel'), {
  date: field('Redeemed on'),
  amount: card().getByText('Outstanding on 19 Oct 2026', { exact: true }).first(),
})
await open('/mortgages/8')
await button('Waive off…').click()
await settle()
await field('Received now (₹): the final Payment; the rest of the Outstanding is let off').fill(shortBy300)
await field('Reason').fill('Pays as he can; ₹300 let off')
// Its Preview is debounced too: wait for it, or the picture can be taken without it.
await page.locator('.close-panel').getByText('Ledger steps that change').waitFor()
await settle()
await shot('waive', page.locator('.close-panel'))
await open('/closures')
await card().locator('tbody input[type=checkbox]').nth(1).check()
await page.getByLabel('Waive off', { exact: true }).check()
await settle()
await card().getByRole('spinbutton').last().fill(shortBy300)
await settle()
// Down to the amounts received: the Preview below is as on any Waive off.
const top = await rect(card())
const cut = await rect(page.getByText('Final Payments made by').first())
await shot('closures-waive', { x: top.x, y: top.y, width: top.width, height: cut.y - top.y - 8 })
await open('/mortgages/3')
const closed = () => between(page.locator('.close-panel'), button('Reopen…'))
await shot('redeemed', await closed())
await open('/mortgages/7')
await shot('forfeited', await closed())
await open('/mortgages/6')
await shot('waived', await closed())

// Starting and updating the app on Windows ----------------------------------------------

// Nothing answers: the installed app offers to start it.
await page.route('**/api/**', (route) => route.abort('connectionrefused'))
await open('/')
const startGate = page.getByRole('main').filter({ has: button('Start Mortgage Management') })
await startGate.waitFor()
await shot('start-screen', startGate, { start: button('Start Mortgage Management') })
await page.unroute('**/api/**')
// A newer release is out (invented for the picture).
await page.route('**/api/update', (route) =>
  route.fulfill({
    json: {
      running: '3.4.4',
      available: {
        version: '3.4.4',
        notes: '### Added\n\n- **Example:** what a release adds is listed here, from its changelog.',
      },
    },
  }),
)
await open('/')
const updateBanner = page.getByRole('region', { name: 'Update' })
await updateBanner.locator('summary').click()
await shot('update-banner', updateBanner)
await page.unroute('**/api/update')

// Scenes that change the book -------------------------------------------------------------

// Sunita's Reminder: read, approved, then To send.
await open('/reminders')
await page.getByLabel('To approve', { exact: true }).click()
await settle()
await shot('reminders', card(), {
  tabs: card().locator('label', { hasText: 'To approve' }).locator('..'),
  row: card().locator('tbody tr').first(),
})
await card().locator('tbody tr').first().getByRole('button').first().click()
await settle()
await shot('notice', dialog(), { approve: dialog().getByRole('button', { name: 'Approve' }) })
await dialog().getByRole('button', { name: 'Approve' }).click()
await settle()
await page.getByLabel('To send', { exact: true }).click()
await settle()
await shot('reminders-send', card(), { send: card().getByRole('button', { name: /Send/ }).first() })

// Arjun pays his chain's whole Outstanding: it is Redeemed with the Payment.
await open('/payments/new?customer=2')
await card().locator('tbody tr', { hasText: 'GoldRingRuby' }).locator('input[type=checkbox]').uncheck()
await page.getByRole('button', { name: /^Pay the full Outstanding/ }).click()
await page.getByLabel(/^Method/).selectOption('upi') // in cash, the Cash Limit would ask first
await settle()
await card().locator('button[type=submit]').last().click()
await settle()
await shot('payment-redeem', dialog())
await dialog().getByRole('button', { name: /Redeem/ }).last().click()
await settle()
await shot('receipt-redeemed', card())

writeFileSync(`${out}/spots.json`, JSON.stringify(spots))
await browser.close()
