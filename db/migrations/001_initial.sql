CREATE TABLE static_routes (
  route_id text PRIMARY KEY,
  agency_id text,
  short_name text,
  long_name text,
  route_type text NOT NULL
);

CREATE TABLE static_stops (
  stop_id text PRIMARY KEY,
  name text,
  latitude double precision NOT NULL CHECK (latitude BETWEEN 51.82 AND 51.98),
  longitude double precision NOT NULL CHECK (longitude BETWEEN -8.62 AND -8.33)
);

CREATE TABLE static_trips (
  trip_id text PRIMARY KEY,
  route_id text NOT NULL REFERENCES static_routes(route_id),
  service_id text,
  headsign text,
  direction_id text
);

CREATE INDEX static_trips_route_idx ON static_trips (route_id);

CREATE TABLE static_stop_times (
  trip_id text NOT NULL REFERENCES static_trips(trip_id) ON DELETE CASCADE,
  stop_id text NOT NULL REFERENCES static_stops(stop_id),
  stop_sequence integer NOT NULL CHECK (stop_sequence >= 0),
  arrival_seconds integer CHECK (arrival_seconds >= 0),
  departure_seconds integer CHECK (departure_seconds >= 0),
  PRIMARY KEY (trip_id, stop_sequence)
);

CREATE INDEX static_stop_times_stop_idx ON static_stop_times (stop_id, trip_id);

CREATE TABLE static_gtfs_versions (
  version_id text PRIMARY KEY,
  source_url text NOT NULL,
  boundary jsonb NOT NULL,
  imported_at timestamptz NOT NULL,
  published_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE vehicle_observations (
  vehicle_key text NOT NULL,
  capture_window_start timestamptz NOT NULL,
  vehicle_id text,
  feed_entity_id text NOT NULL,
  trip_id text,
  route_id text,
  observed_at timestamptz,
  retrieved_at timestamptz NOT NULL,
  latitude double precision NOT NULL CHECK (latitude BETWEEN 51.82 AND 51.98),
  longitude double precision NOT NULL CHECK (longitude BETWEEN -8.62 AND -8.33),
  bearing double precision,
  speed_mps double precision CHECK (speed_mps >= 0),
  current_stop_id text,
  current_stop_sequence integer,
  schedule_deviation_seconds integer,
  PRIMARY KEY (vehicle_key, capture_window_start)
);

CREATE INDEX vehicle_observations_time_idx
  ON vehicle_observations (observed_at DESC);
CREATE INDEX vehicle_observations_route_time_idx
  ON vehicle_observations (route_id, observed_at DESC);

CREATE TABLE stop_arrivals (
  arrival_key text PRIMARY KEY,
  vehicle_key text,
  trip_id text,
  route_id text,
  stop_id text NOT NULL,
  stop_sequence integer,
  scheduled_arrival timestamptz,
  provider_arrival timestamptz,
  observed_at timestamptz NOT NULL,
  retrieved_at timestamptz NOT NULL,
  delay_seconds integer
);

CREATE INDEX stop_arrivals_stop_time_idx ON stop_arrivals (stop_id, observed_at DESC);
CREATE INDEX stop_arrivals_vehicle_time_idx ON stop_arrivals (vehicle_key, observed_at DESC);

CREATE TABLE service_alerts (
  alert_id text PRIMARY KEY,
  cause text,
  effect text,
  header text,
  description text,
  url text,
  active_periods jsonb NOT NULL DEFAULT '[]'::jsonb,
  route_ids text[] NOT NULL DEFAULT '{}',
  stop_ids text[] NOT NULL DEFAULT '{}',
  trip_ids text[] NOT NULL DEFAULT '{}',
  retrieved_at timestamptz NOT NULL
);

CREATE TABLE ingestion_runs (
  run_id text PRIMARY KEY,
  started_at timestamptz NOT NULL,
  completed_at timestamptz,
  status text NOT NULL CHECK (status IN ('running', 'succeeded', 'partial', 'failed')),
  feed_health jsonb NOT NULL DEFAULT '{}'::jsonb,
  error_message text
);

CREATE INDEX ingestion_runs_started_idx ON ingestion_runs (started_at DESC);

CREATE TABLE daily_stop_summaries (
  service_date date NOT NULL,
  stop_id text NOT NULL,
  route_id text NOT NULL DEFAULT '',
  sample_count integer NOT NULL CHECK (sample_count >= 0),
  delayed_count integer NOT NULL DEFAULT 0 CHECK (delayed_count >= 0),
  average_delay_seconds double precision,
  p90_delay_seconds integer,
  PRIMARY KEY (service_date, stop_id, route_id)
);

CREATE INDEX daily_stop_summaries_stop_date_idx
  ON daily_stop_summaries (stop_id, service_date DESC);

CREATE TABLE daily_bus_summaries (
  service_date date NOT NULL,
  vehicle_key text NOT NULL,
  route_id text NOT NULL DEFAULT '',
  sample_count integer NOT NULL CHECK (sample_count >= 0),
  average_speed_mps double precision,
  average_delay_seconds double precision,
  p90_delay_seconds integer,
  PRIMARY KEY (service_date, vehicle_key)
);

CREATE INDEX daily_bus_summaries_vehicle_date_idx
  ON daily_bus_summaries (vehicle_key, service_date DESC);
