-- Catalog ---------------------------------------------------------------------------------------

CREATE TABLE events (
  id                     text PRIMARY KEY,
  name                   text NOT NULL,
  venue                  text NOT NULL,
  city                   text NOT NULL,
  time_zone              text NOT NULL,
  first_day              date NOT NULL,
  last_day               date NOT NULL,
  race_day               date NOT NULL,
  currency               char(3) NOT NULL DEFAULT 'USD',
  destination_airport    char(3) NOT NULL,
  destination_country    char(2) NOT NULL,
  waiting_room_enabled   boolean NOT NULL DEFAULT false,
  waiting_room_capacity  integer NOT NULL DEFAULT 200 CHECK (waiting_room_capacity > 0),
  admission_ttl_seconds  integer NOT NULL DEFAULT 900 CHECK (admission_ttl_seconds > 0),
  created_at             timestamptz NOT NULL DEFAULT now(),
  CHECK (first_day <= race_day AND race_day <= last_day)
);

CREATE TABLE event_sessions (
  id         text PRIMARY KEY,
  event_id   text NOT NULL REFERENCES events (id),
  kind       text NOT NULL CHECK (kind IN ('PRACTICE', 'QUALIFYING', 'RACE')),
  name       text NOT NULL,
  event_day  date NOT NULL,
  starts_at  timestamptz NOT NULL,
  ends_at    timestamptz NOT NULL,
  CHECK (ends_at > starts_at)
);
CREATE INDEX event_sessions_event_idx ON event_sessions (event_id, starts_at);

CREATE TABLE pass_tiers (
  event_id               text NOT NULL REFERENCES events (id),
  code                   text NOT NULL CHECK (code IN (
                           'GENERAL_GRANDSTAND', 'PREMIUM_GRANDSTAND', 'HOSPITALITY_CLUB', 'PADDOCK_PRIVATE')),
  name                   text NOT NULL,
  description            text NOT NULL,
  min_age                integer CHECK (min_age > 0),
  minors_require_adult   boolean NOT NULL,
  per_customer_limit     integer NOT NULL CHECK (per_customer_limit > 0),
  sort_order             integer NOT NULL,
  PRIMARY KEY (event_id, code)
);

CREATE TABLE pass_products (
  id           text PRIMARY KEY,
  event_id     text NOT NULL,
  tier         text NOT NULL,
  name         text NOT NULL,
  valid_days   date[] NOT NULL CHECK (cardinality(valid_days) > 0),
  price_cents  integer NOT NULL CHECK (price_cents >= 0),
  FOREIGN KEY (event_id, tier) REFERENCES pass_tiers (event_id, code)
);

CREATE TABLE room_types (
  id             text PRIMARY KEY,
  event_id       text NOT NULL REFERENCES events (id),
  name           text NOT NULL,
  description    text NOT NULL,
  max_occupancy  integer NOT NULL CHECK (max_occupancy > 0)
);

CREATE TABLE add_ons (
  id            text PRIMARY KEY,
  event_id      text NOT NULL REFERENCES events (id),
  kind          text NOT NULL CHECK (kind IN ('DINING_CREDIT', 'SPA', 'AIRPORT_TRANSFER')),
  name          text NOT NULL,
  description   text NOT NULL,
  unit          text NOT NULL CHECK (unit IN ('PER_PERSON', 'PER_BOOKING')),
  max_quantity  integer NOT NULL CHECK (max_quantity > 0),
  price_cents   integer NOT NULL CHECK (price_cents >= 0)
);

-- One row per sellable unit of stock: a pass product, a room type on a given night, or an add-on.
-- held + sold can never exceed capacity; every change is a single conditional UPDATE.
CREATE TABLE inventory (
  sku         text PRIMARY KEY,
  event_id    text NOT NULL REFERENCES events (id),
  kind        text NOT NULL CHECK (kind IN ('PASS', 'ROOM_NIGHT', 'ADD_ON')),
  ref_id      text NOT NULL,
  night       date,
  capacity    integer NOT NULL CHECK (capacity >= 0),
  held        integer NOT NULL DEFAULT 0 CHECK (held >= 0),
  sold        integer NOT NULL DEFAULT 0 CHECK (sold >= 0),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT inventory_not_oversold CHECK (held + sold <= capacity),
  CHECK ((kind = 'ROOM_NIGHT') = (night IS NOT NULL))
);
CREATE INDEX inventory_event_idx ON inventory (event_id, kind, ref_id);

CREATE TABLE room_nights (
  room_type_id  text NOT NULL REFERENCES room_types (id),
  night         date NOT NULL,
  rate_cents    integer NOT NULL CHECK (rate_cents >= 0),
  sku           text NOT NULL UNIQUE REFERENCES inventory (sku),
  PRIMARY KEY (room_type_id, night)
);

-- Customers, sale windows and offer codes -------------------------------------------------------

