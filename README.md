# Studio Follow

A Seanime plugin that adds its own page (building icon in the sidebar) to follow the studios and staff behind the anime you rated highest.

- **Suggestions**: studios, directors, original creators and series composers that appear in your highest rated anime (shows within 15 points of your best score). Press **Follow** on the ones you like.
- **New & upcoming**: recent, airing and upcoming anime from everyone you follow. Anime already on your list are hidden unless you tick **Show anime already on my list**. Click a cover or title to open it.
- **Following**: your followed studios and staff, with **Unfollow**.

It only reads from AniList and never changes your list. Requests are spaced out and cached (studio and staff results for 12 hours, your top shows for 7 days), so the first load takes a little while. **Refresh** reloads everything.

## Install
Add the manifest URL in Seanime > Extensions:
`https://raw.githubusercontent.com/Naluks/seanime-studio-follow/main/studio-follow.json`
Then reload the page (Ctrl+R) and grant the permissions.

## Permissions
- anilist, anilist-token, database: reads your list and asks AniList about studios and staff
- storage: remembers who you follow and the cache

Note: Seanime only passes data to plugin pages while an AniList account is logged in.

## Changelog

- 1.1.0: New Studios tab with search, hover Follow, studio stats (shows, average score, what you watched, your average), and a studio page with Genre/Year/Season/Format/Status/My list/Sort filters.
- 1.2.0: Much gentler on AniList: one request every 2.5s, starts 25s after Seanime, pauses 90s on a rate limit, everything is saved so it is not reloaded on every start. Refresh only re-checks the listing of followed studios and staff. Studio pages are saved too.
- 1.3.0: Pace menu: Slow (one request every 20-40 s, default), Normal, Fast. Rate-limit waits now grow (2, 4, 8... up to 20 minutes). Opening a studio is still quick.
