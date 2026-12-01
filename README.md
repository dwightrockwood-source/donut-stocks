# 🍩 Donut Stocks

A stock-market style terminal for the **DonutSMP** economy: every item on the auction house gets a ticker,
a price, 24h/7d % change, candlestick charts, buy-order depth, a market heatmap and a blue-chip index (DNUT 30).

![Dashboard](docs/home.png)
![Item page](docs/item.png)

## Where the data comes from
DonutSMP's official API (`api.donutsmp.net`, keys from `/api`) was **disabled by DonutSMP on Sept 29, 2026**.
This project uses **[Donut API](https://donutapi.app)**, an unofficial community API whose bots read the auction
house and buy orders in game. It works without a key (10 calls/min, 3,000/month), so nothing secret is needed.

## How prices are calculated
* All prices are **per single item**.
* Every hour the collector saves one snapshot per item: lowest unit price, listings, items on sale, best buy order.
* **Exact** items are searched in game by Donut API (true lowest price). **Est.** items come from a partial
  page-by-page sweep, so they're noisier.
* **Market price** = median of the latest in-game search results if there are any, otherwise the lower quartile of
  the last 12 hours of snapshots. Snapshots far from it (2.5×) are marked as outliers and left out of the candles.
* **24h change** compares the market price now to 24h ago (or the first point if the item is newer).
* **DNUT 30** = equal-weight, chain-linked index of big "exact" items (base 1000).

## How it runs (free)
* `collector/collect.mjs` (Node 18+, no dependencies) writes JSON into `data/`.
* A GitHub Actions cron runs it every hour and commits the new snapshot, so history keeps growing.
* GitHub Pages serves the static site (`index.html` + `assets/`). The browser also pulls fresh lowest-listing
  ticks straight from Donut API every 2 minutes while the tab is open.
* Optional: put a free Donut API key in the repo secret `DONUTAPI_KEY` (or a local `.env`). It is never put in the page.

## Run it on your own computer
```sh
npm run seed     # first time: grab 24h of history for the top 40 items (~5 min)
npm start        # collects every hour + serves http://localhost:8080
```

Not affiliated with DonutSMP or Mojang. Charts: TradingView Lightweight Charts™ (Apache-2.0).
