-- Shared map library: the street data of every place a visitor has drawn, kept so that the next
-- visitor gets the same place at once instead of waiting for the public OpenStreetMap servers.

create table public.map_cache (
  id            bigint generated always as identity primary key,
  -- centre of the area, rounded to 4 decimals (about 10 m); with width and class it identifies an entry
  lon           numeric(8,4) not null check (lon between -180 and 180),
  lat           numeric(7,4) not null check (lat between -85 and 85),
  width_m       integer      not null check (width_m between 1000 and 10000),
  -- smallest street class the entry contains (1 = footpaths ... 9 = motorways)
  min_rank      smallint     not null check (min_rank between 1 and 9),
  -- the answer of the map server, reduced to its elements, as gzip-compressed JSON
  payload       bytea        not null,
  raw_bytes     integer      not null,
  source        text         not null,
  fetch_ms      integer      not null,
  created_at    timestamptz  not null default now(),
  last_used_at  timestamptz  not null default now(),
  hits          integer      not null default 0,
  unique (lon, lat, width_m, min_rank)
);

create index map_cache_last_used_idx on public.map_cache (last_used_at);
create index map_cache_created_idx on public.map_cache (created_at);

-- Only the app's own server code reads and writes this table (it connects as the table's owner).
-- Row level security is on and there is deliberately no grant and no policy: the Data API, which
-- every browser can call with the publishable key, sees nothing here and can change nothing.
alter table public.map_cache enable row level security;
