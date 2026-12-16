# cork-bus-live-dashboard Specification

## Purpose

The Cork bus dashboard gives riders a focused view of current TFI bus activity on routes 206, 207, 216, 219, 220, and 223 within Cork, with enough freshness and source information to distinguish live data from stale or unavailable feeds.

## Requirements

### Requirement: Cork-scoped live bus view

The system SHALL limit the dashboard's live bus view and default bus queries to the configured Cork service area and the configured GTFS route short-name allowlist: 206, 207, 216, 219, 220, and 223.

#### Scenario: Bus positions are scoped to Cork

- **WHEN** a live feed contains vehicles inside and outside the configured Cork service area
- **THEN** the dashboard shows only vehicles inside that area

#### Scenario: In-area vehicles on untracked routes are excluded

- **WHEN** a live feed contains Cork vehicles on both tracked and untracked routes
- **THEN** the dashboard shows only vehicles on the tracked routes

### Requirement: Feed freshness and availability

The system SHALL show when live transit data was observed and retrieved, and SHALL distinguish fresh, stale, and unavailable data.

#### Scenario: Upstream feed is unavailable

- **WHEN** the latest upstream request fails
- **THEN** the dashboard reports the feed as unavailable or stale and does not present an older observation as current live data

### Requirement: Route and stop exploration

The system SHALL let users inspect current bus activity in the context of a selected tracked route or a Cork stop served by a tracked route.

#### Scenario: User selects a stop

- **WHEN** a user selects a Cork stop served by a tracked route
- **THEN** the dashboard shows the available current bus or service information for that stop and indicates when no live information is available

### Requirement: Validated Cork reference data is published

The system SHALL publish only validated Cork stops, routes, trips, and schedule stop times associated with the tracked route short names, and SHALL replace the active reference dataset atomically.

#### Scenario: Static GTFS refresh succeeds

- **WHEN** a GTFS archive contains a valid Cork subset for the tracked route short names
- **THEN** the system makes the subset available to route/stop APIs and trip-update collection, with its source and version recorded

#### Scenario: Static GTFS refresh is invalid

- **WHEN** an archive is invalid or fails Cork-boundary and relationship validation
- **THEN** the system reports the import failure and preserves the previously published reference dataset

### Requirement: Server-side transit credentials

The system SHALL keep NTA/TFI upstream credentials on the server and SHALL NOT include credential values in browser responses.

#### Scenario: Browser requests transit data

- **WHEN** a browser requests live bus information
- **THEN** it receives only the scoped transit result and freshness metadata, never an upstream credential
