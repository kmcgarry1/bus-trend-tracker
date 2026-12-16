# Spec Delta

## Purpose

This capability preserves a compact history of Cork bus activity so users can compare vehicle and stop performance over time and see cautious, evidence-backed indications of emerging delays.

## ADDED Requirements

### Requirement: Scheduled observations are recorded

The system SHALL record timestamped Cork bus observations from the configured TFI realtime feeds independently of whether a rider has the dashboard open.

#### Scenario: Scheduled collection succeeds

- **WHEN** a scheduled collection receives a valid realtime snapshot
- **THEN** the system stores the in-scope observations with provider observation time and collection time

### Requirement: Collection failures remain visible

The system SHALL preserve previously collected history when an upstream collection fails and SHALL expose the failure as a data-freshness or collection-health state.

#### Scenario: Upstream collection fails

- **WHEN** a scheduled collection cannot retrieve or validate an upstream feed
- **THEN** the system keeps prior observations unchanged and marks the latest collection as failed or stale

### Requirement: Bus and stop history can be compared

The system SHALL provide historical views that can be queried by bus or stop over a selected time range and SHALL identify the time range and sample coverage.

#### Scenario: User views a bus's recent history

- **WHEN** a user selects a bus and a supported time range
- **THEN** the dashboard shows the available observations or summarized performance for that bus and the selected period

### Requirement: Stored history is bounded

The system SHALL bound detailed observation retention and compact older history so stored transit data remains within the configured database budget.

#### Scenario: Retention processing runs

- **WHEN** observations exceed the configured detailed-history window
- **THEN** the system removes or compacts expired detail while preserving the configured longer-term summaries

### Requirement: Delay risk includes its evidence

The system SHALL present delay-risk estimates with the observed or inferred factors and confidence that support each estimate, without presenting correlation as a proven cause.

#### Scenario: Delay risk has supporting signals

- **WHEN** a bus has usable schedule deviation, movement history, or a relevant service alert
- **THEN** the dashboard shows a risk estimate with the available supporting signals and labels inferred factors as estimates

### Requirement: Sparse history is not overstated

The system SHALL indicate when data coverage is insufficient for a reliable historical comparison or delay-risk estimate.

#### Scenario: No usable baseline exists

- **WHEN** a selected bus or stop has insufficient observations for its chosen time range
- **THEN** the dashboard reports insufficient history rather than presenting a confident trend or risk estimate
