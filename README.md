# Event Package Booking

Booking platform for a Grand Prix race weekend in Las Vegas, sold as combo packages: viewing passes, resort hotel nights, flights from an airline supplier, resort extras and private entry, paid for in one checkout.

I architected a system like this end to end for a hospitality and entertainment client, covering the booking flow, data flow and eligibility, validity and availability checks, and led the engineers who built it. This repository is a clean-room re-implementation of that design with sample data and mock suppliers. It contains no client code or data, and all names, prices and capacities are fictional.

## The problem

A package touches stock the business owns (passes, room-nights, extras) and stock it does not (airline seats), plus a payment provider. During an on-sale spike thousands of fans compete for the same rows. The system has to:

- never sell more than exists, even under heavy concurrency;
- hold a whole package for a short time at a locked price while the customer pays;
- either book every part of the package or none of it, and undo partial work when a supplier or payment fails;
- tolerate retries and crashes without double-booking or double-charging;
- enforce eligibility (age, travel documents, pre-sale access, purchase limits) with clear reasons;
- hand consenting customers to the marketing team without leaking personal data.

## Architecture

```mermaid
flowchart LR
    browser([Customer browser])
    subgraph web [web: nginx, unprivileged]
        spa[Angular package builder]
    end
    subgraph api [api: NestJS]
        http[REST controllers]
        rules[Package rules, eligibility, pricing]
        holds[Holds and inventory]
        saga[Booking saga]
        traffic[Rate limiter and waiting room]
        workers[Workers: hold sweeper, saga recovery, outbox publisher]
    end
    db[(PostgreSQL 16)]
    subgraph mocks [mock-suppliers]
        airline[Airline: search, seat holds, ticketing]
        psp[Payment provider]
        ticketing[Ticketing webhook]
    end
    marketing([Marketing team])

    browser --> spa
    spa -- "/api (same origin)" --> http
    http --> traffic --> rules --> holds
    http --> saga
    holds --> db
    saga --> db
    workers --> db
    holds -- seat hold --> airline
    saga -- confirm / cancel --> airline
    saga -- authorize / capture / void --> psp
    workers -- outbox events --> ticketing
    http -- consent-only CSV exports --> marketing
```

| Directory | What it is |
| --- | --- |
| `apps/api` | NestJS API on PostgreSQL. Raw SQL through `pg`, zod validation, strict TypeScript. |
| `apps/web` | Angular package-builder wizard and a small admin view. |
| `apps/mock-suppliers` | Dependency-free Node service standing in for the airline, the payment provider and the ticketing consumer, with fault injection. |
| `scripts` | Throwaway PostgreSQL for local tests, and the end-to-end smoke test. |

## Booking flow

```mermaid
sequenceDiagram
    autonumber
    actor C as Customer
    participant API
    participant DB as PostgreSQL
    participant AIR as Airline
    participant PSP as Payment provider

    C->>API: POST /quotes (package)
    API-->>C: violations with reason codes, price breakdown
    C->>API: POST /holds (Idempotency-Key)
    API->>DB: lock customer, check limits, claim travellers,<br/>reserve every SKU with conditional UPDATEs (one transaction)
    API->>AIR: hold seats (key = hold id)
    API->>DB: activate hold, lock price, expiry = min(10 min, airline hold)
    API-->>C: hold with expiresAt and serverTime
    C->>API: POST /bookings (holdId, card token, Idempotency-Key)
    API->>DB: hold ACTIVE to CHECKOUT if unexpired, insert booking STARTED
    API->>PSP: authorize (key = booking:authorize)
    API->>DB: PAYMENT_AUTHORIZED
    API->>DB: held to sold, hold CONVERTED, INVENTORY_CONFIRMED
    API->>AIR: confirm seat hold (key = booking:flight-confirm)
    API->>DB: FLIGHT_CONFIRMED
    API->>PSP: capture (key = booking:capture)
    API->>DB: CONFIRMED + outbox events, one transaction
    API-->>C: booking reference
    alt a step after authorization fails
        API->>DB: COMPENSATING
        API->>AIR: cancel seats or ticket
        API->>DB: return stock, release hold
        API->>PSP: void (refund if captured)
        API->>DB: FAILED + booking.failed event
    end
```

## How consistency is achieved

