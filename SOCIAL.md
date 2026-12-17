# Social media posting

`jobs/social.js` posts deals from the data the jobs already build:

- **Deals**: **3 a day on each store** (Xbox and PlayStation), picked by the scheduled store runs, from two kinds of deal:
  - *big deals on great games*: at least 75% off, a Metascore of 83 or more and at least 2,000 ratings in the store (a game in the week's top 5 deals that came out in the last 2 years needs only 50% off);
  - *games people are buying or talking about*: in the store's charts (best-selling, trending, most played, trending deals, deals on new releases, the site's most wishlisted) or in the game news, at least 40% off, a Metascore of 75 or more (or none yet), and 500+ store ratings or out in the last 2 years.

  They're ranked by a mix of Metascore (25%), discount (20%), store ratings (15%, log scale), the charts (20%) and the news (20%):
  - **Charts**: each run saves the store's charts (`data/social/<xbox|ps>-charts.json`, 3 days) and compares them with about a day before: a game climbing a chart (or new to it) counts most, one that has sat at the top for months little. Until the file has a day-old copy, only the place counts.
  - **News**: each run reads the game news feeds the site's headlines page uses (IGN, GameSpot, Eurogamer, Polygon, Xbox Wire, Pure Xbox, Windows Central, PlayStation Blog, Push Square, PlayStation LifeStyle), and VGC and Insider Gaming (leaks and rumours), Gematsu (Japanese games) and GamesRadar+, and with a Reddit key (below) the week's top posts of r/GamingLeaksAndRumours, r/Games, r/xbox and r/PS5 (300+ upvotes, counting more the more upvotes they have), and keeps 14 days of headlines (`data/social/<xbox|ps>-news.json`). Headlines naming the game count, and so do headlines about a **new game in its series** (70% as much): the series name followed by a number or "remake", "remaster", "reboot", "sequel", "revival" or "game", or after "next"/"new". So "Star Wars: KOTOR Remake leaked" lifts *Knights of the Old Republic*, "Persona 6 rumour" lifts *Persona 5 Royal*, "GTA 6" lifts *GTA V*. Each site counts once; headlines of the last 2 days count fully, the week half, older ones a quarter; 4 sites make the most. A wide brand isn't a series (*Star Wars: Knights of the Old Republic* is the Knights of the Old Republic series), and a headline about PS Plus or Game Pass doesn't count as naming a game that's in it (that's catalog news, not a sale).
  - **Sports games that come out every year** (Madden, EA Sports FC, College Football, NBA 2K, MLB The Show, WWE 2K, NHL, UFC, F1…): at most 1 a week on each store, only at its lowest price yet or 60% off, and without a Metascore they get no credit for one. They top the charts all year, and would otherwise take most days' posts.

  Each game is posted at most once every 15 days, on either store (a post names both stores when the game is on sale on both, so the other store's run doesn't post it again; the queue also drops a deal of a game the other store posted lately), whichever edition is on sale (the normal edition is the one posted when it qualifies, before a Deluxe, Ultimate or older-console one), games released more than 10 years ago are skipped (15 years for a game with 10,000 or more store ratings, and no limit when a new game in its series is in the news), and so are PC-only games and add-ons (passes, packs, expansions). The store run's log ("Post the big new deals…" step) lists each pick and the next few, with their charts and headlines. The post reads "Halo: Reach is $9.99 on Xbox (75% off).", then a blank line and "Xbox: <link>" ("PS: <link>"), then, after a blank line, when the game is also in a subscription, its lowest tier ("Also on Game Pass Premium", "Game Pass Ultimate/PC" when it's in Ultimate and PC Game Pass but no lower tier, "PS+ Extra"), then the hashtags (the game's own among them). No end date. The game is named in full, as the store writes it, without trademark signs or a platform in brackets, so an edition or a bundle's games are named too: "Marvel's Spider-Man 2 Digital Deluxe Edition is $39.99 on PlayStation (50% off).", "Watch Dogs 1 + Watch Dogs 2 Standard Editions Bundle is $11.99 on PlayStation (80% off)." Instagram and Pinterest, whose posts can't carry links, get the same without the link line (Instagram adds "Link in bio"), and so do Bluesky and Threads, whose link card is that link. When the same game (any edition) is on sale on the other store too, for at least another day, the post names both:
  - same price: "Mortal Kombat 11 is $5.99 on PlayStation and Xbox (90% off).", then a blank line and "PS: <link>" and "Xbox: <link>" on two lines (the post's own store first)
  - different prices: "Mortal Kombat 11 is $5.99 on PlayStation (90% off).", then a blank line and the two links on two lines, the cheaper store's first: "PS: <link>" and "Xbox ($8.99): <link>" (when the editions differ, the game is named without one and each store's edition with its price: "Final Fantasy VII Rebirth is $7.49 on Xbox (Standard Edition, 85% off)." / "PS ($10.49, Digital Deluxe Edition): <link>"; the same price on different editions is posted this way too). Instagram and Pinterest, without links: "Xbox: $8.99 (85% off)"
  - then, after a blank line, the subscriptions the game is in on either store, in the same order: "Also on PS+ Extra and Game Pass Ultimate"

  Its hashtags are both stores': #Xbox #PlayStation #XboxDeals #PSDeals #GameDeals (Bluesky: #Xbox #PlayStation among its four, and both stores' hidden tags; X: #Xbox #PlayStation). The end date is left out (each store's sale ends on its own day). Instagram and Pinterest get the same text without the links (their captions and descriptions can't carry them); Bluesky and Threads keep both links, their card having only one. Back to the one-store post once the other store's sale has ended.
- **Short links**: the links in a post's text on Bluesky and Facebook are the site's own short links, `gamedealtrack.com/go/<code>` (the site's `functions/go`, from the files `data/go/<code>` in the bucket, each holding the full address, utm tags included). X's go through Buffer, which shortens them with buff.ly when that's on for the channel. Pinterest keeps the full address (it doesn't take shortened links), as do the Bluesky link card and the franchise links (already short).
- **Franchise sale**: Wednesdays at 15:37 UTC (`.github/workflows/social-franchise.yml`), on each store the series with at least 3 of its games on sale (`jobs/franchise.js`: full games only, each once at its cheapest edition, at least 40% off and on sale 2 more days; "Halo Wars" counts as Halo, "Resident Evil Village" as Resident Evil; at least 2 of them with a Metascore or among the store's best-selling 10%; not one posted on that store in the last 60 days). Only big franchises are posted: well known apart from the sale, from how well its games sell, their Metascores and how often the news names it (`MIN_FAME` in `jobs/franchise.js`). A week with no big franchise on sale has no franchise post on that store; a manual run that names a franchise posts it anyway. The best is picked by how well its games sell and whether they're in the store's charts, their Metascores, news of a new game in the series, the discount and the number of games. The post: "The Resident Evil franchise is on sale on Xbox: 6 games from $7.99", the games by price ("Resident Evil 2, 3 and 7: $7.99"), when the sale ends. It links to the site's short `/<xbox|playstation>/franchise/<slug>` (the store's search for the franchise, on sale only, biggest discounts first), without utm tags. Pictures (`jobs/franchise-card.js`), with the store's logo and no years, Metascores or site address: Instagram gets a carousel (a cover, then the games, at most 7 a picture); X and Facebook one 1600×900 picture (6 games and "+N more" past 7; Facebook shows every game, in two pictures in one post); Bluesky a 1200×630 link card; Pinterest 1000×1500. Picked franchises: `data/social/franchise-posted.json`. See this week's pick without posting: `node jobs/franchise.js`.
- **Hashtags**: on Bluesky, the game's own (#Cyberpunk2077, #BatmanArkhamKnight), #GameDeals, #Xbox or #PlayStation and #Gaming in the text (the tags Bluesky's gaming and deal feeds collect), and #XboxDeals/#PSDeals, #XboxSeriesX/#PS5, #VideoGames and #GamingDeals in the post's hidden tags; on Instagram, the game's own first.

**One at a time**: the runs above don't post straight away. They queue their posts, and **Social queue** (`.github/workflows/social-queue.yml`, every hour) posts the next one, so posts are spread over the day instead of several back to back. Posts go out between 13:00 and 3:00 UTC (8 AM to 10 PM Eastern), cut into 6 slots, one deal each, the stores taking turns: about every 2 hours 20 minutes from 13:00 UTC (8 AM Eastern). A slot with nothing waiting yet is caught up later, at least 100 minutes after the last post. A store's queue holds at most a day's deals (3): a run picks only what fits, and a game it leaves out can still be picked by a later run. The franchise sale goes first, on top of the day's deals. A post still waiting after 36 hours, or whose sale ends within 3 hours, is dropped. A manual **Social franchise** run posts right away (its options: one store, a named franchise, force to post one again).

Each network posts only once its secrets are set (GitHub: Settings → Secrets and variables → Actions → New repository secret). Leave a network's secrets unset to skip it. If a post fails on one network, the others still post, and the store run never fails because of it.

**Test first**: add a repository *variable* (not a secret) `SOCIAL_DRY_RUN` = `1`. The runs then print what they would post in the "Post…" step's log and send nothing. Delete the variable to go live. You can try it straight away from the Actions tab: **Social franchise → Run workflow**. (The deal posts run only on the schedule, not on manual runs.)

Images: each deal gets its own picture for each network, in that network's feed shape: the game's art filling the whole picture, with the store's logo (Xbox or PlayStation) on it, or both stores' logos side by side (Xbox first) when the post names both because the game is on sale on the other store too; no site address, which makes the account look like a bot's (the discount is in the post's text). Drawn by `jobs/social-card.js deals` after each store run and served by the site at `/social-img/`:

| Network | Size | Ratio | Art |
|---|---|---|---|
| Instagram | 1080×1350 | 4:5 | the portrait poster |
| Pinterest | 1000×1500 | 2:3 | the portrait poster |
| X, Facebook | 1600×900 | 16:9 | the wide hero art |
| Bluesky (link card) | 1200×630 | 1.91:1 | the wide hero art |

When a game lacks the art of the right shape, the other one is shown whole on a blurred copy of itself; if no picture can be drawn or served, the post uses the plain art. Every pin is 1000×1500, the franchise sale's too: the board shows pins side by side, and one of another size breaks its grid. Plain store art is converted to JPEG by the free image proxy [wsrv.nl](https://wsrv.nl), because Instagram only accepts JPEGs and Bluesky needs images under 1 MB.

**Post a deal again now**: Actions → **Social resend** → Run workflow, with the deals (`xbox:<product id>` or `ps:<product id>`, the id from the game page's address) and the networks (default `instagram,pinterest`; empty for all). It uses today's price and draws the pictures first.

## Reddit, for the news ranking (free, optional)

The deal ranking reads the week's top posts of a few subreddits through Reddit's API, where leaks and rumours often show up before the news sites. It needs a Reddit app of the **installed app** type (Reddit no longer lets most people create new apps; an existing one works): its **client ID** is the short code under the app's name at reddit.com/prefs/apps. An installed app has no secret, and none is needed: the job logs in as the app (read-only, no user).

1. Secret: `REDDIT_CLIENT_ID`.
2. Optional variable: `REDDIT_MIN_SCORE` (default 300), the upvotes a post needs.

Without the secret, or when Reddit refuses (it blocks some servers' addresses outright, whatever the key), the job goes without Reddit and says so in its log ("Reddit: …"). Reddit's free API is for non-commercial use: check that your app's terms cover this one.

## Bluesky (free)

1. Bluesky → Settings → Privacy and security → App passwords → Add.
2. Secrets: `BSKY_HANDLE` (e.g. `gamedealtrack.bsky.social`), `BSKY_APP_PASSWORD`.

## Facebook Page and Instagram (free)

1. A Facebook Page, and an Instagram **professional** account (Business or Creator) linked to it (Instagram → Settings →
   Account type and tools; or the Page's settings → Linked accounts).
2. developers.facebook.com → My Apps → Create app (type **Business**), with the use cases for managing a Page's posts and
   Instagram content. The app can stay in development mode: you're its admin, posting to your own Page and account.
3. Graph API Explorer (developers.facebook.com/tools/explorer): pick your app, "Get User Access Token" with
   `pages_show_list`, `pages_read_engagement`, `pages_manage_posts`, `instagram_basic`, `instagram_content_publish`,
   and tick your Page (and Instagram account) when asked. Copy the token.
4. On your computer: `node tools/meta-setup.js`. It asks for the app's id and secret (App settings → Basic) and that
   token, and prints `FB_PAGE_ID`, `FB_PAGE_TOKEN` (never expires) and `IG_USER_ID`; it can post a test photo to each.
5. Secrets: `FB_PAGE_ID`, `FB_PAGE_TOKEN`, `IG_USER_ID`.

Links aren't clickable in Instagram captions, so Instagram posts say "Link in bio": put `https://gamedealtrack.com` in
the profile. Instagram allows 100 API posts a day; this posts at most 7 (6 deals, and the franchise sale on Wednesdays).

## Threads (free)

1. A Threads account (Instagram → your profile → Threads). It can be the same account as Instagram.
2. developers.facebook.com → My Apps → the app used for Facebook and Instagram → Add use case → **Access the Threads API**.
   In its permissions, add `threads_basic` and `threads_content_publish`.
3. Use cases → Access the Threads API → Settings → **Threads testers** → add the Threads account. Then in the Threads app:
   Settings → Account → Website permissions → Invites → accept. (You're the app's admin: no app review is needed.)
4. Same settings page → **User Token Generator** → Generate access token for that account. It lasts 60 days; the posting
   job renews it each week and keeps the renewed one in R2 (`private/threads-token.json`), so it doesn't run out.
5. Secret: `THREADS_TOKEN`. (`node tools/threads-setup.js` checks it, and swaps a short-lived one for a long-lived one.)

Posts are a text post with the game page's link card and the game as its topic (the API's topic_tag, not a hashtag in
the text), with no link in the text unless the game is on sale on both stores (then both stores' links). If the job hasn't run for 60 days, the token runs out: make a new one (step 4).

## Pinterest (free)

### Through Buffer (recommended)

No Pinterest app, and no wait for Pinterest's Standard access review: pins are public straight away.

1. buffer.com: connect your Pinterest business account as a channel.
2. Secrets: `BUFFER_API_KEY` (the same key as for X) and `BUFFER_PINTEREST_CHANNEL_ID` (for GameDealTrack it's
   `6afea54cece6dfde5f1ac691`).
3. The pins go to the board named in `PINTEREST_BOARD_ID` (its Pinterest id or its name) when the Buffer channel has it, else to the channel's first board.

When both are set, the Pinterest app secrets below are ignored.

### Pinterest's own API

1. A business account, a board (e.g. "Game Deals"), and an app at developers.pinterest.com. In the app's settings, add
   the Redirect URI `http://localhost:8085/`.
2. On your computer (Node 18 or newer), from a copy of this repository, with the app's id and secret:

   ```
   PINTEREST_APP_ID=… PINTEREST_APP_SECRET=… node tools/pinterest-auth.js
   ```

   (Windows PowerShell: `$env:PINTEREST_APP_ID="…"; $env:PINTEREST_APP_SECRET="…"; node tools/pinterest-auth.js`)
   It opens Pinterest, you allow access, and it prints your boards with their ids and a refresh token (valid a year).
   Run it again with a board id at the end to also post a test pin.
3. Secrets: `PINTEREST_APP_ID`, `PINTEREST_APP_SECRET`, `PINTEREST_REFRESH_TOKEN`, `PINTEREST_BOARD_ID`. The job gets a
   fresh access token each run; run the script again once a year.

**Trial access**: pins the app makes are visible only to you until Pinterest grants **Standard access**. If posting
fails with a "trial"/"sandbox" error, add the repository variable `PINTEREST_API` = `https://api-sandbox.pinterest.com`
(and delete it after approval).

**Standard access video**: screen-record running `node tools/pinterest-auth.js BOARD_ID`: the terminal command, the
Pinterest sign-in and consent screen, the return to the "connected" page, then the test pin opened on Pinterest. Then
show the deal pins the job posted on the board. In the request, describe the use: "Posts Xbox and PlayStation game
deals from gamedealtrack.com to our own board, a few times a day; one account (ours), no other users."

## X / Twitter

### Through Buffer (recommended)

Buffer posts to X for you, with the picture, so X's own per-post API fees don't apply.

1. buffer.com: connect your X account as a channel.
2. Buffer → Settings → API: create an API key.
3. Secrets: `BUFFER_API_KEY` (that key) and `BUFFER_X_CHANNEL_ID` (the X channel's id in Buffer; for GameDealTrack it's
   `6afe5094ece6dfde5f16691c`).

When both are set, X posts go through Buffer and the `X_…` secrets below are ignored. `X_DAILY_CAP` (default 15 posts a
day) still applies; raise it if your Buffer plan allows more.

### X's own API (paid)

X has no free API tier any more (since early 2026): posting is billed per post, about $0.015 a post and about $0.20 for a
post with a link (all of these have one), per third-party write-ups; check X's developer pricing page for current rates.
At this job's volume that is roughly $50-75 a month. `X_DAILY_CAP` (default 15 posts a day) caps the spend.

1. developer.x.com → create a project and app, and add credit for pay-per-use.
2. App settings → User authentication settings: **Read and write**.
3. Keys and tokens: the **API Key and Secret**, then generate the **Access Token and Secret** (after setting Read and write, or they'll be read-only).
4. Secrets: `X_API_KEY`, `X_API_SECRET`, `X_ACCESS_TOKEN`, `X_ACCESS_SECRET`.

## Settings

Repository variables, if the defaults don't suit (add them to the steps' `env` in the workflows the same way as `SOCIAL_DRY_RUN`):

| Variable | Default | |
|---|---|---|
| `SOCIAL_MIN_PCT` | 75 | Discount a big deal needs |
| `SOCIAL_TREND_MIN_PCT` | 40 | Discount a game in the charts or the news needs |
| `SOCIAL_WEIGHTS` | 25,20,15,20,20 | The ranking's weights in percent: Metascore, discount, store ratings, charts, news |
| `SOCIAL_SPORTS_WEEKLY` | 1 | Yearly sports games a week on each store |
| `SOCIAL_MIN_METASCORE` | 83 | Metascore the game needs |
| `SOCIAL_MIN_RATINGS` | 2000 | Ratings the game needs in the store |
| `SOCIAL_DAILY` | 3 | Deals a day on each store (Xbox, PlayStation), spread through the posting hours |
| `SOCIAL_HOURS` | 13-3 | Hours (UTC) posts go out, from-to |
| `SOCIAL_MIN_GAP` | 100 | Minutes at least between two posts |
| `X_DAILY_CAP` | 15 | Posts a day on X (through Buffer or X's paid API) |
| `FB_GRAPH_VERSION` | v23.0 | Facebook Graph API version |

What was posted: `data/social/<xbox|ps|franchise>-posted.json` in the bucket (a queued post counts; `sport:<id>` entries count the week's sports posts). Delete an entry to allow a game to be posted again. Waiting posts: `data/social/<xbox|ps|franchise>-queue.json`; sent ones: `data/social/sent.json`.