CREATE TABLE customers (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email                  text NOT NULL UNIQUE,
  full_name              text NOT NULL,
  loyalty_tier           text NOT NULL DEFAULT 'NONE' CHECK (loyalty_tier IN ('NONE', 'SILVER', 'GOLD', 'PLATINUM')),
  role                   text NOT NULL DEFAULT 'CUSTOMER' CHECK (role IN ('CUSTOMER', 'ADMIN')),
  marketing_opt_in       boolean NOT NULL DEFAULT false,
  marketing_consent_at   timestamptz,
  is_demo_account        boolean NOT NULL DEFAULT false,
  created_at             timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE marketing_consent_log (
  id           bigserial PRIMARY KEY,
  customer_id  uuid NOT NULL REFERENCES customers (id),
  opted_in     boolean NOT NULL,
  source       text NOT NULL,
  recorded_at  timestamptz NOT NULL
);

CREATE TABLE sale_windows (
  id                text PRIMARY KEY,
  event_id          text NOT NULL REFERENCES events (id),
  name              text NOT NULL,
  audience          text NOT NULL CHECK (audience IN ('PUBLIC', 'LOYALTY', 'OFFER_CODE')),
  min_loyalty_tier  text CHECK (min_loyalty_tier IN ('SILVER', 'GOLD', 'PLATINUM')),
  starts_at         timestamptz NOT NULL,
  ends_at           timestamptz,
  CHECK ((audience = 'LOYALTY') = (min_loyalty_tier IS NOT NULL)),
  CHECK (ends_at IS NULL OR ends_at > starts_at)
);

CREATE TABLE offer_codes (
  code            text PRIMARY KEY CHECK (code = upper(code)),
  event_id        text NOT NULL REFERENCES events (id),
  partner_name    text NOT NULL,
  sale_window_id  text NOT NULL REFERENCES sale_windows (id),
  active          boolean NOT NULL DEFAULT true
);

-- Holds -----------------------------------------------------------------------------------------

CREATE TABLE holds (
  id                      uuid PRIMARY KEY,
  customer_id             uuid NOT NULL REFERENCES customers (id),
  event_id                text NOT NULL REFERENCES events (id),
  status                  text NOT NULL CHECK (status IN (
                            'PENDING', 'ACTIVE', 'CHECKOUT', 'CONVERTED', 'RELEASED', 'EXPIRED', 'FAILED')),
  party_size              integer NOT NULL CHECK (party_size > 0),
  offer_code              text,
  package                 jsonb NOT NULL,
  price                   jsonb NOT NULL,
  total_cents             integer NOT NULL CHECK (total_cents >= 0),
  currency                char(3) NOT NULL,
  flight                  jsonb,
  flight_hold_token       text,
  flight_hold_expires_at  timestamptz,
  expires_at              timestamptz NOT NULL,
  created_at              timestamptz NOT NULL,
  updated_at              timestamptz NOT NULL,
  closed_at               timestamptz,
  close_reason            text
);
-- A customer can have one open cart per event; the index makes the rule hold under concurrency.
CREATE UNIQUE INDEX holds_one_open_per_customer_event
  ON holds (customer_id, event_id) WHERE status IN ('PENDING', 'ACTIVE', 'CHECKOUT');
CREATE INDEX holds_expiry_idx ON holds (expires_at) WHERE status IN ('PENDING', 'ACTIVE');
CREATE INDEX holds_customer_event_idx ON holds (customer_id, event_id, status);

CREATE TABLE hold_items (
  hold_id           uuid NOT NULL REFERENCES holds (id),
  sku               text NOT NULL REFERENCES inventory (sku),
  kind              text NOT NULL CHECK (kind IN ('PASS', 'ROOM_NIGHT', 'ADD_ON')),
  ref_id            text NOT NULL,
  quantity          integer NOT NULL CHECK (quantity > 0),
  unit_price_cents  integer NOT NULL CHECK (unit_price_cents >= 0),
  PRIMARY KEY (hold_id, sku)
);

CREATE TABLE hold_travellers (
  hold_id               uuid NOT NULL REFERENCES holds (id),
  position              integer NOT NULL,
  first_name            text NOT NULL,
  last_name             text NOT NULL,
  date_of_birth         date NOT NULL,
  document_type         text,
  document_country      char(2),
  document_last4        text,
  document_expires_on   date,
  fingerprint           text NOT NULL,
  PRIMARY KEY (hold_id, position)
);

-- One row per person per event while they are on an open hold or a booking. The primary key
-- rejects the same traveller being booked twice for the same event, even across accounts.
CREATE TABLE traveller_claims (
  event_id     text NOT NULL REFERENCES events (id),
  fingerprint  text NOT NULL,
  hold_id      uuid NOT NULL REFERENCES holds (id),
  PRIMARY KEY (event_id, fingerprint)
);
CREATE INDEX traveller_claims_hold_idx ON traveller_claims (hold_id);

-- Bookings (persisted saga) ---------------------------------------------------------------------

CREATE TABLE bookings (
  id                        uuid PRIMARY KEY,
  reference                 text NOT NULL UNIQUE,
  hold_id                   uuid NOT NULL REFERENCES holds (id),
  customer_id               uuid NOT NULL REFERENCES customers (id),
  event_id                  text NOT NULL REFERENCES events (id),
  status                    text NOT NULL CHECK (status IN (
                              'STARTED', 'PAYMENT_AUTHORIZED', 'INVENTORY_CONFIRMED', 'FLIGHT_CONFIRMED',
                              'CONFIRMED', 'COMPENSATING', 'FAILED')),
  has_flight                boolean NOT NULL,
  amount_cents              integer NOT NULL CHECK (amount_cents >= 0),
  currency                  char(3) NOT NULL,
  payment_token             text NOT NULL,
  payment_authorization_id  text,
  payment_captured_at       timestamptz,
  inventory_confirmed_at    timestamptz,
  flight_record_locator     text,
  failure_code              text,
  failure_message           text,
  attempts                  integer NOT NULL DEFAULT 0,
  last_error                text,
  lease_until               timestamptz NOT NULL,
  created_at                timestamptz NOT NULL,
  updated_at                timestamptz NOT NULL,
  completed_at              timestamptz
);
-- Only one booking that is not FAILED may exist per hold.
CREATE UNIQUE INDEX bookings_one_live_per_hold ON bookings (hold_id) WHERE status <> 'FAILED';
CREATE INDEX bookings_recovery_idx ON bookings (lease_until) WHERE status NOT IN ('CONFIRMED', 'FAILED');
CREATE INDEX bookings_customer_idx ON bookings (customer_id, event_id, status);

CREATE TABLE booking_transitions (
  id           bigserial PRIMARY KEY,
  booking_id   uuid NOT NULL REFERENCES bookings (id),
  from_status  text,
  to_status    text NOT NULL,
  detail       text,
  occurred_at  timestamptz NOT NULL
);
CREATE INDEX booking_transitions_booking_idx ON booking_transitions (booking_id, id);

-- Transactional outbox --------------------------------------------------------------------------

CREATE TABLE outbox (
  id            bigserial PRIMARY KEY,
  event_id      uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  topic         text NOT NULL,
  aggregate_id  text NOT NULL,
  payload       jsonb NOT NULL,
  occurred_at   timestamptz NOT NULL,
  available_at  timestamptz NOT NULL,
  published_at  timestamptz,
  attempts      integer NOT NULL DEFAULT 0,
  last_error    text
);
CREATE INDEX outbox_pending_idx ON outbox (available_at, id) WHERE published_at IS NULL;

-- Request idempotency ---------------------------------------------------------------------------

CREATE TABLE idempotency_keys (
  customer_id      uuid NOT NULL,
  scope            text NOT NULL,
  key              text NOT NULL,
  request_hash     text NOT NULL,
  status           text NOT NULL CHECK (status IN ('IN_PROGRESS', 'COMPLETED')),
  response_status  integer,
  response_body    jsonb,
  locked_until     timestamptz NOT NULL,
  created_at       timestamptz NOT NULL,
  completed_at     timestamptz,
  PRIMARY KEY (customer_id, scope, key)
);
CREATE INDEX idempotency_keys_created_idx ON idempotency_keys (created_at);

-- On-sale traffic -------------------------------------------------------------------------------

CREATE TABLE rate_limit_buckets (
  key          text PRIMARY KEY,
  tokens       double precision NOT NULL,
  refilled_at  timestamptz NOT NULL
);

CREATE SEQUENCE waiting_room_seq;

CREATE TABLE waiting_room_entries (
  id              uuid PRIMARY KEY,
  event_id        text NOT NULL REFERENCES events (id),
  customer_id     uuid NOT NULL REFERENCES customers (id),
  seq             bigint NOT NULL,
  status          text NOT NULL CHECK (status IN ('WAITING', 'ADMITTED', 'EXPIRED', 'COMPLETED')),
  joined_at       timestamptz NOT NULL,
  admitted_at     timestamptz,
  admitted_until  timestamptz,
  UNIQUE (event_id, customer_id)
);
CREATE INDEX waiting_room_waiting_idx ON waiting_room_entries (event_id, seq) WHERE status = 'WAITING';
CREATE INDEX waiting_room_admitted_idx ON waiting_room_entries (event_id, admitted_until) WHERE status = 'ADMITTED';

-- Marketing hand-off ----------------------------------------------------------------------------

CREATE TABLE marketing_exports (
  id          uuid PRIMARY KEY,
  event_id    text NOT NULL REFERENCES events (id),
  segment     text NOT NULL CHECK (segment IN ('ABANDONED_HOLD', 'HOTEL_UPSELL', 'LOYALTY_PRESALE')),
  channel     text NOT NULL CHECK (channel IN ('EMAIL', 'ADS')),
  row_count   integer NOT NULL,
  sha256      text NOT NULL,
  content     text NOT NULL,
  created_by  uuid NOT NULL REFERENCES customers (id),
  created_at  timestamptz NOT NULL
);