**No overselling.** Each sellable unit (a pass product, a room type on one night, an add-on) is one row in `inventory` with `capacity`, `held` and `sold`. A reservation is a single statement, `UPDATE inventory SET held = held + n WHERE sku = $1 AND capacity - held - sold >= n`, so the row lock and the check happen together and there is no read-then-write window. A `CHECK (held + sold <= capacity)` constraint backs it up. A package reserves all of its SKUs in one transaction, always in SKU order, so overlapping multi-night stays cannot deadlock. The integration suite fires 500 concurrent hold requests at 100 passes through the HTTP API while a separate connection samples the row: exactly 100 succeed, 400 receive `SOLD_OUT`, and availability is never observed below zero.

**Per-customer rules under concurrency.** Hold creation locks the customer row, so purchase limits and the one-open-hold-per-event rule see each other's effects. A partial unique index on open holds and a `traveller_claims` primary key on `(event, traveller)` enforce the same rules in the database, the latter across accounts.

**Holds.** A hold reserves stock for ten minutes (configurable) and stores the priced breakdown, so checkout charges the locked total. When flights are included the airline's seat hold is taken after the database reservation (no supplier call for customers who cannot get passes), and the cart expires no later than the airline hold. A sweeper expires holds with `FOR UPDATE SKIP LOCKED`, so any number of replicas can run it and each hold is released exactly once. Checkout claims the hold with a conditional `ACTIVE -> CHECKOUT` update that also requires it to be unexpired, so a hold can never be paid for after it lapses or paid for twice.

**Saga.** Payment is authorized first and captured last, so money only moves once passes, rooms and the flight are confirmed. Every step is persisted before the next starts (`bookings.status` plus a `booking_transitions` log), every supplier call carries an idempotency key derived from the booking id, and every database step is conditional on the hold's state. A step whose outcome is unknown (timeout, 5xx) is retried with the same key; a business rejection triggers compensation in reverse order. A crashed or stalled booking is picked up by the recovery worker once its lease lapses and resumed from its last recorded state. A declined card fails before anything is committed, so the hold stays active for another attempt.

| Failure at | Compensation |
| --- | --- |
| Card declined | None needed. The hold returns to ACTIVE. |
| Confirming stock | Release the airline hold and the held stock, void the authorization. |
| Confirming the flight | Release the airline hold, return the stock, void the authorization. |
| Capture | Cancel the ticketed flight, return the stock, void the authorization (the provider refunds instead if the capture did go through). |

**Idempotent client requests.** `POST /holds` and `POST /bookings` require an `Idempotency-Key`. The first response per customer, endpoint and key is stored and replayed (with `Idempotent-Replayed: true`) for retries with the same body. Reusing a key with a different body returns `422 IDEMPOTENCY_KEY_REUSED`; a concurrent duplicate returns `409 REQUEST_IN_PROGRESS`. Business rejections such as `SOLD_OUT` are replayed too; transient failures are not stored, so they can be retried.

**Transactional outbox.** `booking.confirmed`, `tickets.issue_requested`, `booking.failed`, `hold.expired`, `hold.released` and `marketing.export_created` are written in the same transaction as the change they describe. A publisher delivers them with `SKIP LOCKED` and exponential backoff. Delivery is at-least-once and every event carries an `X-Event-Id` for de-duplication.

**On-sale traffic.** A token-bucket rate limiter, keyed by customer and endpoint and stored in PostgreSQL so all replicas share it, answers `429` with `Retry-After`. For on-sale spikes an admin can switch on a waiting room: shoppers join a first-in, first-out line, a fixed number are admitted at a time for a limited window, and only admitted shoppers can create holds. Browsing and quoting stay open.

## Guardrails and reason codes

Rule violations are returned together, each with a reason code, a message for the customer and the field to fix:

```json
{ "error": { "code": "PACKAGE_REJECTED", "message": "...", "violations": [
  { "code": "AGE_RESTRICTED", "field": "travellers.0.dateOfBirth", "message": "Hospitality Club is for guests aged 21 and over. Jamie Lee will be 19 on Thu, Nov 18, 2027." }
] } }
```

