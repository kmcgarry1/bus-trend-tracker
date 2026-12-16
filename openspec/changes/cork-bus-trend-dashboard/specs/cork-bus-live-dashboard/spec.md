# Spec Delta

## Purpose

The Cork bus dashboard gives riders a focused view of current TFI bus activity and service status within Cork, with enough freshness and source information to distinguish live data from stale or unavailable feeds.

## ADDED Requirements

### Requirement: Cork-scoped live bus view

The system SHALL limit the dashboard's live bus view and default bus queries to the configured Cork service area.

#### Scenario: Bus positions are scoped to Cork

- **WHEN** a live feed contains vehicles inside and outside the configured Cork service area
- **THEN** the dashboard shows only vehicles inside that area

### Requirement: Feed freshness and availability

The system SHALL show when live transit data was observed and retrieved, and SHALL distinguish fresh, stale, and unavailable data.

#### Scenario: Upstream feed is unavailable

- **WHEN** the latest upstream request fails
- **THEN** the dashboard reports the feed as unavailable or stale and does not present an older observation as current live data

### Requirement: Route and stop exploration

The system SHALL let users inspect current bus activity in the context of a selected route or stop within Cork.

#### Scenario: User selects a stop

- **WHEN** a user selects a Cork stop
- **THEN** the dashboard shows the available current bus or service information for that stop and indicates when no live information is available

### Requirement: Server-side transit credentials

The system SHALL keep NTA/TFI upstream credentials on the server and SHALL NOT include credential values in browser responses.

#### Scenario: Browser requests transit data

- **WHEN** a browser requests live bus information
- **THEN** it receives only the scoped transit result and freshness metadata, never an upstream credential
