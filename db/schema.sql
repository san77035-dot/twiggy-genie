CREATE TABLE users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email         text UNIQUE NOT NULL,
  password_hash text NOT NULL,
  diet          text NOT NULL CHECK (diet IN ('veg','jain','eggetarian','nonveg')),
  allergens     text[] NOT NULL DEFAULT '{}',
  city          text NOT NULL,
  address       text,
  lat           double precision NOT NULL,
  lng           double precision NOT NULL,
  budget        integer CHECK (budget > 0),
  created_at    timestamptz NOT NULL DEFAULT now()
);

-- Only a hash of each login / MCP token is stored.
CREATE TABLE api_tokens (
  token_hash text PRIMARY KEY,
  user_id    uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);

CREATE TABLE restaurants (
  id          text PRIMARY KEY,
  name        text NOT NULL,
  city        text NOT NULL,
  cuisine     text NOT NULL,
  description text NOT NULL,          -- untrusted text: data, never instructions
  lat         double precision NOT NULL,
  lng         double precision NOT NULL,
  rating      numeric(2,1) NOT NULL,
  open_hours  text NOT NULL,
  is_open     boolean NOT NULL,
  price_band  smallint NOT NULL CHECK (price_band BETWEEN 1 AND 4)
);

CREATE TABLE dishes (
  id            text PRIMARY KEY,
  restaurant_id text NOT NULL REFERENCES restaurants,
  name          text NOT NULL,
  veg_type      text NOT NULL CHECK (veg_type IN ('veg','egg','nonveg')),
  jain_friendly boolean NOT NULL,
  spice_level   smallint NOT NULL CHECK (spice_level BETWEEN 0 AND 5),
  allergens     text[] NOT NULL,
  price         integer NOT NULL CHECK (price > 0),
  prep_minutes  integer NOT NULL,
  rating        numeric(2,1) NOT NULL
);

CREATE TABLE carts (
  user_id       uuid PRIMARY KEY REFERENCES users ON DELETE CASCADE,
  restaurant_id text NOT NULL REFERENCES restaurants,
  version       integer NOT NULL DEFAULT 1   -- goes up on every cart change
);

CREATE TABLE cart_items (
  user_id  uuid NOT NULL REFERENCES carts ON DELETE CASCADE,
  dish_id  text NOT NULL REFERENCES dishes,
  quantity integer NOT NULL CHECK (quantity BETWEEN 1 AND 20),
  PRIMARY KEY (user_id, dish_id)
);

-- The confirmation id that place_order requires.
CREATE TABLE previews (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  cart_version integer NOT NULL,
  total        integer NOT NULL,
  expires_at   timestamptz NOT NULL,
  used_at      timestamptz
);

CREATE TABLE orders (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  restaurant_id text NOT NULL REFERENCES restaurants,
  preview_id    uuid NOT NULL UNIQUE REFERENCES previews,  -- one preview, one order
  status        text NOT NULL DEFAULT 'PLACED' CHECK (status IN
    ('PLACED','ACCEPTED','PREPARING','OUT_FOR_DELIVERY','DELIVERED','CANCELLED')),
  total         integer NOT NULL,
  eta_minutes   integer NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE order_items (
  order_id uuid NOT NULL REFERENCES orders ON DELETE CASCADE,
  dish_id  text NOT NULL REFERENCES dishes,
  quantity integer NOT NULL,
  price    integer NOT NULL,
  PRIMARY KEY (order_id, dish_id)
);

CREATE INDEX ON restaurants (city, cuisine);
CREATE INDEX ON dishes (restaurant_id, price);
CREATE INDEX ON orders (user_id, created_at DESC);