| Area | Reason code | Rule |
| --- | --- | --- |
| Party | `PARTY_SIZE_MISMATCH` | One pass per traveller. |
| Party | `DUPLICATE_TRAVELLER` | The same person cannot appear twice in one package. |
| Hotel | `HOTEL_DATES_INVALID` | Check-out must be after check-in. |
| Hotel | `HOTEL_DATES_UNAVAILABLE` | Every night of the stay must be on sale. |
| Hotel | `HOTEL_MUST_COVER_RACE_NIGHT` | The stay must include race night. |
| Hotel | `PASS_DAYS_OUTSIDE_STAY` | Every pass day must be a night of the stay (sessions run at night). |
| Hotel | `ROOM_OCCUPANCY_EXCEEDED`, `ROOM_COUNT_EXCEEDS_PARTY` | Rooms must sleep the party, with at least one guest per room. |
| Flight | `FLIGHT_ROUTE_INVALID` | Round trip through the event airport. |
| Flight | `FLIGHT_ARRIVES_TOO_LATE` | Land before the first booked session, less a configurable buffer. |
| Flight | `FLIGHT_DEPARTS_TOO_EARLY` | Leave after the last booked session ends, plus a buffer. |
| Flight | `FLIGHT_SEATS_UNAVAILABLE`, `FLIGHT_NOT_FOUND` | Seats for the whole party in the chosen cabin. |
| Extras | `ADDON_QUANTITY_INVALID`, `ADDON_DUPLICATED` | Per-person extras up to party size; per-booking extras up to their limit. |
| Age | `AGE_RESTRICTED` | Hospitality Club and Paddock & Private Entry are 21+ on the first pass day. |
| Age | `MINOR_REQUIRES_ADULT` | Grandstand guests under 18 need an adult on the same booking. |
| Age | `DATE_OF_BIRTH_INVALID` | Dates of birth must be in the past and plausible. |
| Documents | `TRAVEL_DOCUMENT_REQUIRED` | International flights need passport details for every traveller. |
| Documents | `TRAVEL_DOCUMENT_EXPIRES_TOO_SOON` | Passports must be valid six months after the return date. |
| Sales | `SALE_NOT_OPEN` | Outside every sale window; the message says when sales open. |
| Sales | `PRESALE_ACCESS_REQUIRED` | Pre-sale is limited to qualifying loyalty tiers and partner offer codes. |
| Sales | `OFFER_CODE_INVALID` | Unknown, inactive or other-event offer code. |
| Limits | `PURCHASE_LIMIT_EXCEEDED` | Passes per customer per tier, counting open holds and bookings. |
| Limits | `DUPLICATE_BOOKING` | A traveller can hold or book once per event, across accounts. |
| Stock | `INSUFFICIENT_INVENTORY` | Reported by quotes before anything is reserved. |

Request-level outcomes use the top-level `error.code`: `VALIDATION_FAILED` (400), `UNAUTHENTICATED` (401), `QUEUE_TOKEN_REQUIRED`, `QUEUE_NOT_ADMITTED` and `QUEUE_ADMISSION_EXPIRED` (403), `SOLD_OUT`, `ACTIVE_HOLD_EXISTS`, `HOLD_EXPIRED`, `HOLD_RELEASED`, `HOLD_ALREADY_BOOKED`, `CHECKOUT_IN_PROGRESS`, `FLIGHT_UNAVAILABLE` and `REQUEST_IN_PROGRESS` (409), `PACKAGE_REJECTED` and `IDEMPOTENCY_KEY_REUSED` (422), `RATE_LIMITED` (429) and `SUPPLIER_UNAVAILABLE` (502). Failed bookings report `PAYMENT_DECLINED`, `PAYMENT_UNAVAILABLE`, `INVENTORY_CONFIRMATION_FAILED`, `FLIGHT_CONFIRMATION_FAILED` or `PAYMENT_CAPTURE_FAILED`.

## Pricing

All amounts are integer cents; rates are basis points applied with integer arithmetic. The breakdown lists every line:

- passes, room-nights (nightly rates vary, with a race-weekend premium), the airline's held fare and extras;
- a bundle saving on passes when the package includes a hotel (5%) or a hotel and flight (8%), rounded down;
- a resort fee per room per night;
- room tax on room charges and resort fees, rounded half up.

The fee, tax and discount values are configuration (`RESORT_FEE_CENTS`, `ROOM_TAX_BPS`, `BUNDLE_*_BPS`). The default tax rate is a sample value, not the legal rate of any jurisdiction.

## Marketing hand-off

Admins export audiences for the marketing team's offers and advertising:

- **Abandoned holds**: carts that expired or were released, with no booking since.
- **Hotel upsell**: confirmed pass holders without a hotel.
- **Loyalty pre-sale invitations**: members who qualify for a current or upcoming loyalty pre-sale and have not booked.

Only customers with an explicit opt-in are selected, and consent changes are logged with their source. Exports use column allow-lists: email offers get the address, a stable pseudonymous id and segment attributes; ad audiences get only the SHA-256 of the normalised address. Names, dates of birth, travel documents and payment data are never exported. Each export is stored as a CSV with its SHA-256, and a `marketing.export_created` event announces it without carrying the rows.

## Running it

### Docker Compose

```bash
docker compose up --build
```

