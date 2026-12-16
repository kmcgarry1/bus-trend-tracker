# Cork Bus Trend Tracker

A Vue dashboard for current TFI bus activity on Cork routes 206, 207, 216, 219, 220, and 223, with historical views by bus and stop and evidence-based delay-risk indicators.

## Local development

Use Node.js 22.12 or newer.

```powershell
npm install
Copy-Item .env.example .env.local
npm run dev
```

Set `DATABASE_URL` and at least one of `NTA_API_KEY` or `NTA_GTFSR_API_KEY` in `.env.local`. The NTA values are server-only. Optional endpoint overrides are listed in `.env.example`. Never use a `VITE_` prefix for credentials.

```powershell
npm test
npm run build
```

## Data and deployment

The collector is intended to run every five minutes from GitHub Actions and store Cork-scoped records for routes 206, 207, 216, 219, 220, and 223 in Neon Postgres. Vehicle observations use five-minute capture windows; stop-arrival detail is sampled at most once per trip (or fallback vehicle/feed entity) per 15-minute window. Detailed observations are retained for 30 days; compact daily summaries are retained for one year. Configure the database and NTA credentials as GitHub Actions secrets for collection and as server-side Vercel environment variables where needed. Do not commit `.env.local`.

The map uses OpenStreetMap tiles through MapLibre and must retain visible attribution. Display feed freshness and the collection time; historical associations are indicators, not proof of a delay's cause. Verify TFI/NTA subscription terms and current free-tier quotas before enabling hosted collection.

See [deployment and recovery](./docs/deployment.md) for Neon, Vercel, GitHub Actions, and manual recovery setup.

See [history and delay-risk API details](./docs/history-and-risk.md) for query parameters, supported ranges, sample coverage, and the limits of the heuristic.

## API and data behavior

- `GET /api/current` returns Cork-scoped vehicles, stops, routes, alerts, and collection freshness for the six tracked routes.
- `GET /api/history?kind=bus|stop&id=…&range=24h|7d|30d|1y` returns bounded observations, timestamps, and sample coverage.
- `GET /api/delay-risk` provides an explainable heuristic with confidence and evidence; it is not an arrival-time prediction or proof of cause.
- Keep detailed observations for 30 days and daily summaries for one year. Do not extend retention without checking the configured database budget.
- Preserve visible OpenStreetMap and MapLibre map attribution and TFI/NTA data-source attribution.

Validate changes with `npm test` and `npm run build`. These checks use fixtures and do not call live NTA feeds or require a configured Neon database.
# bus-trend-tracker
