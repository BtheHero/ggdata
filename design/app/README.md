# App design

A design for the Game Deal Track mobile app, a dark theme with square game art. Four phone screens, each with the
same bottom bar of five icons: Home, Search, Deals, Lists and More.

- `Main.dc.html`, **Home**: two tabs. *For you*: biggest deals today, price drops on your wishlist, ending soon,
  fan favourites (the most-rated games on sale), lowest price ever, new releases on sale. *Game Pass* (or *PS Plus*):
  recently added, member deals, coming to the subscription, leaving soon, wishlist games already included, new this
  month, and each tier's number of games. The header has a spot for the store's logo.
- `Search.dc.html`, **Search**: recent searches and browse rows (lowest price ever, ending soon, genre, publisher,
  top Metacritic, most wanted, upcoming releases, free games).
- `Deals.dc.html`, **Deals**: *Deals* and *Member deals* (Game Pass / PS Plus discounts on games to buy and keep).
- `Lists.dc.html`, **Lists**: *Wishlists*, *Collections* and *Alerts* (price alerts with on/off switches).
- `canvas.json`: where each screen sits on the canvas.

Games, prices, dates and counts in the screens are sample data.

The files are Design canvas artboards (HTML with a small template runtime), made in Claude's Design canvas. They need
that canvas to render; they don't run on their own in a browser.

Colours: background `#14181c`, header `#0e1114`, cards `#1f262d` / `#2c3440`, text `#e1e8f0`, muted text `#99aabb`,
accent green `#00e054` (deals), orange `#ff8000` (member deals), blue `#40bcf4` (price drops, dates).
Type: Space Grotesk for headings and the wordmark, Inter for everything else.