Open http://localhost:8080. The API is also published on port 3000 and the mock suppliers on 4010. The database is seeded on first start with an upcoming race weekend whose loyalty and partner pre-sales are already open and whose general sale opens 30 days later.

| Demo account | Shows |
| --- | --- |
| `avery.gold@example.com` | Gold member: books during the loyalty pre-sale. |
| `jordan.silver@example.com` | Silver member: needs the partner code `NIGHTRACE-PARTNER` until general sale. |
| `sam.guest@example.com` | No loyalty status: needs the partner code. |
| `ops.admin@example.com` | Inventory, waiting room and marketing exports. |

Payment uses test tokens: the approved card is `tok_visa`; `tok_declined` is declined. Demo sign-in stands in for the client's identity provider and can be switched off with `DEMO_LOGIN_ENABLED=false`.

### Locally

Requires Node.js 22 and the PostgreSQL 16 server binaries. Run the last three commands in separate terminals.

```bash
npm run install:all
scripts/local-postgres.sh start                 # throwaway cluster on port 55432
psql postgres://postgres:postgres@127.0.0.1:55432/postgres -c 'CREATE DATABASE booking'
cp apps/api/.env.example apps/api/.env
npm run build

npm start --prefix apps/mock-suppliers          # port 4010
(cd apps/api && node --env-file=.env dist/main.js)   # port 3000, migrates and seeds on start
npm start --prefix apps/web                     # http://localhost:4200, proxies /api to port 3000
```

## Tests

| Layer | Tooling | What it covers |
| --- | --- | --- |
| API unit | Vitest | Package rules, eligibility, pricing and rounding, money and date edge cases (leap-day birthdays, month-end passport validity), the saga state machine, saga orchestration and compensation with fake participants, token bucket, signed tokens, export allow-lists and CSV escaping. |
| API integration | Vitest, NestJS over real HTTP, PostgreSQL 16 | Overselling under 500 concurrent requests, overlapping multi-night stays, hold expiry and concurrent sweepers, price lock, purchase limits and duplicate travellers, pre-sale access, idempotent replays and lost supplier responses, compensation for airline and capture failures, crash recovery without re-authorizing, outbox retries, rate limiting, the waiting room and marketing segments. Each test file gets its own database. |
| Mock suppliers | Vitest | Schedule, seat holds and expiry, payment lifecycle, idempotency and fault injection. |
| Web | Angular unit-test builder (Vitest, jsdom) | Store logic, API client headers, auth interceptor, hold countdown against server time, price breakdown, violation list, travellers form validation, hold creation with the waiting room, payment retries with the same key, admin inventory. |
| End to end | `scripts/smoke.mjs` | The full flow against a running stack, including an injected airline outage and a declined card. |

```bash
npm run lint && npm test                    # all packages
scripts/local-postgres.sh start && export TEST_DATABASE_URL=...   # as printed
npm run test:integration
API_URL=http://localhost:3000/api npm run smoke   # against a running stack
```

CI runs each package's lint, type checks, tests, build and production dependency audit; the API job uses a PostgreSQL 16 service container. A final job lints the Dockerfiles with hadolint, validates and builds the Compose stack, starts it and runs the smoke test through the web container.

## Design decisions and trade-offs

- **PostgreSQL as the source of truth for stock**, rather than a cache. Holds, stock and bookings change in the same transactions, which keeps the invariants simple. The cost is row contention on the hottest products; the waiting room bounds concurrent shoppers, and the next step at larger scale would be splitting a product's capacity across several rows.
- **Raw SQL instead of an ORM**, because the important statements (conditional updates, `SKIP LOCKED`, advisory locks, partial unique indexes) should be visible and reviewed as SQL.
- **Orchestrated saga with a persisted state machine** rather than event choreography: one place to read the booking's progress, and recovery is "resume from the recorded state".
- **Authorize first, capture last.** A failure anywhere leaves at most an authorization to void, never a captured charge for an incomplete package.
- **Stock before the airline.** Customers who cannot get passes never create supplier holds; a failed or expired airline hold releases the reserved stock immediately.
- **Traffic controls in PostgreSQL** so every replica shares them without extra infrastructure. At higher volumes these belong in Redis or at the edge.
- **Minimal personal data.** Passport numbers go to the airline but only the last four characters are stored; marketing exports are allow-listed and consent-gated.
- **Scope.** One pass product per package, a single currency, and no self-service cancellation. The mock airline models standard-time offsets around the November event rather than full time-zone rules, and keeps its state in memory.

## License

[MIT](LICENSE)
